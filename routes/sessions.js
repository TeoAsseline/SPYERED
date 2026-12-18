/**
 * routes/sessions.js — API des parties multijoueurs, des notifications et du Web Push.
 *
 *   /api/sessions            mes parties ouvertes, créer, voir, rejoindre, quitter, retirer, lancer,
 *                            annuler, action propre au jeu
 *   /api/notifications       dernières notifications, marquer comme lues
 *   /api/push                clé publique VAPID, s'abonner, se désabonner
 *
 * Toutes les routes exigent une connexion ; créer une partie exige une adresse confirmée.
 */
'use strict';

const express = require('express');
const QRCode = require('qrcode');
const { db } = require('../db/connection');
const users = require('../db/users');
const { requireLogin, requireVerified } = require('../middleware/auth');
const { rateLimit } = require('../lib/rate-limit');
const { engine, EngineError } = require('../game/engine');
const push = require('../lib/push');

const sessions = express.Router();
const notifications = express.Router();
const pushRouter = express.Router();
const games = express.Router();
for (const r of [sessions, notifications, pushRouter, games]) r.use(requireLogin);

// Jeux proposés dans le QG : ouverts ou non, bornes de joueurs, lançables (module présent).
const modules = require('../game/modules');
const GQ = db.prepare('SELECT code, name, enabled, min_players, max_players FROM game_types ORDER BY rowid');
games.get('/', (req, res) => {
  res.json({ games: GQ.all().map(g => ({ code: g.code, name: g.name, enabled: !!g.enabled, minPlayers: g.min_players,
    maxPlayers: g.max_players, playable: !!modules[g.code] })) });
});

/** Exécute une opération du moteur et traduit ses refus en réponses JSON. */
const run = fn => (req, res, next) => {
  try {
    const out = fn(req, res);
    if (!res.headersSent) res.json(out === undefined ? { ok: true } : out);
  } catch (err) {
    if (err instanceof EngineError) return res.status(err.status).json({ error: err.message, code: err.code });
    next(err);
  }
};

const joinLimiter = rateLimit({ windowMs: 60_000, max: 30, key: req => 'join:' + req.user.id });
const actionLimiter = rateLimit({ windowMs: 10_000, max: 30, key: req => 'act:' + req.user.id });

// ── Parties ──────────────────────────────────────────────────────
sessions.get('/', run(req => ({ sessions: engine.mine(req.user.id) })));

sessions.post('/', requireVerified, run(req => {
  const s = engine.create(req.user, { game: String(req.body.game || ''), title: req.body.title });
  return { code: s.code };
}));

sessions.get('/:code', run(req => ({ session: engine.stateFor(engine.session(req.params.code), req.user.id) })));

sessions.post('/:code/join', joinLimiter, run(req => {
  const s = engine.join(req.user, req.params.code);
  return { session: engine.stateFor(s, req.user.id) };
}));
sessions.post('/:code/leave', run(req => { engine.leave(req.user, req.params.code); }));
sessions.post('/:code/kick', run(req => { engine.kick(req.user, req.params.code, req.body.playerId); }));
sessions.post('/:code/start', run(req => { engine.start(req.user, req.params.code); }));
sessions.post('/:code/cancel', run(req => { engine.cancel(req.params.code, { user: req.user, by: 'host' }); }));
sessions.post('/:code/action', actionLimiter, run(req => engine.action(req.user, req.params.code, String(req.body.action || ''), req.body.data)));

sessions.post('/:code/invite', rateLimit({ windowMs: 60_000, max: 20, key: req => 'invite:' + req.user.id }), run(req => {
  const s = engine.hosted(req.user, req.params.code);
  if (s.status !== 'lobby') throw new EngineError('Les invitations ne sont possibles qu’au salon.', 409);
  const allAllies = users.S.allies.all(req.user.id).map(a => a.id);
  const requested = Array.isArray(req.body && req.body.userIds) ? req.body.userIds.map(Number).filter(Number.isInteger) : allAllies;
  const members = new Set(engine.memberUserIds(s.id));
  const targets = requested.filter(uid => allAllies.includes(uid) && !members.has(uid));
  for (const uid of targets) {
    engine.notify(uid, s.id, {
      kind: 'info',
      title: 'Invitation en mission',
      body: req.user.display_name + ' t’invite dans « ' + s.title + ' » (' + s.code + ').',
      data: { url: '/partie/' + s.code },
    });
  }
  return { ok: true, invited: targets.length };
}));

