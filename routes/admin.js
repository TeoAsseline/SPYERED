/**
 * routes/admin.js — « Directeur de l'Agence » : l'espace d'administration (STANDARDS § 2-4).
 *
 * Accès : compte is_admin + 2FA active + déverrouillage par un code TOTP frais, qui pose un
 * cookie séparé (spyered.admin, path=/admin, SameSite=Strict, 12 h au plus, haché en base).
 * Un admin qui n'a pas le droit ne voit qu'une 404 : l'admin ne s'annonce pas.
 *
 * Pages : /admin (agents, opérations, jeux, mots pièges, IA, journal), /admin/stats, /admin/securite.
 * API : /admin/api/… — chaque action qui modifie quelque chose est inscrite dans admin_audit.
 */
'use strict';

const express = require('express');
const crypto = require('crypto');
const os = require('os');
const fs = require('fs');

const { db } = require('../db/connection');
const users = require('../db/users');
const catalog = require('../db/catalog');
const { GAME_TYPES } = require('../db/database');
const throttle = require('../lib/throttle');
const { rateLimit } = require('../lib/rate-limit');
const settings = require('../lib/settings');
const gemini = require('../lib/gemini');
const stats = require('../lib/stats');
const security = require('../lib/security-check');
const { checkSecondFactor } = require('./auth');

const COOKIE = 'spyered.admin';
const ADMIN_TTL_MS = 12 * 3600_000;
const PROD = process.env.NODE_ENV === 'production';

const Q = {
  addSession: db.prepare('INSERT INTO admin_sessions (token_hash, user_id, sv, created_at, expires_at) VALUES (?, ?, ?, ?, ?)'),
  getSession: db.prepare('SELECT * FROM admin_sessions WHERE token_hash = ? AND expires_at > ?'),
  delSession: db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?'),
  purgeSessions: db.prepare('DELETE FROM admin_sessions WHERE expires_at < ?'),
  audit: db.prepare('INSERT INTO admin_audit (at, admin_id, action, target, ip_hash, details) VALUES (?, ?, ?, ?, ?, ?)'),
  auditList: db.prepare(`SELECT a.*, u.username AS admin FROM admin_audit a LEFT JOIN users u ON u.id = a.admin_id
    ORDER BY a.id DESC LIMIT 300`),
  users: db.prepare(`SELECT u.id, u.username, u.display_name, u.email, u.is_admin, u.email_verified, u.totp_enabled,
      u.disabled_at, u.created_at, u.last_login_at, u.last_seen_at, (u.password_hash IS NOT NULL) AS has_password,
      (SELECT COUNT(*) FROM session_players p WHERE p.user_id = u.id) AS games,
      (SELECT COUNT(*) FROM game_sessions s WHERE s.host_user_id = u.id) AS hosted
    FROM users u
    WHERE (@q = '' OR u.username LIKE '%' || @q || '%' OR u.email LIKE '%' || @q || '%' OR u.display_name LIKE '%' || @q || '%')
    ORDER BY u.id DESC LIMIT 300`),
  setDisabled: db.prepare('UPDATE users SET disabled_at = ?, session_version = session_version + 1 WHERE id = ?'),
  setAdmin: db.prepare('UPDATE users SET is_admin = ?, session_version = session_version + 1 WHERE id = ?'),
  bump: db.prepare('UPDATE users SET session_version = session_version + 1 WHERE id = ?'),
  sessions: db.prepare(`SELECT s.id, s.code, s.game_code, g.name AS game_name, s.status, s.title, s.created_at, s.started_at,
      s.ended_at, s.planned_end_at, u.username AS host,
      (SELECT COUNT(*) FROM session_players p WHERE p.session_id = s.id AND p.role = 'player') AS players
    FROM game_sessions s JOIN game_types g ON g.code = s.game_code LEFT JOIN users u ON u.id = s.host_user_id
    WHERE (@status = '' OR s.status = @status OR (@status = 'live' AND s.status IN ('lobby', 'running', 'paused')))
    ORDER BY s.id DESC LIMIT 200`),
  sessionById: db.prepare('SELECT * FROM game_sessions WHERE id = ?'),
  cancelSession: db.prepare(`UPDATE game_sessions SET status = 'cancelled', ended_at = ? WHERE id = ? AND status IN ('lobby', 'running', 'paused')`),
  games: db.prepare('SELECT * FROM game_types ORDER BY rowid'),
  gameByCode: db.prepare('SELECT * FROM game_types WHERE code = ?'),
  saveGame: db.prepare('UPDATE game_types SET enabled = ?, min_players = ?, max_players = ?, config_json = ?, updated_at = ? WHERE code = ?'),
  powers: db.prepare('SELECT * FROM powers ORDER BY game_code, name'),
  powerById: db.prepare('SELECT * FROM powers WHERE id = ?'),
  quests: db.prepare('SELECT * FROM quests ORDER BY game_code, title'),
  questById: db.prepare('SELECT * FROM quests WHERE id = ?'),
  words: db.prepare(`SELECT * FROM trap_words WHERE (@q = '' OR word LIKE '%' || @q || '%') ORDER BY word COLLATE NOCASE LIMIT 1000`),
  wordById: db.prepare('SELECT * FROM trap_words WHERE id = ?'),
  addWord: db.prepare(`INSERT OR IGNORE INTO trap_words (word, theme, difficulty, source, created_at) VALUES (?, ?, ?, ?, ?)`),
  prompts: db.prepare('SELECT * FROM ai_prompts ORDER BY purpose'),
  promptByPurpose: db.prepare('SELECT * FROM ai_prompts WHERE purpose = ?'),
  savePrompt: db.prepare('UPDATE ai_prompts SET system_prompt = ?, temperature = ?, model = ?, updated_at = ?, updated_by = ? WHERE purpose = ?'),
};
setInterval(() => Q.purgeSessions.run(Date.now()), 3600_000).unref();

