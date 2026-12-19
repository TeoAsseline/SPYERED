/**
 * routes/auth.js — inscription, connexion, double authentification, liens e-mail, mot de passe.
 * Monté sur /api/auth. Les liens reçus par e-mail s'ouvrent sur /lien/:token (voir showLink
 * et consumeLink, montés dans server.js car ils renvoient une page ou une redirection).
 *
 * Règles (STANDARDS § 1) : argon2id, 12 caractères minimum, Pwned Passwords, réponses
 * neutres, session_version, freins persistés, anti pré-détournement, TOTP obligatoire
 * pour les admins.
 */
'use strict';

const express = require('express');
const crypto  = require('crypto');

const users = require('../db/users');
const { publicUser, startSession } = require('../middleware/auth');
const { validateEmail } = require('../lib/email');
const { sendMail, SMTP_READY } = require('../lib/mailer');
const { hashPassword, verifyPassword, passwordProblem } = require('../lib/password');
const throttle = require('../lib/throttle');
const totp = require('../lib/totp');
const { rateLimit } = require('../lib/rate-limit');
const { verifyTurnstile, TURNSTILE_SITE_KEY } = require('../lib/turnstile');
const { BASE_URL } = require('../lib/url');

const router = express.Router();

const PROD = process.env.NODE_ENV === 'production';
const ALLOW_REGISTRATION = String(process.env.ALLOW_REGISTRATION || 'true') !== 'false';

/** Page où l'on arrive une fois connecté : le QG de l'agent. */
const APP_HOME = '/app';

const USERNAME_RE = /^[a-zA-Z0-9_.-]{3,20}$/;
const TOKEN_RE = /^[a-f0-9]{64}$/;
const MIN = 60_000;
const TOKEN_TTL = { verify: 24 * 60 * MIN, magic: 15 * MIN, reset: 30 * MIN, email_change: 30 * MIN };
const MAIL_KIND = { verify: 'verify', magic: 'magic', reset: 'reset', email_change: 'email' };
const PENDING_2FA_MS = 5 * MIN;

const hashToken = token => crypto.createHash('sha256').update(token).digest('hex');

// ── Envoi des liens ──────────────────────────────────────────────
// Une adresse ne reçoit pas plus d'un e-mail du même type par minute : sans cela, n'importe
// qui peut bombarder une boîte de réception (et griller la réputation du SMTP).
const MAIL_COOLDOWN_MS = 60_000;
const lastMail = new Map();          // type:destinataire -> horodatage du dernier envoi
setInterval(() => {
  const limit = Date.now() - MAIL_COOLDOWN_MS;
  for (const [k, t] of lastMail) if (t < limit) lastMail.delete(k);
}, 5 * MIN).unref();

function cooled(key) {
  const last = lastMail.get(key);
  if (last && Date.now() - last < MAIL_COOLDOWN_MS) return false;
  if (lastMail.size >= 20_000) lastMail.delete(lastMail.keys().next().value);
  lastMail.set(key, Date.now());
  return true;
}

/**
 * Génère un lien à usage unique et l'envoie par e-mail.
 * Le jeton n'est stocké que haché : une fuite de la base ne donne accès à aucun compte.
 */
async function issueLink(user, kind, to = user.email) {
  if (!cooled(kind + ':' + to)) return { sent: true, throttled: true };   // le lien précédent reste valable
  const token = crypto.randomBytes(32).toString('hex');
  users.issueToken(user.id, kind, hashToken(token), TOKEN_TTL[kind], kind === 'email_change' ? to : null);
  const sent = await sendMail(MAIL_KIND[kind], to, BASE_URL + '/lien/' + token);
  // En production, le lien de secours ne doit JAMAIS revenir dans la réponse HTTP :
  // sans cela, n'importe qui pourrait valider une adresse qui ne lui appartient pas.
  if (PROD && sent.devLink) {
    return { sent: false, error: "L'envoi d'e-mails n'est pas configuré sur ce serveur. Préviens l'administrateur." };
  }
  return sent;
}

