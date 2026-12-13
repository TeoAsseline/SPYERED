/**
 * routes/account.js — profil du joueur connecté : préférences, historique, suppression du compte.
 * Monté sur /api/account (connexion requise).
 */
'use strict';

const express = require('express');

const users = require('../db/users');
const { publicUser, requireLogin } = require('../middleware/auth');
const { verifyPassword } = require('../lib/password');
const throttle = require('../lib/throttle');

const router = express.Router();
router.use(requireLogin);

/** Préférences : prénom affiché en jeu, sons, vibrations. */
router.patch('/profile', (req, res) => {
  const u = req.user;
  const body = req.body || {};
  let displayName = u.display_name;
  if (body.displayName !== undefined) {
    displayName = String(body.displayName).normalize('NFKC').trim().replace(/\s+/g, ' ');
    if ([...displayName].length < 2 || [...displayName].length > 24 || /[<>]/.test(displayName)) {
      return res.status(400).json({ error: 'Prénom affiché en jeu : 2 à 24 caractères.' });
    }
  }
  const sound = body.sound === undefined ? u.sound_enabled : (body.sound ? 1 : 0);
  const vibration = body.vibration === undefined ? u.vibration_enabled : (body.vibration ? 1 : 0);
  users.S.profile.run(displayName, sound, vibration, u.id);
  res.json({ ok: true, user: publicUser(users.byId(u.id)) });
});

/** Historique des parties terminées (multijoueur et solo). */
router.get('/history', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    games: users.S.history.all(req.user.id),
    solo: users.S.soloHistory.all(req.user.id),
  });
});

/**
 * Suppression du compte (RGPD) : mot de passe redemandé s'il existe.
 * Les parties passées restent lisibles pour les autres joueurs (prénom copié, user_id à NULL).
 */
router.post('/delete', async (req, res) => {
  const u = req.user;
  if (u.is_admin) return res.status(403).json({ error: 'Un compte administrateur ne peut pas se supprimer lui-même.' });
  const wait = throttle.waitSeconds(req.ip, u.id, 'password');
  if (wait) return res.status(429).json({ error: 'Trop d’essais. Réessaie dans ' + wait + ' s.' });
  if (u.password_hash && !(await verifyPassword(u.password_hash, req.body.password)).ok) {
    throttle.failure(req.ip, u.id, 'password');
    return res.status(403).json({ error: 'Mot de passe incorrect.' });
  }
  if (String(req.body.confirm || '').trim().toUpperCase() !== 'SUPPRIMER') {
    return res.status(400).json({ error: 'Écris SUPPRIMER pour confirmer.' });
  }
  users.S.remove.run(u.id);
  req.session.destroy(() => {
    res.clearCookie('spyered.sid');
    res.json({ ok: true });
  });
});

module.exports = router;
