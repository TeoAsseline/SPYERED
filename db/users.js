/**
 * db/users.js — accès aux comptes, jetons des liens e-mail et codes de secours 2FA.
 *
 * Toute action qui doit couper les autres sessions incrémente session_version
 * (mot de passe, réinitialisation, 2FA, changement d'adresse, action admin).
 */
'use strict';

const { db } = require('./connection');

const S = {
  byId:        db.prepare('SELECT * FROM users WHERE id = ?'),
  byEmail:     db.prepare('SELECT * FROM users WHERE email = ?'),
  byUsername:  db.prepare('SELECT * FROM users WHERE username = ?'),
  create:      db.prepare(`INSERT INTO users (username, display_name, email, password_hash, created_at)
                           VALUES (?, ?, ?, ?, ?)`),
  touchLogin:  db.prepare('UPDATE users SET last_login_at = ?, last_seen_at = ? WHERE id = ?'),
  touchSeen:   db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?'),
  rehash:      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?'),
  setPassword: db.prepare('UPDATE users SET password_hash = ?, session_version = session_version + 1 WHERE id = ?'),
  clearPassword: db.prepare('UPDATE users SET password_hash = NULL, session_version = session_version + 1 WHERE id = ?'),
  markVerified: db.prepare('UPDATE users SET email_verified = 1 WHERE id = ?'),
  applyEmail:  db.prepare(`UPDATE users SET email = ?, email_verified = 1, session_version = session_version + 1
                           WHERE id = ?`),
  setTotp:     db.prepare(`UPDATE users SET totp_secret_enc = ?, totp_enabled = ?, totp_last_step = NULL,
                             session_version = session_version + 1 WHERE id = ?`),
  // Écriture conditionnelle : deux requêtes simultanées avec le même code, une seule passe.
  setTotpStep: db.prepare(`UPDATE users SET totp_last_step = ?
                           WHERE id = ? AND (totp_last_step IS NULL OR totp_last_step < ?)`),
  profile:     db.prepare('UPDATE users SET display_name = ?, sound_enabled = ?, vibration_enabled = ? WHERE id = ?'),
  remove:      db.prepare('DELETE FROM users WHERE id = ?'),
  purgeUnverified: db.prepare('DELETE FROM users WHERE email_verified = 0 AND created_at < ?'),

  // Jetons : un seul lien actif par compte et par usage ; consommation atomique.
  dropTokens:  db.prepare('DELETE FROM auth_tokens WHERE user_id = ? AND kind = ? AND used_at IS NULL'),
  addToken:    db.prepare(`INSERT INTO auth_tokens (user_id, kind, token_hash, new_email, created_at, expires_at)
                           VALUES (?, ?, ?, ?, ?, ?)`),
  tokenUser:   db.prepare(`SELECT u.* FROM auth_tokens t JOIN users u ON u.id = t.user_id
                           WHERE t.token_hash = ? AND t.kind = ? AND t.used_at IS NULL AND t.expires_at > ?`),
  peekToken:   db.prepare(`SELECT kind FROM auth_tokens WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?`),
  useToken:    db.prepare(`UPDATE auth_tokens SET used_at = ?
                           WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING *`),
  purgeTokens: db.prepare('DELETE FROM auth_tokens WHERE expires_at < ?'),

  // Codes de secours
  dropBackup:  db.prepare('DELETE FROM totp_backup_codes WHERE user_id = ?'),
  addBackup:   db.prepare('INSERT INTO totp_backup_codes (user_id, code_hash) VALUES (?, ?)'),
  useBackup:   db.prepare(`UPDATE totp_backup_codes SET used_at = ?
                           WHERE user_id = ? AND code_hash = ? AND used_at IS NULL`),
  backupLeft:  db.prepare('SELECT COUNT(*) AS n FROM totp_backup_codes WHERE user_id = ? AND used_at IS NULL'),

  // Historique des parties terminées
  history:     db.prepare(`SELECT gs.id, gs.game_code, gt.name AS game_name, gs.title, gs.started_at, gs.ended_at,
                             sp.role, sp.status, sp.final_rank, sp.score,
                             (SELECT COUNT(*) FROM session_players p WHERE p.session_id = gs.id AND p.role = 'player') AS players
                           FROM session_players sp
                           JOIN game_sessions gs ON gs.id = sp.session_id
                           JOIN game_types gt ON gt.code = gs.game_code
                           WHERE sp.user_id = ? AND gs.status = 'finished'
                           ORDER BY gs.ended_at DESC LIMIT 100`),
  soloHistory: db.prepare(`SELECT r.id, r.status, r.result, r.score, r.started_at, r.ended_at, c.title
                           FROM solo_runs r JOIN solo_cases c ON c.id = r.case_id
                           WHERE r.user_id = ? AND r.status != 'running'
                           ORDER BY r.started_at DESC LIMIT 100`),
};

const byId = id => S.byId.get(id);
const byEmail = email => S.byEmail.get(String(email || '').trim().toLowerCase());
const byUsername = name => S.byUsername.get(String(name || '').trim());
const byIdentifier = id => byEmail(id) || byUsername(id);

function create({ username, displayName, email, passwordHash }) {
  const id = S.create.run(username, displayName, email, passwordHash, Date.now()).lastInsertRowid;
  return byId(id);
}

/** Remplace le lien actif de ce compte pour cet usage. */
function issueToken(userId, kind, tokenHash, ttlMs, newEmail = null) {
  const now = Date.now();
  db.transaction(() => {
    S.dropTokens.run(userId, kind);
    S.addToken.run(userId, kind, tokenHash, newEmail, now, now + ttlMs);
  })();
}

/** Usage d'un lien encore valable, sans le consommer (page « Continuer »). */
const peekToken = tokenHash => S.peekToken.get(tokenHash, Date.now());

/** Compte visé par un lien encore valable de cet usage, sans le consommer. */
const tokenUser = (tokenHash, kind) => S.tokenUser.get(tokenHash, kind, Date.now());

/** Consomme un lien valable (une seule fois) ; renvoie la ligne du jeton ou undefined. */
const consumeToken = tokenHash => {
  const now = Date.now();
  return S.useToken.get(now, tokenHash, now);
};

function replaceBackupCodes(userId, hashes) {
  db.transaction(() => {
    S.dropBackup.run(userId);
    for (const h of hashes) S.addBackup.run(userId, h);
  })();
}

const useBackupCode = (userId, hash) => S.useBackup.run(Date.now(), userId, hash).changes === 1;
const backupLeft = userId => S.backupLeft.get(userId).n;

const DAY = 24 * 60 * 60_000;

/** Comptes jamais confirmés : supprimés au bout de 7 jours. Jetons expirés : purgés. */
function purge() {
  const now = Date.now();
  const users = S.purgeUnverified.run(now - 7 * DAY).changes;
  S.purgeTokens.run(now - DAY);
  return users;
}

module.exports = {
  S, byId, byEmail, byUsername, byIdentifier, create, issueToken, peekToken, tokenUser, consumeToken,
  replaceBackupCodes, useBackupCode, backupLeft, purge,
};