/** Message sans lien à usage unique (compte existant, avis à l'ancienne adresse). */
async function notify(kind, to) {
  if (!cooled(kind + ':' + to)) return;
  await sendMail(kind, to, BASE_URL + '/connexion');
}

// ── Limiteurs ────────────────────────────────────────────────────
// AUTH_LIMIT_PER_10MIN : inscriptions et envois de liens par IP (20 par défaut ; relevé par les tests).
const AUTH_LIMIT = parseInt(process.env.AUTH_LIMIT_PER_10MIN || '20', 10);
const authLimiter = rateLimit({
  windowMs: 10 * MIN, max: AUTH_LIMIT,
  message: 'Trop de tentatives. Réessaie dans 10 minutes.',
});
const identifierLimiter = rateLimit({
  windowMs: 10 * MIN, max: Math.max(10, Math.floor(AUTH_LIMIT / 2)),
  message: 'Trop de demandes pour cette adresse. Réessaie dans 10 minutes.',
  key: req => {
    const id = String((req.body && (req.body.identifier || req.body.email)) || '').trim().toLowerCase();
    return id ? 'id:' + id.slice(0, 254) : '';
  },
});

/** Frein persistant (SQLite) : répond 429 si l'IP ou le compte doit encore attendre. */
function braked(req, res, accountId, scope) {
  const wait = throttle.waitSeconds(req.ip, accountId, scope);
  if (!wait) return false;
  res.setHeader('Retry-After', wait);
  res.status(429).json({ error: 'Trop d’essais. Réessaie dans ' + (wait > 90 ? Math.ceil(wait / 60) + ' min' : wait + ' s') + '.' });
  return true;
}

function needLogin(req, res) {
  if (req.user) return false;
  res.status(401).json({ error: 'Connexion requise.' });
  return true;
}

/** Termine une connexion : nouvelle session (anti-fixation). */
function openSession(req, res, user, done) {
  req.session.regenerate(err => {
    if (err) return res.status(500).json({ error: 'Session impossible à créer.' });
    startSession(req, user);
    done();
  });
}

/** Vérifie un code TOTP ou un code de secours pour ce compte ; consomme ce qui doit l'être. */
function checkSecondFactor(user, code) {
  const value = String(code || '').trim();
  if (!user.totp_enabled || !user.totp_secret_enc) return false;
  if (/^\d{6}$/.test(value.replace(/\s+/g, ''))) {
    let secret;
    try { secret = totp.decrypt(user.totp_secret_enc); } catch (_) { return false; }
    const step = totp.verifyCode(secret, value, user.totp_last_step);
    if (step < 0) return false;
    return users.S.setTotpStep.run(step, user.id, step).changes === 1;
  }
  return users.useBackupCode(user.id, totp.hashBackup(value));
}

/** Mot de passe (s'il existe) redemandé avant une opération sensible. */
async function passwordOk(user, given) {
  if (!user.password_hash) return true;       // compte sans mot de passe : la session seule fait foi
  return (await verifyPassword(user.password_hash, given)).ok;
}

/** Recharge la session courante après une action qui a changé session_version. */
function refreshSession(req, userId) {
  const fresh = users.byId(userId);
  req.session.sv = fresh.session_version;
  return fresh;
}

// ── État de session ──────────────────────────────────────────────
router.get('/me', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const pending = req.session.pending2fa;
  res.json({
    user: req.user ? publicUser(req.user) : null,
    allowRegistration: ALLOW_REGISTRATION,
    smtpReady: SMTP_READY,
    turnstileSiteKey: TURNSTILE_SITE_KEY,
    pending2fa: !!(pending && Date.now() - pending.at < PENDING_2FA_MS),
  });
});

