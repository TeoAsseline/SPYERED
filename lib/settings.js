/**
 * lib/settings.js — réglages de l'Agence (table app_settings, valeurs JSON).
 *
 * La clé Gemini est chiffrée en AES-256-GCM avec TOTP_ENC_KEY (même chiffrement que les secrets
 * 2FA) : une copie de la base ne suffit pas à la lire. Elle ne ressort jamais en clair vers le
 * navigateur, seulement ses 4 derniers caractères.
 */
'use strict';

const { db } = require('../db/connection');
const totp = require('./totp');

const DEFAULTS = {
  'ai.enabled': false,
  'ai.model': 'gemini-2.5-flash',
  'ai.userDailyLimit': 20,          // générations par compte et par jour
  'ai.globalDailyLimit': 500,       // garde-fou de coût pour toute l'app
};

const Q = {
  get: db.prepare('SELECT value FROM app_settings WHERE key = ?'),
  put: db.prepare(`INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
                   ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at,
                     updated_by = excluded.updated_by`),
  del: db.prepare('DELETE FROM app_settings WHERE key = ?'),
};

function get(key) {
  const row = Q.get.get(key);
  if (!row) return DEFAULTS[key];
  try { return JSON.parse(row.value); } catch (_) { return DEFAULTS[key]; }
}

function set(key, value, userId = null) {
  Q.put.run(key, JSON.stringify(value), Date.now(), userId);
}

/** Enregistre la clé Gemini chiffrée (chaîne vide = suppression). */
function setAiKey(plain, userId) {
  const key = String(plain || '').trim();
  if (!key) { Q.del.run('ai.key'); return; }
  set('ai.key', totp.encrypt(key), userId);
}

/** Clé Gemini en clair, pour le serveur uniquement (null si absente ou indéchiffrable). */
function aiKey() {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY;   // prioritaire si défini dans .env
  const blob = get('ai.key');
  if (!blob) return null;
  try { return totp.decrypt(blob); } catch (_) { return null; }
}

/** Vue sûre des réglages IA pour l'admin. */
function aiPublic() {
  const key = aiKey();
  return {
    enabled: get('ai.enabled'),
    model: get('ai.model'),
    userDailyLimit: get('ai.userDailyLimit'),
    globalDailyLimit: get('ai.globalDailyLimit'),
    hasKey: !!key,
    keyHint: key ? '…' + key.slice(-4) : null,
    keyFromEnv: !!process.env.GEMINI_API_KEY,
    encryptionReady: totp.available(),
  };
}

module.exports = { get, set, setAiKey, aiKey, aiPublic, DEFAULTS };