const sha = v => crypto.createHash('sha256').update(String(v)).digest('hex');
const ipHash = ip => sha(String(ip) + '|' + (process.env.SESSION_SECRET || '')).slice(0, 16);
const parse = json => { try { return JSON.parse(json); } catch (_) { return {}; } };
const bool = v => v === true || v === 1 || v === '1' || v === 'true';

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) { try { return decodeURIComponent(v.join('=')); } catch (_) { return ''; } }
  }
  return '';
}

/** 'anon' · 'user' (pas admin) · 'no2fa' (admin sans 2FA) · 'locked' (code à saisir) · 'admin'. */
function accessOf(req) {
  const u = req.user;
  if (!u) return 'anon';
  if (!u.is_admin) return 'user';
  if (!u.totp_enabled) return 'no2fa';
  const token = readCookie(req, COOKIE);
  const row = token && Q.getSession.get(sha(token), Date.now());
  if (!row || row.user_id !== u.id || row.sv !== u.session_version) return 'locked';
  return 'admin';
}

function audit(req, action, target = '', details = null) {
  Q.audit.run(Date.now(), req.user ? req.user.id : null, action, String(target).slice(0, 120), ipHash(req.ip),
    details == null ? null : JSON.stringify(details));
}

const slugify = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'element';

function text(v, label, min, max) {
  const s = String(v ?? '').trim();
  if (s.length < min || s.length > max) return { error: label + ' : ' + min + ' à ' + max + ' caractères.' };
  return { value: s };
}
function int(v, label, min, max) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) return { error: label + ' : entre ' + min + ' et ' + max + '.' };
  return { value: n };
}

/** Valide un pouvoir envoyé par l'admin. */
function validatePower(b) {
  const effect = catalog.EFFECTS.find(e => e.code === b.effect);
  if (!effect) return { error: 'Brique d’effet inconnue.' };
  if (!catalog.POWER_GAMES.includes(b.game_code)) return { error: 'Ce jeu n’utilise pas de pouvoirs.' };
  if (!effect.kinds.includes(b.kind)) return { error: 'Cette brique ne peut pas être ' + (b.kind === 'passive' ? 'passive.' : 'active.') };
  if (!['start', 'quest', 'cooldown'].includes(b.unlock)) return { error: 'Déblocage inconnu.' };
  const name = text(b.name, 'Nom', 2, 60); if (name.error) return name;
  const desc = text(b.description, 'Description', 0, 300); if (desc.error) return desc;
  const cooldown = int(b.cooldown_sec, 'Temps de recharge', 0, 24 * 3600); if (cooldown.error) return cooldown;
  const weight = int(b.weight ?? 1, 'Fréquence', 1, 10); if (weight.error) return weight;
  const params = catalog.validateFields(effect.params, b.params); if (params.error) return params;
  return { value: { game_code: b.game_code, name: name.value, description: desc.value, kind: b.kind, effect: effect.code,
    params_json: JSON.stringify(params.value), cooldown_sec: cooldown.value, unlock: b.unlock, enabled: bool(b.enabled ?? true) ? 1 : 0,
    weight: weight.value } };
}