// ── Inscription ──────────────────────────────────────────────────
router.post('/register', authLimiter, async (req, res) => {
  if (!ALLOW_REGISTRATION) return res.status(403).json({ error: 'Les inscriptions sont fermées.' });
  if (!await verifyTurnstile(req.body.turnstile, req.ip)) {
    return res.status(400).json({ error: 'Vérification anti-robot échouée, recharge la page.' });
  }

  const username = String(req.body.username || '').trim();
  const displayName = String(req.body.displayName || '').normalize('NFKC').trim().replace(/\s+/g, ' ');
  const password = String(req.body.password || '');

  if (!USERNAME_RE.test(username)) {
    return res.status(400).json({ error: 'Pseudo : 3 à 20 caractères (lettres, chiffres, . _ -).' });
  }
  if ([...displayName].length < 2 || [...displayName].length > 24 || /[<>]/.test(displayName)) {
    return res.status(400).json({ error: 'Prénom affiché en jeu : 2 à 24 caractères.' });
  }
  const check = await validateEmail(req.body.email);
  if (!check.ok) return res.status(400).json({ error: check.error });

  const problem = await passwordProblem(password, { username, email: check.email, display_name: displayName });
  if (problem) return res.status(400).json({ error: problem });

  // Les pseudos sont visibles des autres joueurs : dire qu'il est pris ne révèle rien.
  if (users.byUsername(username)) return res.status(409).json({ error: 'Ce pseudo est déjà pris.' });

  const answer = { needsVerification: true, email: check.email, sent: true };
  const hash = await hashPassword(password);         // même travail dans les deux cas

  // Adresse déjà inscrite : même réponse, et c'est un mail « tu as déjà un compte » qui part.
  if (users.byEmail(check.email)) {
    notify('exists', check.email).catch(() => {});
    return res.status(201).json(answer);
  }

  let user;
  try {
    user = users.create({ username, displayName, email: check.email, passwordHash: hash });
  } catch (err) {
    // Course entre deux inscriptions simultanées : même réponse neutre.
    if (/UNIQUE/.test(err.message)) return res.status(201).json(answer);
    throw err;
  }
  const sent = await issueLink(user, 'verify');

  // Pas de connexion ici (réponse identique à celle d'une adresse déjà inscrite) : on retient
  // seulement que CE navigateur a choisi le mot de passe (voir consumeLink).
  req.session.registeredUserId = user.id;
  res.status(201).json({ ...answer, sent: sent.sent, devLink: sent.devLink, error: sent.error });
});

// ── Connexion par mot de passe ───────────────────────────────────
router.post('/login', async (req, res) => {
  const identifier = String(req.body.identifier || '').trim().slice(0, 254);
  const password = String(req.body.password || '');

  const user = users.byIdentifier(identifier);
  if (braked(req, res, user && user.id, 'login')) return;

  // Réponse et durée identiques que le compte existe ou non (hachage factice sinon).
  const { ok, rehash } = await verifyPassword(user && user.password_hash, password);
  if (!ok) {
    throttle.failure(req.ip, user && user.id, 'login');
    return res.status(401).json({ error: 'Identifiants incorrects.' });
  }
  throttle.success(req.ip, user.id, 'login');
  if (rehash) users.S.rehash.run(await hashPassword(password), user.id);

  if (user.disabled_at) return res.status(403).json({ error: 'Ce compte est suspendu. Contacte l’administrateur.' });

  if (user.totp_enabled) {
    return req.session.regenerate(err => {
      if (err) return res.status(500).json({ error: 'Session impossible à créer.' });
      req.session.pending2fa = { id: user.id, at: Date.now(), sv: user.session_version };
      res.json({ needs2fa: true });
    });
  }
  openSession(req, res, user, () => res.json({
    user: publicUser(user),
    setup2fa: !!user.is_admin,                 // admin sans 2FA : il doit l'activer avant /admin
    next: APP_HOME,
  }));
});

// ── Deuxième étape : code TOTP ou code de secours ────────────────
router.post('/2fa/login', async (req, res) => {
  const pending = req.session.pending2fa;
  const user = pending && Date.now() - pending.at <= PENDING_2FA_MS ? users.byId(pending.id) : null;
  if (!user || user.disabled_at || user.session_version !== pending.sv) {
    delete req.session.pending2fa;
    return res.status(401).json({ error: 'Étape expirée : reconnecte-toi.', code: 'expired' });
  }
  if (braked(req, res, user.id, '2fa')) return;
  if (!checkSecondFactor(user, req.body.code)) {
    throttle.failure(req.ip, user.id, '2fa');
    return res.status(401).json({ error: 'Code incorrect.' });
  }
  throttle.success(req.ip, user.id, '2fa');
  const fresh = users.byId(user.id);
  openSession(req, res, fresh, () => res.json({ user: publicUser(fresh), next: APP_HOME }));
});

