/**
 * middleware/auth.js — sessions, contrôle d'accès et protection CSRF.
 */
'use strict';

const users = require('../db/users');

const SEEN_EVERY_MS = 5 * 60_000;                 // last_seen_at écrit au plus toutes les 5 min
const ABSOLUTE_MS   = 90 * 24 * 60 * 60_000;      // une session meurt 90 jours après la connexion

/** Ce que la session et le front connaissent d'un compte (jamais le hachage ni le secret 2FA). */
const publicUser = u => ({
  id: u.id,
  username: u.username,
  displayName: u.display_name,
  email: u.email,
  isAdmin: !!u.is_admin,
  emailVerified: !!u.email_verified,
  isGuest: !!u.is_guest,
  totp: !!u.totp_enabled,
  hasPassword: !!u.password_hash,
  sound: !!u.sound_enabled,
  vibration: !!u.vibration_enabled,
});

/** Ouvre une session pour ce compte (à appeler après regenerate). */
function startSession(req, user) {
  const now = Date.now();
  users.S.touchLogin.run(now, now, user.id);
  req.session.uid = user.id;
  req.session.sv = user.session_version;
  req.session.loginAt = now;
  req.session.seenAt = now;
}

/**
 * Relit le compte derrière une session et la valide : compte supprimé ou suspendu,
 * session_version changée ou session trop vieille → plus personne. Renvoie le compte
 * frais, ou null. Servira aussi aux sockets (étape 4).
 *
 * Un compte à l'adresse non confirmée garde sa session (il peut rejoindre une partie),
 * mais les actions sensibles exigent requireVerified.
 */
function validateSession(sess) {
  if (!sess || !sess.uid) return null;
  const user = users.byId(sess.uid);
  const tooOld = !sess.loginAt || Date.now() - sess.loginAt > ABSOLUTE_MS;
  if (!user || user.disabled_at || tooOld || user.session_version !== sess.sv) return null;
  return user;
}

/** Pour chaque requête : session validée, droits relus en base, activité notée. */
function loadUser(req, res, next) {
  const sess = req.session;
  if (!sess || !sess.uid) return next();
  const user = validateSession(sess);
  if (!user) {
    delete sess.uid; delete sess.sv; delete sess.loginAt; delete sess.seenAt;
    return next();
  }
  const now = Date.now();
  if (!sess.seenAt || now - sess.seenAt > SEEN_EVERY_MS) {
    sess.seenAt = now;
    users.S.touchSeen.run(now, user.id);
  }
  req.user = user;
  next();
}

const isApi = req => req.originalUrl.startsWith('/api/');

/** Bloque la route si personne n'est connecté (page → redirection vers /connexion). */
function requireLogin(req, res, next) {
  if (req.user) return next();
  if (!isApi(req) && req.method === 'GET' && req.accepts('html')) {
    return res.redirect('/connexion?suite=' + encodeURIComponent(req.originalUrl));
  }
  return res.status(401).json({ error: 'Connexion requise.' });
}

/** Actions sensibles (créer une partie, générer avec l'IA…) : adresse e-mail confirmée exigée. */
function requireVerified(req, res, next) {
  if (!req.user) return requireLogin(req, res, next);
  if (req.user.email_verified) return next();
  return res.status(403).json({
    error: 'Confirme d’abord ton adresse e-mail (lien reçu à l’inscription).', code: 'unverified',
  });
}

/**
 * CSRF : toute requête qui modifie quelque chose doit venir du site lui-même.
 * SameSite=Lax couvre déjà l'essentiel ; ce contrôle d'Origin/Referer ferme le reste.
 * Une requête sans aucun des deux est refusée.
 */
function sameOrigin(allowedOrigins, { prod }) {
  const allowed = new Set(allowedOrigins);
  return (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    let origin = req.get('origin');
    if (!origin || origin === 'null') {
      const ref = req.get('referer');
      try { origin = ref ? new URL(ref).origin : ''; } catch (_) { origin = ''; }
    }
    if (origin && allowed.has(origin)) return next();
    // Développement : accès par l'IP locale du PC (téléphones du réseau) — même hôte que la requête.
    if (origin && !prod) {
      try { if (new URL(origin).host === req.get('host')) return next(); } catch (_) { /* refus */ }
    }
    if (isApi(req)) return res.status(403).json({ error: 'Requête refusée (origine inconnue).' });
    return res.status(403).type('text').send('Requête refusée (origine inconnue).');
  };
}

module.exports = {
  publicUser, startSession, validateSession, loadUser, requireLogin, requireVerified, sameOrigin, ABSOLUTE_MS,
};