/** Valide une quête envoyée par l'admin. */
function validateQuest(b) {
  const kind = catalog.QUEST_KINDS.find(k => k.code === b.kind);
  if (!kind) return { error: 'Type de quête inconnu.' };
  if (!catalog.QUEST_GAMES.includes(b.game_code)) return { error: 'Ce jeu n’utilise pas de quêtes.' };
  if (!kind.validations.includes(b.validation)) return { error: 'Validation impossible pour ce type de quête.' };
  if (!catalog.REWARDS.some(([c]) => c === b.reward)) return { error: 'Récompense inconnue.' };
  if (!catalog.PENALTIES.some(([c]) => c === b.penalty)) return { error: 'Pénalité inconnue.' };
  const title = text(b.title, 'Titre', 2, 60); if (title.error) return title;
  const desc = text(b.description, 'Description', 0, 300); if (desc.error) return desc;
  const duration = int(b.duration_sec, 'Durée', 30, 3600); if (duration.error) return duration;
  const weight = int(b.weight ?? 1, 'Fréquence', 1, 10); if (weight.error) return weight;
  const params = catalog.validateFields(kind.params, b.params); if (params.error) return params;
  return { value: { game_code: b.game_code, title: title.value, description: desc.value, kind: kind.code,
    duration_sec: duration.value, validation: b.validation, reward: b.reward, penalty: b.penalty,
    params_json: JSON.stringify(params.value), enabled: bool(b.enabled ?? true) ? 1 : 0, weight: weight.value } };
}

/** Slug libre pour une table et un jeu (nom-2, nom-3… en cas de doublon). */
function freeSlug(table, game, base, exceptId = 0) {
  const taken = db.prepare(`SELECT 1 FROM ${table} WHERE game_code = ? AND slug = ? AND id != ?`);
  let slug = slugify(base);
  for (let i = 2; taken.get(game, slug, exceptId); i++) slug = slugify(base).slice(0, 36) + '-' + i;
  return slug;
}

const powerOut = p => ({ ...p, params: parse(p.params_json), params_json: undefined, enabled: !!p.enabled });
const questOut = q => ({ ...q, params: parse(q.params_json), params_json: undefined, enabled: !!q.enabled });