// ── Liens par e-mail : confirmation, connexion sans mot de passe, mot de passe oublié ──
// Réponses volontairement identiques, que l'adresse existe ou non.
router.post('/resend', authLimiter, identifierLimiter, async (req, res) => {
  const user = users.byEmail(req.body.email);
  const answer = { ok: true, message: 'Si un compte non confirmé existe pour cette adresse, un lien vient d’être envoyé.' };
  if (!user || user.email_verified || user.disabled_at) return res.json(answer);
  const sent = await issueLink(user, 'verify');
  res.json({ ...answer, devLink: sent.devLink });
});

router.post('/magic', authLimiter, identifierLimiter, async (req, res) => {
  const user = users.byEmail(req.body.email);
  const answer = { ok: true, message: 'Si un compte existe pour cette adresse, un lien de connexion vient d’être envoyé.' };
  if (!user || user.disabled_at) return res.json(answer);
  // Un compte jamais confirmé reçoit son lien de vérification : il vaut aussi connexion.
  const sent = await issueLink(user, user.email_verified ? 'magic' : 'verify');
  res.json({ ...answer, devLink: sent.devLink });
});

router.post('/forgot', authLimiter, identifierLimiter, async (req, res) => {
  const user = users.byEmail(req.body.email);
  const answer = { ok: true, message: 'Si un compte existe pour cette adresse, un lien de réinitialisation vient d’être envoyé.' };
  if (!user || user.disabled_at) return res.json(answer);
  const sent = await issueLink(user, 'reset');
  res.json({ ...answer, devLink: sent.devLink });
});

/**
 * Nouveau mot de passe depuis un lien de réinitialisation (page /lien/:token).
 * Le lien prouve la possession de l'adresse : elle est confirmée au passage. Toutes les
 * sessions sont coupées, et aucune n'est ouverte : la connexion repasse par la 2FA s'il y en a une.
 */
router.post('/reset', authLimiter, async (req, res) => {
  const token = String(req.body.token || '');
  const password = String(req.body.password || '');
  if (!TOKEN_RE.test(token)) return res.status(400).json({ error: 'Lien invalide ou expiré.' });

  // Politique vérifiée AVANT de consommer le lien : une faute de frappe ne le grille pas.
  const tok = users.tokenUser(hashToken(token), 'reset');
  if (!tok) return res.status(400).json({ error: 'Lien invalide ou expiré.' });
  const problem = await passwordProblem(password, tok);
  if (problem) return res.status(400).json({ error: problem });

  const consumed = users.consumeToken(hashToken(token));
  if (!consumed || consumed.kind !== 'reset') return res.status(400).json({ error: 'Lien invalide ou expiré.' });
  const hash = await hashPassword(password);
  users.S.setPassword.run(hash, consumed.user_id);
  users.S.markVerified.run(consumed.user_id);
  req.session.regenerate(() => res.json({ ok: true }));
});

// ── Déconnexion ──────────────────────────────────────────────────
router.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('spyered.sid');
    res.json({ ok: true });
  });
});

// ── Choix / changement du mot de passe (connecté) ────────────────
router.post('/password', async (req, res) => {
  if (needLogin(req, res)) return;
  const user = req.user;
  if (braked(req, res, user.id, 'password')) return;

  // Un mot de passe existant doit être confirmé ; un compte qui n'en a pas en choisit un librement.
  if (!await passwordOk(user, req.body.current)) {
    throttle.failure(req.ip, user.id, 'password');
    return res.status(403).json({ error: 'Mot de passe actuel incorrect.' });
  }
  const password = String(req.body.password || '');
  const problem = await passwordProblem(password, user);
  if (problem) return res.status(400).json({ error: problem });

  // +1 sur session_version : toutes les AUTRES sessions sont coupées ; celle-ci suit.
  users.S.setPassword.run(await hashPassword(password), user.id);
  res.json({ ok: true, user: publicUser(refreshSession(req, user.id)) });
});