sessions.get('/:code/qr', async (req, res, next) => {
  try {
    const s = engine.session(req.params.code);
    const base = (process.env.BASE_URL || (req.protocol + '://' + req.get('host'))).replace(/\/$/, '');
    const url = base + '/partie/' + s.code;
    const qr = await QRCode.toDataURL(url, { margin: 1, width: 220, color: { dark: '#FAFAFA', light: '#09090B' } });
    res.json({ qr, url });
  } catch (err) {
    if (err instanceof EngineError) return res.status(err.status).json({ error: err.message, code: err.code });
    next(err);
  }
});

sessions.post('/:code/rematch', requireVerified, run(req => {
  const s = engine.session(req.params.code);
  if (s.status !== 'finished' && s.status !== 'cancelled') {
    throw new EngineError('La partie doit être terminée pour lancer une revanche.', 409);
  }
  const members = engine.memberUserIds(s.id);
  if (!members.includes(req.user.id)) throw new EngineError('Tu ne faisais pas partie de cette opération.', 403);
  const next = engine.create(req.user, { game: s.game_code, title: s.title });
  for (const uid of members) {
    if (uid === req.user.id) continue;
    engine.notify(uid, next.id, {
      kind: 'info',
      title: 'Revanche ouverte',
      body: req.user.display_name + ' relance « ' + next.title + ' ».',
      data: { url: '/partie/' + next.code },
    });
  }
  return { code: next.code };
}));

// ── Notifications ────────────────────────────────────────────────
const NQ = {
  list: db.prepare(`SELECT id, session_id, kind, title, body, data_json, created_at, read_at FROM notifications
    WHERE user_id = ? ORDER BY id DESC LIMIT 50`),
  unread: db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL'),
  readAll: db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL'),
  readUpTo: db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND id <= ?'),
};

// is_fake n'est jamais lu ici : un faux indice ressemble trait pour trait à un vrai.
notifications.get('/', (req, res) => {
  const items = NQ.list.all(req.user.id).map(n => {
    let data = {};
    try { data = JSON.parse(n.data_json); } catch (_) { data = {}; }
    return { id: n.id, sessionId: n.session_id, kind: n.kind, title: n.title, body: n.body, data, createdAt: n.created_at, read: !!n.read_at };
  });
  res.json({ notifications: items, unread: NQ.unread.get(req.user.id).n });
});

notifications.post('/read', (req, res) => {
  const upTo = Number(req.body.upTo);
  if (Number.isInteger(upTo) && upTo > 0) NQ.readUpTo.run(Date.now(), req.user.id, upTo);
  else NQ.readAll.run(Date.now(), req.user.id);
  res.json({ ok: true });
});

// ── Web Push ─────────────────────────────────────────────────────
pushRouter.get('/key', (req, res) => {
  res.json({ enabled: push.enabled(), publicKey: push.publicKey(), subscribed: push.hasSubscription(req.user.id) });
});

pushRouter.post('/subscribe', rateLimit({ windowMs: 60_000, max: 10, key: req => 'push:' + req.user.id }), (req, res) => {
  if (!push.enabled()) return res.status(503).json({ error: 'Notifications push indisponibles sur ce serveur.' });
  const problem = push.subscribe(req.user.id, req.body.subscription, req.get('user-agent'));
  if (problem) return res.status(400).json({ error: problem });
  res.status(201).json({ ok: true });
});

pushRouter.post('/unsubscribe', (req, res) => {
  push.unsubscribe(req.user.id, req.body.endpoint);
  res.json({ ok: true });
});

module.exports = { sessions, notifications, push: pushRouter, games };