function createAdminRouter({ renderPage, port, host, trustProxy }) {
  const router = express.Router();

  // ── Pages : une seule page HTML, la vue dépend du chemin ──────────
  const page = (req, res, next) => {
    const access = accessOf(req);
    if (access === 'anon') return res.redirect('/connexion?suite=' + encodeURIComponent(req.originalUrl));
    if (access === 'user') return next('router');                 // 404 : l'admin ne s'annonce pas
    if (access === 'no2fa') return res.redirect('/compte?admin=1');
    res.setHeader('Cache-Control', 'no-store');
    res.type('html').send(renderPage('admin.html'));
  };
  router.get(['/', '/stats', '/securite'], page);

  // ── API ──────────────────────────────────────────────────────────
  const api = express.Router();
  router.use('/api', api);
  api.use((req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

  api.get('/state', (req, res) => res.json({ access: accessOf(req), user: req.user ? req.user.username : null }));

  // Déverrouillage : un code TOTP (ou de secours) frais, même si la session est ouverte.
  api.post('/unlock', (req, res) => {
    const access = accessOf(req);
    if (access === 'anon') return res.status(401).json({ error: 'Connexion requise.' });
    if (access === 'user') return res.status(404).json({ error: 'Route inconnue.' });
    if (access === 'no2fa') return res.status(403).json({ error: 'Active d’abord la double authentification.', code: 'no2fa' });
    const u = req.user;
    const wait = throttle.waitSeconds(req.ip, u.id, 'admin');
    if (wait) { res.setHeader('Retry-After', wait); return res.status(429).json({ error: 'Trop d’essais. Réessaie dans ' + wait + ' s.' }); }
    if (!checkSecondFactor(u, req.body && req.body.code)) {
      throttle.failure(req.ip, u.id, 'admin');
      audit(req, 'admin.deverrouillage.echec');
      return res.status(401).json({ error: 'Code incorrect.' });
    }
    throttle.success(req.ip, u.id, 'admin');
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    Q.addSession.run(sha(token), u.id, u.session_version, now, now + ADMIN_TTL_MS);
    res.cookie(COOKIE, token, { path: '/admin', httpOnly: true, sameSite: 'strict', secure: PROD, maxAge: ADMIN_TTL_MS });
    audit(req, 'admin.deverrouillage');
    res.json({ ok: true });
  });

  api.post('/lock', (req, res) => {
    const token = readCookie(req, COOKIE);
    if (token) Q.delSession.run(sha(token));
    res.clearCookie(COOKIE, { path: '/admin' });
    res.json({ ok: true });
  });

  // Tout le reste exige le niveau « admin ».
  api.use((req, res, next) => {
    const access = accessOf(req);
    if (access === 'anon') return res.status(401).json({ error: 'Connexion requise.' });
    if (access === 'user') return res.status(404).json({ error: 'Route inconnue.' });
    if (access !== 'admin') return res.status(403).json({ error: 'Admin verrouillé.', code: access });
    next();
  });

  // ── Agents (comptes) ─────────────────────────────────────────────
  api.get('/users', (req, res) => {
    res.json({ users: Q.users.all({ q: String(req.query.q || '').slice(0, 80) }), me: req.user.id });
  });

  const targetUser = (req, res) => {
    const user = users.byId(Number(req.params.id));
    if (!user) { res.status(404).json({ error: 'Compte introuvable.' }); return null; }
    if (user.id === req.user.id) { res.status(400).json({ error: 'Pas sur ton propre compte.' }); return null; }
    return user;
  };

  api.post('/users/:id/disable', (req, res) => {
    const user = targetUser(req, res); if (!user) return;
    const disabled = bool(req.body.disabled);
    Q.setDisabled.run(disabled ? Date.now() : null, user.id);
    // Ses parties en préparation ou en cours sont annulées (le moteur temps réel suivra à l'étape 4).
    if (disabled) {
      db.prepare(`UPDATE game_sessions SET status = 'cancelled', ended_at = ? WHERE host_user_id = ? AND status IN ('lobby', 'running', 'paused')`)
        .run(Date.now(), user.id);
    }
    audit(req, disabled ? 'compte.suspendre' : 'compte.reactiver', user.username);
    res.json({ ok: true });
  });

  api.post('/users/:id/logout', (req, res) => {
    const user = targetUser(req, res); if (!user) return;
    Q.bump.run(user.id);
    audit(req, 'compte.deconnecter', user.username);
    res.json({ ok: true });
  });

  api.post('/users/:id/admin', (req, res) => {
    const user = targetUser(req, res); if (!user) return;
    const isAdmin = bool(req.body.isAdmin);
    if (isAdmin && !user.email_verified) return res.status(400).json({ error: 'Adresse e-mail non confirmée : impossible d’en faire un admin.' });
    Q.setAdmin.run(isAdmin ? 1 : 0, user.id);
    audit(req, isAdmin ? 'compte.admin.donner' : 'compte.admin.retirer', user.username);
    res.json({ ok: true });
  });

  api.delete('/users/:id', (req, res) => {
    const user = targetUser(req, res); if (!user) return;
    if (String((req.body && req.body.confirm) || '') !== user.username) {
      return res.status(400).json({ error: 'Recopie le pseudo pour confirmer.' });
    }
    users.S.remove.run(user.id);       // l'historique des parties garde le prénom (copie dans session_players)
    audit(req, 'compte.supprimer', user.username, { email: user.email.replace(/^(.).*(@.*)$/, '$1***$2') });
    res.json({ ok: true });
  });

  // ── Opérations (sessions de jeu) ─────────────────────────────────
  api.get('/sessions', (req, res) => {
    const status = ['', 'live', 'lobby', 'running', 'paused', 'finished', 'cancelled'].includes(req.query.status) ? req.query.status : 'live';
    res.json({ sessions: Q.sessions.all({ status }) });
  });

  api.post('/sessions/:id/cancel', (req, res) => {
    const s = Q.sessionById.get(Number(req.params.id));
    if (!s) return res.status(404).json({ error: 'Partie introuvable.' });
    if (!Q.cancelSession.run(Date.now(), s.id).changes) return res.status(409).json({ error: 'Cette partie est déjà terminée.' });
    audit(req, 'partie.annuler', s.code + ' (' + s.game_code + ')');
    res.json({ ok: true });
  });

  // ── Configuration des jeux ───────────────────────────────────────
  api.get('/catalog', (req, res) => {
    res.json({
      rules: catalog.RULES, effects: catalog.EFFECTS, questKinds: catalog.QUEST_KINDS, validations: catalog.VALIDATIONS,
      rewards: catalog.REWARDS, penalties: catalog.PENALTIES, powerGames: catalog.POWER_GAMES, questGames: catalog.QUEST_GAMES,
      bounds: Object.fromEntries(GAME_TYPES.map(g => [g.code, { min: g.min, max: g.max }])),
    });
  });

  api.get('/games', (req, res) => {
    res.json({ games: Q.games.all().map(g => ({
      code: g.code, name: g.name, enabled: !!g.enabled, min_players: g.min_players, max_players: g.max_players,
      config: { ...catalog.defaultsOf(g.code), ...parse(g.config_json) }, updated_at: g.updated_at,
    })) });
  });

  api.put('/games/:code', (req, res) => {
    const game = Q.gameByCode.get(req.params.code);
    if (!game) return res.status(404).json({ error: 'Jeu inconnu.' });
    const bounds = GAME_TYPES.find(g => g.code === game.code);
    const b = req.body || {};
    const min = int(b.min_players, 'Joueurs minimum', bounds.min, bounds.max); if (min.error) return res.status(400).json(min);
    const max = int(b.max_players, 'Joueurs maximum', min.value, bounds.max); if (max.error) return res.status(400).json(max);
    const config = catalog.validateFields(catalog.RULES[game.code], b.config);
    if (config.error) return res.status(400).json(config);
    if (game.code === 'alibi' && config.value.phase1Prepared > config.value.questionsPerPhase
      || game.code === 'alibi' && config.value.phase2Prepared > config.value.questionsPerPhase) {
      return res.status(400).json({ error: 'Plus de questions préparées que de questions par phase.' });
    }
    Q.saveGame.run(bool(b.enabled) ? 1 : 0, min.value, max.value, JSON.stringify(config.value), Date.now(), game.code);
    audit(req, 'jeu.configurer', game.code, { enabled: bool(b.enabled), min: min.value, max: max.value, config: config.value });
    res.json({ ok: true });
  });

  // ── Pouvoirs ─────────────────────────────────────────────────────
  api.get('/powers', (req, res) => res.json({ powers: Q.powers.all().map(powerOut) }));

  api.post('/powers', (req, res) => {
    const v = validatePower(req.body || {}); if (v.error) return res.status(400).json(v);
    const p = v.value;
    const now = Date.now();
    const info = db.prepare(`INSERT INTO powers (game_code, slug, name, description, kind, effect, params_json, cooldown_sec, unlock,
      enabled, weight, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(p.game_code, freeSlug('powers', p.game_code, p.name), p.name, p.description, p.kind, p.effect, p.params_json,
        p.cooldown_sec, p.unlock, p.enabled, p.weight, now, now);
    audit(req, 'pouvoir.creer', p.name, { effect: p.effect });
    res.status(201).json({ power: powerOut(Q.powerById.get(info.lastInsertRowid)) });
  });

  api.put('/powers/:id', (req, res) => {
    const old = Q.powerById.get(Number(req.params.id));
    if (!old) return res.status(404).json({ error: 'Pouvoir introuvable.' });
    const v = validatePower({ ...req.body, game_code: old.game_code }); if (v.error) return res.status(400).json(v);
    const p = v.value;
    db.prepare(`UPDATE powers SET name = ?, description = ?, kind = ?, effect = ?, params_json = ?, cooldown_sec = ?, unlock = ?,
      enabled = ?, weight = ?, updated_at = ? WHERE id = ?`)
      .run(p.name, p.description, p.kind, p.effect, p.params_json, p.cooldown_sec, p.unlock, p.enabled, p.weight, Date.now(), old.id);
    audit(req, 'pouvoir.modifier', p.name);
    res.json({ power: powerOut(Q.powerById.get(old.id)) });
  });

  api.delete('/powers/:id', (req, res) => {
    const p = Q.powerById.get(Number(req.params.id));
    if (!p) return res.status(404).json({ error: 'Pouvoir introuvable.' });
    try {
      db.prepare('DELETE FROM powers WHERE id = ?').run(p.id);
    } catch (err) {
      if (/FOREIGN KEY/.test(err.message)) return res.status(409).json({ error: 'Déjà utilisé dans une partie : désactive-le plutôt.' });
      throw err;
    }
    audit(req, 'pouvoir.supprimer', p.name);
    res.json({ ok: true });
  });

  // ── Quêtes ───────────────────────────────────────────────────────
  api.get('/quests', (req, res) => res.json({ quests: Q.quests.all().map(questOut) }));

  api.post('/quests', (req, res) => {
    const v = validateQuest(req.body || {}); if (v.error) return res.status(400).json(v);
    const q = v.value;
    const now = Date.now();
    const info = db.prepare(`INSERT INTO quests (game_code, slug, title, description, kind, duration_sec, validation, reward, penalty,
      params_json, enabled, weight, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(q.game_code, freeSlug('quests', q.game_code, q.title), q.title, q.description, q.kind, q.duration_sec, q.validation,
        q.reward, q.penalty, q.params_json, q.enabled, q.weight, now, now);
    audit(req, 'quete.creer', q.title, { kind: q.kind });
    res.status(201).json({ quest: questOut(Q.questById.get(info.lastInsertRowid)) });
  });

  api.put('/quests/:id', (req, res) => {
    const old = Q.questById.get(Number(req.params.id));
    if (!old) return res.status(404).json({ error: 'Quête introuvable.' });
    const v = validateQuest({ ...req.body, game_code: old.game_code }); if (v.error) return res.status(400).json(v);
    const q = v.value;
    db.prepare(`UPDATE quests SET title = ?, description = ?, kind = ?, duration_sec = ?, validation = ?, reward = ?, penalty = ?,
      params_json = ?, enabled = ?, weight = ?, updated_at = ? WHERE id = ?`)
      .run(q.title, q.description, q.kind, q.duration_sec, q.validation, q.reward, q.penalty, q.params_json, q.enabled, q.weight,
        Date.now(), old.id);
    audit(req, 'quete.modifier', q.title);
    res.json({ quest: questOut(Q.questById.get(old.id)) });
  });

  api.delete('/quests/:id', (req, res) => {
    const q = Q.questById.get(Number(req.params.id));
    if (!q) return res.status(404).json({ error: 'Quête introuvable.' });
    try {
      db.prepare('DELETE FROM quests WHERE id = ?').run(q.id);
    } catch (err) {
      if (/FOREIGN KEY/.test(err.message)) return res.status(409).json({ error: 'Déjà utilisée dans une partie : désactive-la plutôt.' });
      throw err;
    }
    audit(req, 'quete.supprimer', q.title);
    res.json({ ok: true });
  });

  // ── Mots pièges ──────────────────────────────────────────────────
  api.get('/words', (req, res) => {
    const words = Q.words.all({ q: String(req.query.q || '').slice(0, 40) }).map(w => ({ ...w, enabled: !!w.enabled }));
    const enabled = db.prepare('SELECT COUNT(*) AS n FROM trap_words WHERE enabled = 1').get().n;
    res.json({ words, enabled });
  });

  // Ajout d'un ou plusieurs mots (un par ligne), avec une difficulté commune.
  api.post('/words', (req, res) => {
    const b = req.body || {};
    const difficulty = int(b.difficulty ?? 2, 'Difficulté', 1, 3); if (difficulty.error) return res.status(400).json(difficulty);
    const source = b.source === 'ai' ? 'ai' : 'manual';
    const list = (Array.isArray(b.words) ? b.words : String(b.words || '').split(/\r?\n/))
      .map(w => (typeof w === 'object' && w ? w : { word: w }))
      .map(w => ({ word: String(w.word || '').trim().replace(/\s+/g, ' '), difficulty: Number(w.difficulty) || difficulty.value }))
      .filter(w => w.word);
    if (!list.length) return res.status(400).json({ error: 'Aucun mot.' });
    if (list.length > 200) return res.status(400).json({ error: '200 mots au plus à la fois.' });
    const bad = list.find(w => w.word.length < 2 || w.word.length > 40 || /[<>{}]/.test(w.word));
    if (bad) return res.status(400).json({ error: '« ' + bad.word.slice(0, 40) + ' » : 2 à 40 caractères, sans balise.' });
    let added = 0;
    const now = Date.now();
    db.transaction(() => {
      for (const w of list) added += Q.addWord.run(w.word, 'soirée', Math.min(3, Math.max(1, w.difficulty)), source, now).changes;
    })();
    audit(req, 'mots.ajouter', added + ' mot(s)', { source });
    res.status(201).json({ added, skipped: list.length - added });
  });

  api.patch('/words/:id', (req, res) => {
    const w = Q.wordById.get(Number(req.params.id));
    if (!w) return res.status(404).json({ error: 'Mot introuvable.' });
    const b = req.body || {};
    const enabled = b.enabled === undefined ? w.enabled : (bool(b.enabled) ? 1 : 0);
    const difficulty = int(b.difficulty ?? w.difficulty, 'Difficulté', 1, 3); if (difficulty.error) return res.status(400).json(difficulty);
    db.prepare('UPDATE trap_words SET enabled = ?, difficulty = ? WHERE id = ?').run(enabled, difficulty.value, w.id);
    audit(req, 'mots.modifier', w.word, { enabled: !!enabled, difficulty: difficulty.value });
    res.json({ ok: true });
  });

  api.delete('/words/:id', (req, res) => {
    const w = Q.wordById.get(Number(req.params.id));
    if (!w) return res.status(404).json({ error: 'Mot introuvable.' });
    db.prepare('DELETE FROM trap_words WHERE id = ?').run(w.id);
    audit(req, 'mots.supprimer', w.word);
    res.json({ ok: true });
  });

  // ── IA (Gemini) ──────────────────────────────────────────────────
  api.get('/ai', (req, res) => {
    res.json({ settings: settings.aiPublic(), prompts: Q.prompts.all(), usage: gemini.usage(), defaults: catalog.DEFAULT_PROMPTS });
  });

  api.put('/ai/settings', (req, res) => {
    const b = req.body || {};
    const model = text(b.model, 'Modèle', 3, 80); if (model.error) return res.status(400).json(model);
    if (!/^[\w.-]+$/.test(model.value.replace(/^models\//, ''))) return res.status(400).json({ error: 'Nom de modèle invalide.' });
    const userLimit = int(b.userDailyLimit, 'Quota par compte', 0, 1000); if (userLimit.error) return res.status(400).json(userLimit);
    const globalLimit = int(b.globalDailyLimit, 'Quota global', 0, 100_000); if (globalLimit.error) return res.status(400).json(globalLimit);
    settings.set('ai.enabled', bool(b.enabled), req.user.id);
    settings.set('ai.model', model.value.replace(/^models\//, ''), req.user.id);
    settings.set('ai.userDailyLimit', userLimit.value, req.user.id);
    settings.set('ai.globalDailyLimit', globalLimit.value, req.user.id);
    audit(req, 'ia.reglages', '', { enabled: bool(b.enabled), model: model.value, userLimit: userLimit.value, globalLimit: globalLimit.value });
    res.json({ settings: settings.aiPublic() });
  });

  const aiLimiter = rateLimit({ windowMs: 60_000, max: 10, key: req => 'admin-ai:' + req.user.id });

  // La clé est testée auprès de Google avant d'être enregistrée (chiffrée).
  api.put('/ai/key', aiLimiter, async (req, res, next) => {
    try {
      const key = String((req.body && req.body.key) || '').trim();
      if (!key) {
        settings.setAiKey('', req.user.id);
        audit(req, 'ia.cle.supprimer');
        return res.json({ settings: settings.aiPublic() });
      }
      if (key.length > 200 || /\s/.test(key)) return res.status(400).json({ error: 'Clé invalide.' });
      if (!settings.aiPublic().encryptionReady) return res.status(503).json({ error: 'TOTP_ENC_KEY manquante : impossible de chiffrer la clé.' });
      const models = await gemini.listModels(key);
      settings.setAiKey(key, req.user.id);
      audit(req, 'ia.cle.enregistrer', '…' + key.slice(-4));
      res.json({ settings: settings.aiPublic(), models });
    } catch (err) {
      if (err instanceof gemini.AiError) return res.status(400).json({ error: 'Clé refusée — ' + err.message });
      next(err);
    }
  });

  api.get('/ai/models', aiLimiter, async (req, res, next) => {
    try { res.json({ models: await gemini.listModels() }); } catch (err) {
      if (err instanceof gemini.AiError) return res.status(err.status === 400 ? 400 : 502).json({ error: err.message });
      next(err);
    }
  });

  api.put('/ai/prompts/:purpose', (req, res) => {
    const prompt = Q.promptByPurpose.get(req.params.purpose);
    if (!prompt) return res.status(404).json({ error: 'Usage inconnu.' });
    const b = req.body || {};
    const sys = text(b.system_prompt, 'Prompt', 20, 8000); if (sys.error) return res.status(400).json(sys);
    const t = Number(b.temperature);
    if (!(t >= 0 && t <= 2)) return res.status(400).json({ error: 'Température : entre 0 et 2.' });
    const model = String(b.model || '').trim().replace(/^models\//, '');
    if (model && !/^[\w.-]{3,80}$/.test(model)) return res.status(400).json({ error: 'Nom de modèle invalide.' });
    Q.savePrompt.run(sys.value, t, model || null, Date.now(), req.user.id, prompt.purpose);
    audit(req, 'ia.prompt.modifier', prompt.purpose);
    res.json({ prompt: Q.promptByPurpose.get(prompt.purpose) });
  });

  // Essai d'un prompt depuis l'admin (quota global compté, quota par compte ignoré).
  api.post('/ai/try', aiLimiter, async (req, res, next) => {
    try {
      const purpose = String((req.body && req.body.purpose) || '');
      if (!Q.promptByPurpose.get(purpose)) return res.status(404).json({ error: 'Usage inconnu.' });
      const out = await gemini.generate(purpose, req.body.input, { userId: req.user.id, admin: true });
      res.json(out);
    } catch (err) {
      if (err instanceof gemini.AiError) return res.status(err.status).json({ error: err.message, code: err.code });
      next(err);
    }
  });

  // ── Journal ──────────────────────────────────────────────────────
  api.get('/audit', (req, res) => res.json({ entries: Q.auditList.all() }));

  // ── Statistiques ─────────────────────────────────────────────────
  api.get('/stats', (req, res) => {
    const n = (sql, ...args) => db.prepare(sql).get(...args).n;
    const now = Date.now();
    const ago = days => now - days * 86_400_000;
    let disk = null;
    try {
      const st = fs.statfsSync(require('path').dirname(require('../db/connection').path));
      disk = { freeMb: Math.round((st.bavail * st.bsize) / 1048576), totalMb: Math.round((st.blocks * st.bsize) / 1048576) };
    } catch (_) { disk = null; }
    res.json({
      live: {
        accounts: n('SELECT COUNT(*) AS n FROM users WHERE last_seen_at > ?', now - 5 * 60_000),
        visitors: stats.visitors().live,
        sessions: n("SELECT COUNT(*) AS n FROM game_sessions WHERE status IN ('lobby', 'running', 'paused')"),
        players: n(`SELECT COUNT(*) AS n FROM session_players p JOIN game_sessions s ON s.id = p.session_id
          WHERE s.status IN ('lobby', 'running', 'paused') AND p.status = 'alive'`),
      },
      accounts: {
        total: n('SELECT COUNT(*) AS n FROM users'),
        new24h: n('SELECT COUNT(*) AS n FROM users WHERE created_at > ?', ago(1)),
        new7d: n('SELECT COUNT(*) AS n FROM users WHERE created_at > ?', ago(7)),
        new30d: n('SELECT COUNT(*) AS n FROM users WHERE created_at > ?', ago(30)),
        verified: n('SELECT COUNT(*) AS n FROM users WHERE email_verified = 1'),
        totp: n('SELECT COUNT(*) AS n FROM users WHERE totp_enabled = 1'),
        dau: n('SELECT COUNT(*) AS n FROM users WHERE last_seen_at > ?', ago(1)),
        wau: n('SELECT COUNT(*) AS n FROM users WHERE last_seen_at > ?', ago(7)),
        mau: n('SELECT COUNT(*) AS n FROM users WHERE last_seen_at > ?', ago(30)),
      },
      business: {
        byGame: db.prepare(`SELECT g.code, g.name,
            (SELECT COUNT(*) FROM game_sessions s WHERE s.game_code = g.code AND s.started_at > ?) AS sessions30d,
            (SELECT COUNT(*) FROM session_players p JOIN game_sessions s ON s.id = p.session_id
              WHERE s.game_code = g.code AND s.started_at > ? AND p.role = 'player') AS players30d
          FROM game_types g ORDER BY g.rowid`).all(ago(30), ago(30)),
        solo30d: n('SELECT COUNT(*) AS n FROM solo_runs WHERE started_at > ?', ago(30)),
        alibis: n('SELECT COUNT(*) AS n FROM alibis'),
        packs: n('SELECT COUNT(*) AS n FROM character_packs'),
        ai30d: n("SELECT COUNT(*) AS n FROM ai_generations WHERE created_at > ? AND status = 'ok'", ago(30)),
        sessionsPerDay: db.prepare(`SELECT date(started_at / 1000, 'unixepoch', 'localtime') AS day, COUNT(*) AS n
          FROM game_sessions WHERE started_at > ? GROUP BY day ORDER BY day`).all(ago(30)),
      },
      traffic: stats.traffic(),
      visitors: stats.visitors(),
      system: {
        uptimeSec: Math.round(process.uptime()),
        rssMb: Math.round(process.memoryUsage().rss / 1048576),
        loadavg: os.loadavg().map(x => Math.round(x * 100) / 100),
        eventLoop: stats.eventLoop(),
        dbMb: Math.round(security.dbSize() / 104857.6) / 10,
        disk,
        node: process.version,
        commit: require('../lib/assets').COMMIT,
      },
    });
  });

  // ── Sécurité ─────────────────────────────────────────────────────
  const ctx = req => ({ req, port, host, prod: PROD, trustProxy });
  api.get('/security', async (req, res, next) => {
    try { res.json(await security.runChecks(ctx(req))); } catch (err) { next(err); }
  });
  api.post('/security/run', rateLimit({ windowMs: 60_000, max: 2, key: req => 'secrun:' + req.user.id }), async (req, res, next) => {
    try {
      await security.refreshDeps();
      audit(req, 'securite.relancer');
      res.json(await security.runChecks(ctx(req)));
    } catch (err) { next(err); }
  });

  return router;
}

module.exports = { createAdminRouter, accessOf, validatePower, validateQuest };