// ── Double authentification (profil) ─────────────────────────────
router.get('/2fa', (req, res) => {
  if (needLogin(req, res)) return;
  res.json({
    enabled: !!req.user.totp_enabled,
    backupLeft: req.user.totp_enabled ? users.backupLeft(req.user.id) : 0,
    available: totp.available(),
    required: !!req.user.is_admin,
  });
});

/** Étape 1 : secret proposé (gardé en session tant qu'il n'est pas confirmé par un code). */
router.post('/2fa/setup', async (req, res) => {
  if (needLogin(req, res)) return;
  if (!totp.available()) return res.status(503).json({ error: 'La double authentification n’est pas configurée sur ce serveur (TOTP_ENC_KEY).' });
  if (req.user.totp_enabled) return res.status(400).json({ error: 'La double authentification est déjà active.' });
  if (braked(req, res, req.user.id, 'password')) return;
  if (!await passwordOk(req.user, req.body.password)) {
    throttle.failure(req.ip, req.user.id, 'password');
    return res.status(403).json({ error: 'Mot de passe incorrect.' });
  }
  const secret = totp.newSecret();
  req.session.totpSetup = { secret, at: Date.now() };
  res.json(await totp.enrolment(secret, req.user.email));
});

/** Étape 2 : le premier code valide active la 2FA et renvoie les codes de secours (une seule fois). */
router.post('/2fa/enable', (req, res) => {
  if (needLogin(req, res)) return;
  const setup = req.session.totpSetup;
  if (!setup || Date.now() - setup.at > 15 * MIN) return res.status(400).json({ error: 'Recommence la configuration.' });
  if (braked(req, res, req.user.id, '2fa')) return;
  const step = totp.verifyCode(setup.secret, req.body.code);
  if (step < 0) {
    throttle.failure(req.ip, req.user.id, '2fa');
    return res.status(400).json({ error: 'Code incorrect : vérifie l’heure de ton téléphone et réessaie.' });
  }
  const backup = totp.newBackupCodes();
  users.S.setTotp.run(totp.encrypt(setup.secret), 1, req.user.id);
  users.S.setTotpStep.run(step, req.user.id, step);
  users.replaceBackupCodes(req.user.id, backup.hashes);
  delete req.session.totpSetup;
  res.json({ ok: true, backupCodes: backup.codes, user: publicUser(refreshSession(req, req.user.id)) });
});

router.post('/2fa/disable', async (req, res) => {
  if (needLogin(req, res)) return;
  const user = req.user;
  if (!user.totp_enabled) return res.json({ ok: true });
  if (user.is_admin) return res.status(403).json({ error: 'La double authentification est obligatoire pour un compte administrateur.' });
  if (braked(req, res, user.id, '2fa')) return;
  if (!await passwordOk(user, req.body.password) || !checkSecondFactor(user, req.body.code)) {
    throttle.failure(req.ip, user.id, '2fa');
    return res.status(403).json({ error: 'Mot de passe ou code incorrect.' });
  }
  users.S.setTotp.run(null, 0, user.id);
  users.replaceBackupCodes(user.id, []);
  res.json({ ok: true, user: publicUser(refreshSession(req, user.id)) });
});

router.post('/2fa/backup-codes', (req, res) => {
  if (needLogin(req, res)) return;
  if (!req.user.totp_enabled) return res.status(400).json({ error: 'Active d’abord la double authentification.' });
  if (braked(req, res, req.user.id, '2fa')) return;
  if (!checkSecondFactor(req.user, req.body.code)) {
    throttle.failure(req.ip, req.user.id, '2fa');
    return res.status(403).json({ error: 'Code incorrect.' });
  }
  const backup = totp.newBackupCodes();
  users.replaceBackupCodes(req.user.id, backup.hashes);
  res.json({ ok: true, backupCodes: backup.codes });
});

