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

/** Statistiques agrégées et badges de l'agent connecté. */
router.get('/stats', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const uid = req.user.id;
  const m = users.S.multiStats.get(uid) || { played: 0, wins: 0, directed: 0 };
  const s = users.S.soloStats.get(uid) || { played: 0, wins: 0, best: 0 };
  const elims = (users.S.eliminations.get(uid) || { n: 0 }).n;
  const alibis = (users.S.alibisCount.get(uid) || { n: 0 }).n;
  const allies = users.S.allies.all(uid).length;
  const totalPlayed = m.played + s.played;
  const totalWins = m.wins + s.wins;

  const badges = [
    { id: 'first_mission', label: 'Première mission', desc: 'Terminer une partie (solo ou multi)', unlocked: totalPlayed >= 1 },
    { id: 'solo_hunter', label: 'Limier', desc: 'Réussir une enquête en mode Solo', unlocked: s.wins >= 1 },
    { id: 'solo_master', label: 'Maître espion', desc: '5 victoires solo ou 900+ points', unlocked: s.wins >= 5 || s.best >= 900 },
    { id: 'multi_winner', label: 'Survivant d’élite', desc: 'Finir 1er d’une partie multijoueur', unlocked: m.wins >= 1 },
    { id: 'eliminator', label: 'Ombre létale', desc: 'Réussir 3 éliminations en opération', unlocked: elims >= 3 },
    { id: 'director', label: 'Directeur de terrain', desc: 'Diriger une partie de Foulard Rouge', unlocked: m.directed >= 1 },
    { id: 'author', label: 'Faussaire', desc: 'Écrire un alibi dans l’Atelier', unlocked: alibis >= 1 },
    { id: 'squad', label: 'Esprit d’équipe', desc: 'Ajouter un agent à son escouade', unlocked: allies >= 1 },
  ];

  res.json({
    multi: m,
    solo: s,
    eliminations: elims,
    alibis,
    allies,
    totalPlayed,
    totalWins,
    winRate: totalPlayed ? Math.round((totalWins / totalPlayed) * 100) : 0,
    badges,
  });
});

/** Escouade : liste des alliés et suggestions d'anciens coéquipiers. */
router.get('/allies', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const uid = req.user.id;
  const now = Date.now();
  const allies = users.S.allies.all(uid).map(a => ({
    id: a.id,
    username: a.username,
    displayName: a.display_name,
    lastSeenAt: a.last_seen_at,
    online: !!(a.last_seen_at && now - a.last_seen_at < 5 * 60_000),
    wins: a.wins || 0,
    bestSolo: a.best_solo || 0,
  }));
  const suggestions = users.S.recentPeers.all(uid).map(p => ({
    id: p.id,
    username: p.username,
    displayName: p.display_name,
  }));
  res.json({ allies, suggestions });
});

/** Ajoute un agent à l'escouade par son pseudo. */
router.post('/allies', (req, res) => {
  const username = String(req.body?.username || '').trim();
  if (!username) return res.status(400).json({ error: 'Indique le pseudo de l’agent.' });
  const target = users.byUsername(username);
  if (!target || target.disabled_at) return res.status(404).json({ error: 'Agent introuvable.' });
  if (target.id === req.user.id) return res.status(400).json({ error: 'Tu fais déjà partie de ta propre escouade.' });
  users.S.addAlly.run(req.user.id, target.id, Date.now());
  res.json({ ok: true, ally: { id: target.id, username: target.username, displayName: target.display_name, lastSeenAt: target.last_seen_at } });
});

/** Retire un agent de l'escouade. */
router.delete('/allies/:id', (req, res) => {
  const allyId = Number(req.params.id);
  if (!Number.isInteger(allyId) || allyId <= 0) return res.status(400).json({ error: 'Identifiant invalide.' });
  users.S.removeAlly.run(req.user.id, allyId);
  res.json({ ok: true });
});

/** Ligue hebdomadaire : Top 10 de la semaine (solo + victoires multi). */
router.get('/leaderboard', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const d = new Date();
  const day = (d.getUTCDay() + 6) % 7; // 0 = lundi
  const weekStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
  const rows = users.S.weeklyLeague.all(weekStart, weekStart);
  res.json({ top: rows.map((r, i) => ({ rank: i + 1, name: r.display_name, points: r.points, isMe: r.id === req.user.id })) });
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
