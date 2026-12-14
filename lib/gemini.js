/**
 * lib/gemini.js — appels à l'API Gemini (HTTP brut, aucune bibliothèque).
 *
 * - Clé chiffrée en base (lib/settings.js), modèle et prompts réglables dans l'admin.
 * - Chaque appel est journalisé dans ai_generations (jetons, durée, erreur) : quotas par compte
 *   et quota global par jour, pour garder le coût sous contrôle.
 * - Sortie JSON imposée (responseMimeType) ; le JSON est relu ici, le contenu validé par l'appelant.
 * - GEMINI_API_BASE permet aux tests de viser un faux serveur local.
 * - Appels en IPv4 par défaut (GEMINI_IP_FAMILY=4) : Google refuse l'IPv6 de certains hébergeurs (OVH
 *   compris) avec une page « 403 Forbidden » générique, avant même de lire la clé. 0 = laisser le système choisir.
 */
'use strict';

const http = require('http');
const https = require('https');
const { db } = require('../db/connection');
const settings = require('./settings');

const API = () => (process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
const TIMEOUT_MS = 45_000;

const Q = {
  prompt: db.prepare('SELECT * FROM ai_prompts WHERE purpose = ?'),
  log: db.prepare(`INSERT INTO ai_generations (user_id, purpose, model, tokens_in, tokens_out, duration_ms, status, error, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  userToday: db.prepare("SELECT COUNT(*) AS n FROM ai_generations WHERE user_id = ? AND created_at > ? AND status = 'ok'"),
  allToday: db.prepare("SELECT COUNT(*) AS n FROM ai_generations WHERE created_at > ? AND status = 'ok'"),
};

class AiError extends Error {
  constructor(message, status = 502, code = 'ai') { super(message); this.status = status; this.code = code; }
}

const startOfDay = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };
const cleanModel = m => String(m || '').replace(/^models\//, '').trim();

/** Requête HTTP(S) vers l'API (module http natif : il permet d'imposer l'IPv4, ce que fetch ne permet pas). */
function send(url, { method, headers, body }) {
  const u = new URL(url);
  const family = Number(process.env.GEMINI_IP_FAMILY ?? 4) || undefined;
  return new Promise((resolve, reject) => {
    const req = (u.protocol === 'https:' ? https : http).request(u, { method, headers, family, timeout: TIMEOUT_MS }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { name: 'TimeoutError' })));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function request(path, { key, body, method = body ? 'POST' : 'GET' }) {
  let res;
  try {
    res = await send(API() + path, {
      method,
      headers: { 'x-goog-api-key': key, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    throw new AiError(err.name === 'TimeoutError' ? 'L’IA n’a pas répondu à temps.' : 'IA injoignable.', 504);
  }
  let data = {};
  try { data = JSON.parse(res.text); } catch (_) { data = {}; }
  if (res.status < 200 || res.status >= 300) {
    // Sans message de Google (page HTML d'erreur…), on donne au moins le titre de la page reçue.
    const title = (res.text.match(/<title>([^<]+)<\/title>/i) || [])[1];
    const msg = (data.error && data.error.message) || ('HTTP ' + res.status + (title ? ' (' + title.trim() + ')' : ''));
    // Le message de Google peut citer la clé : on ne garde que le début, sans elle.
    throw new AiError('Gemini : ' + msg.split(key).join('***').slice(0, 200), res.status === 429 ? 429 : 502);
  }
  return data;
}

/** Modèles disponibles pour cette clé (ceux qui savent générer du texte). */
async function listModels(key = settings.aiKey()) {
  if (!key) throw new AiError('Aucune clé API Gemini enregistrée.', 400, 'nokey');
  const data = await request('/v1beta/models?pageSize=200', { key });
  return (data.models || [])
    .filter(m => (m.supportedGenerationMethods || []).includes('generateContent') && /gemini/i.test(m.name))
    .map(m => ({ id: cleanModel(m.name), label: m.displayName || cleanModel(m.name) }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Génère du JSON pour un usage (purpose) avec son prompt système.
 * opts.userId : compte demandeur (quota) ; opts.admin : ignore le quota par compte (essais de l'admin).
 */
async function generate(purpose, input, { userId = null, admin = false } = {}) {
  if (!settings.get('ai.enabled') && !admin) throw new AiError('La génération par IA est désactivée.', 503, 'disabled');
  const key = settings.aiKey();
  if (!key) throw new AiError('Aucune clé API Gemini enregistrée.', 503, 'nokey');
  const prompt = Q.prompt.get(purpose);
  if (!prompt) throw new AiError('Usage d’IA inconnu.', 400);

  const since = startOfDay();
  if (Q.allToday.get(since).n >= settings.get('ai.globalDailyLimit')) {
    throw new AiError('Quota quotidien d’IA de l’Agence atteint. Réessaie demain.', 429, 'quota');
  }
  if (!admin && userId && Q.userToday.get(userId, since).n >= settings.get('ai.userDailyLimit')) {
    throw new AiError('Tu as atteint ton quota de générations pour aujourd’hui.', 429, 'quota');
  }

  const model = cleanModel(prompt.model || settings.get('ai.model'));
  const started = Date.now();
  const log = (status, usage = {}, error = null) => Q.log.run(userId, purpose, model,
    usage.promptTokenCount ?? null, usage.candidatesTokenCount ?? null, Date.now() - started, status, error, Date.now());

  let data;
  try {
    data = await request('/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
      key,
      body: {
        systemInstruction: { parts: [{ text: prompt.system_prompt }] },
        contents: [{ role: 'user', parts: [{ text: String(input || '').slice(0, 4000) || 'Génère.' }] }],
        generationConfig: { temperature: prompt.temperature, responseMimeType: 'application/json' },
      },
    });
  } catch (err) {
    log('error', {}, err.message);
    throw err;
  }
  const text = ((((data.candidates || [])[0] || {}).content || {}).parts || []).map(p => p.text || '').join('');
  let json;
  try {
    json = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ''));
  } catch (_) {
    log('rejected', data.usageMetadata, 'JSON illisible');
    throw new AiError('L’IA a renvoyé une réponse illisible. Réessaie.', 502, 'badjson');
  }
  log('ok', data.usageMetadata);
  return { json, model, usage: data.usageMetadata || {} };
}

/** Résumé pour l'admin : appels du jour, des 30 jours, erreurs récentes. */
function usage() {
  const since30 = Date.now() - 30 * 86_400_000;
  return {
    today: Q.allToday.get(startOfDay()).n,
    byPurpose: db.prepare(`SELECT purpose, COUNT(*) AS calls, SUM(status = 'ok') AS ok,
        COALESCE(SUM(tokens_in), 0) AS tokens_in, COALESCE(SUM(tokens_out), 0) AS tokens_out
      FROM ai_generations WHERE created_at > ? GROUP BY purpose ORDER BY calls DESC`).all(since30),
    recentErrors: db.prepare(`SELECT purpose, model, error, created_at FROM ai_generations
      WHERE status != 'ok' ORDER BY id DESC LIMIT 10`).all(),
  };
}

module.exports = { generate, listModels, usage, AiError };