// ── Changement d'adresse e-mail ──────────────────────────────────
// Mot de passe (et code 2FA) redemandés, lien vers la nouvelle adresse, avis à l'ancienne.
router.post('/email', authLimiter, async (req, res) => {
  if (needLogin(req, res)) return;
  const user = req.user;
  if (braked(req, res, user.id, 'password')) return;
  const passOk = await passwordOk(user, req.body.password);
  const codeOk = !user.totp_enabled || checkSecondFactor(user, req.body.code);
  if (!passOk || !codeOk) {
    throttle.failure(req.ip, user.id, 'password');
    return res.status(403).json({ error: user.totp_enabled ? 'Mot de passe ou code incorrect.' : 'Mot de passe incorrect.' });
  }
  const check = await validateEmail(req.body.email);
  if (!check.ok) return res.status(400).json({ error: check.error });
  if (check.email === user.email) return res.status(400).json({ error: 'C’est déjà ton adresse.' });

  const answer = { ok: true, message: 'Si cette adresse est libre, un lien de confirmation vient d’y être envoyé.' };
  if (users.byEmail(check.email)) return res.json(answer);       // neutre : on ne dit pas qu'elle est prise

  const sent = await issueLink(user, 'email_change', check.email);
  notify('email-notice', user.email).catch(() => {});
  res.json({ ...answer, devLink: sent.devLink, error: sent.error });
});

// ── Liens e-mail : page « Continuer » puis consommation ──────────
/**
 * Ouverture d'un lien e-mail (GET) : ne consomme RIEN.
 * Les antivirus de messagerie visitent les liens reçus ; si le GET consommait le jeton, il
 * serait grillé avant le clic. La page affiche un bouton « Continuer » (POST), ou le
 * formulaire de nouveau mot de passe pour une réinitialisation.
 */
function showLink(renderPage) {
  return (req, res) => {
    const token = String(req.params.token || '');
    const peek = TOKEN_RE.test(token) ? users.peekToken(hashToken(token)) : null;
    const mode = !peek ? 'invalid' : peek.kind === 'reset' ? 'reset' : 'continue';
    res.setHeader('Cache-Control', 'no-store');
    res.type('html').send(renderPage('lien.html')
      .replaceAll('{{MODE}}', mode)
      .replaceAll('{{TOKEN}}', peek ? token : ''));       // jeton validé (64 hex) : rien à échapper
  };
}

/**
 * Consommation d'un lien de confirmation, de connexion ou de nouvelle adresse (POST).
 *
 * Pré-détournement de compte : quelqu'un peut s'inscrire avec l'adresse d'un autre et
 * choisir le mot de passe. À la PREMIÈRE confirmation, le mot de passe n'est conservé que
 * si le lien est ouvert dans le navigateur qui a fait l'inscription ; sinon il est effacé
 * (et toutes les sessions coupées) : le propriétaire de l'adresse en choisit un.
 *
 * Un compte avec 2FA ne se connecte pas sur un simple lien : il passe par l'étape du code.
 */
function consumeLink(req, res) {
  const token = String(req.params.token || '');
  const tok = TOKEN_RE.test(token) ? users.peekToken(hashToken(token)) : null;
  if (!tok || tok.kind === 'reset') return res.redirect(303, '/connexion?erreur=lien');

  const consumed = users.consumeToken(hashToken(token));
  if (!consumed) return res.redirect(303, '/connexion?erreur=lien');
  const user = users.byId(consumed.user_id);
  if (!user) return res.redirect(303, '/connexion?erreur=lien');
  if (user.disabled_at) return res.redirect(303, '/connexion?erreur=suspendu');

  let target = APP_HOME;
  if (consumed.kind === 'email_change') {
    if (!consumed.new_email || users.byEmail(consumed.new_email)) return res.redirect(303, '/connexion?erreur=lien');
    users.S.applyEmail.run(consumed.new_email, user.id);   // nouvelle adresse + toutes les sessions coupées
    target = '/compte?adresse=1';
  } else if (consumed.kind === 'verify' && !user.email_verified) {
    const sameBrowser = req.session.registeredUserId === user.id;
    const resetPassword = !sameBrowser && !!user.password_hash;
    if (resetPassword) users.S.clearPassword.run(user.id);
    users.S.markVerified.run(user.id);
    // Mot de passe effacé : direction le dossier pour en choisir un ; sinon, le QG.
    target = resetPassword ? '/compte?bienvenue=1&motdepasse=1' : APP_HOME + '?bienvenue=1';
  }

  const fresh = users.byId(user.id);
  req.session.regenerate(err => {
    if (err) return res.redirect(303, '/connexion?erreur=session');
    if (fresh.totp_enabled) {
      req.session.pending2fa = { id: fresh.id, at: Date.now(), sv: fresh.session_version };
      return req.session.save(() => res.redirect(303, '/connexion?etape=2fa'));
    }
    startSession(req, fresh);
    req.session.save(() => res.redirect(303, target));
  });
}

/** Connexion instantanée en invité (rejoindre une partie ou tester le solo sans inscription). */
router.post('/guest', authLimiter, (req, res, next) => {
  if (!ALLOW_REGISTRATION) return res.status(403).json({ error: 'Les accès invités sont fermés.' });
  const raw = String((req.body && req.body.displayName) || '').normalize('NFKC').trim().replace(/\s+/g, ' ');
  if ([...raw].length < 2 || [...raw].length > 24 || /[<>]/.test(raw)) {
    return res.status(400).json({ error: 'Prénom affiché en jeu : 2 à 24 caractères.' });
  }
  const tag = crypto.randomBytes(4).toString('hex');
  const username = 'invite_' + tag;
  const email = username + '@invite.spyered.local';
  const id = users.S.createGuest.run(username, raw, email, Date.now()).lastInsertRowid;
  const user = users.byId(id);
  req.session.regenerate(err => {
    if (err) return next(err);
    startSession(req, user);
    req.session.save(err2 => {
      if (err2) return next(err2);
      res.status(201).json({ user: publicUser(user) });
    });
  });
});

/** Convertit un compte invité en compte permanent (pseudo, e-mail, mot de passe). */
router.post('/convert', authLimiter, async (req, res) => {
  if (needLogin(req, res)) return;
  if (!req.user.is_guest) return res.status(400).json({ error: 'Ce compte est déjà permanent.' });
  const body = req.body || {};
  const displayName = String(body.displayName || req.user.display_name).normalize('NFKC').trim().replace(/\s+/g, ' ');
  if ([...displayName].length < 2 || [...displayName].length > 24 || /[<>]/.test(displayName)) {
    return res.status(400).json({ error: 'Prénom affiché en jeu : 2 à 24 caractères.' });
  }
  const username = String(body.username || '').trim();
  if (!USERNAME_RE.test(username)) {
    return res.status(400).json({ error: 'Pseudo : 3 à 20 caractères (lettres, chiffres, point, tiret, tiret bas).' });
  }
  const em = await validateEmail(body.email);
  if (!em.ok) return res.status(400).json({ error: em.error });
  const pwProblem = await passwordProblem(body.password, { username, displayName, email: em.email });
  if (pwProblem) return res.status(400).json({ error: pwProblem });

  const byU = users.byUsername(username);
  if (byU && byU.id !== req.user.id) return res.status(409).json({ error: 'Ce pseudo est déjà pris.' });
  const byE = users.byEmail(em.email);
  if (byE && byE.id !== req.user.id) return res.status(409).json({ error: 'Cette adresse e-mail est déjà utilisée.' });

  const hash = await hashPassword(body.password);
  users.S.convertGuest.run(username, displayName, em.email, hash, req.user.id);
  const fresh = refreshSession(req, req.user.id);
  const sent = await issueLink(fresh, 'verify');
  res.json({ ok: true, user: publicUser(fresh), devLink: sent.devLink });
});

module.exports = router;
module.exports.showLink = showLink;
module.exports.consumeLink = consumeLink;
module.exports.APP_HOME = APP_HOME;
module.exports.checkSecondFactor = checkSecondFactor;
