/**
 * game/realtime.js — temps réel (socket.io) et livraison des notifications.
 *
 * Le socket ne sert qu'à POUSSER : les actions passent par l'API REST (contrôle CSRF, validation,
 * transactions). Salons :
 *   u:<userId>     tous les appareils d'un compte (notifications)
 *   s:<sessionId>  les sockets qui regardent une partie
 * À chaque changement d'une partie, la vue de chaque compte qui la regarde est recalculée par le
 * moteur (stateFor) : chacun ne reçoit que ce qu'il a le droit de voir.
 *
 * Notifications : enregistrées en base (le drapeau « faux indice » y reste), envoyées au socket si
 * l'app est ouverte et visible, sinon en Web Push.
 */
'use strict';

const { Server } = require('socket.io');
const { db } = require('../db/connection');
const { validateSession } = require('../middleware/auth');
const { engine } = require('./engine');
const push = require('../lib/push');

const EVENTS_PER_10S = 40;
const SOCKETS_PER_USER = 12;
const THROTTLE_MS = 150;

const Q = {
  session: db.prepare('SELECT * FROM game_sessions WHERE id = ?'),
  byCode: db.prepare('SELECT * FROM game_sessions WHERE code = ?'),
  member: db.prepare('SELECT 1 FROM session_players WHERE session_id = ? AND user_id = ?'),
  addNotif: db.prepare(`INSERT INTO notifications (user_id, session_id, kind, title, body, data_json, is_fake, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
  pushed: db.prepare('UPDATE notifications SET pushed_at = ? WHERE id = ?'),
};

let io = null;

/** Ce qu'un client reçoit d'une notification : jamais is_fake. */
const publicNotif = (id, n, at) => ({ id, kind: n.kind, title: n.title, body: n.body, data: n.data, sessionId: n.sessionId, createdAt: at, read: false });

function attach(server, { sessionMiddleware, allowedOrigins, prod }) {
  const allowed = new Set(allowedOrigins);
  io = new Server(server, {
    cors: { origin: false },
    serveClient: true,
    maxHttpBufferSize: 8 * 1024,
    // Seules les pages du site ouvrent un socket : un site tiers ne pilote rien avec le cookie du visiteur.
    allowRequest: (req, cb) => {
      const origin = req.headers.origin;
      if (!origin) return cb(null, true);
      if (allowed.has(origin)) return cb(null, true);
      try { if (!prod && new URL(origin).host === req.headers.host) return cb(null, true); } catch (_) { /* refus */ }
      cb('Origine refusée', false);
    },
  });
  io.engine.use(sessionMiddleware);

  io.use((socket, next) => {
    const user = validateSession(socket.request.session);
    if (!user) return next(new Error('Connexion requise.'));
    const room = io.sockets.adapter.rooms.get('u:' + user.id);
    if (room && room.size >= SOCKETS_PER_USER) return next(new Error('Trop de connexions ouvertes.'));
    socket.data.userId = user.id;
    socket.data.visible = true;
    next();
  });

  io.on('connection', socket => {
    socket.join('u:' + socket.data.userId);

    let budget = { count: 0, reset: Date.now() + 10_000 };
    socket.use((packet, next) => {
      const now = Date.now();
      if (now > budget.reset) budget = { count: 0, reset: now + 10_000 };
      if (++budget.count > EVENTS_PER_10S) return;
      // Session coupée entre-temps (mot de passe changé, compte suspendu) : on raccroche.
      if (!validateSession(socket.request.session)) { socket.disconnect(true); return; }
      next();
    });

    socket.on('presence', data => { socket.data.visible = !!(data && data.visible); });

    socket.on('watch', (data, cb) => {
      const reply = typeof cb === 'function' ? cb : () => {};
      const code = String((data && data.code) || '').toUpperCase();
      const s = /^[A-Z0-9]{6}$/.test(code) && Q.byCode.get(code);
      if (!s) return reply({ ok: false, error: 'Partie introuvable.' });
      const uid = socket.data.userId;
      if (s.host_user_id !== uid && !Q.member.get(s.id, uid)) return reply({ ok: false, error: 'Tu ne fais pas partie de cette partie.' });
      for (const r of socket.rooms) if (r.startsWith('s:')) socket.leave(r);
      socket.join('s:' + s.id);
      reply({ ok: true, state: engine.stateFor(s, uid) });
    });

    socket.on('unwatch', () => { for (const r of socket.rooms) if (r.startsWith('s:')) socket.leave(r); });
  });

  // ── Diffusion des vues, regroupée par partie ─────────────────────
  const timers = new Map();
  engine.on('changed', sessionId => {
    if (timers.has(sessionId)) return;
    // Une erreur de vue d'un jeu ne doit jamais faire tomber le serveur (promesse rejetée non gérée).
    timers.set(sessionId, setTimeout(() => {
      timers.delete(sessionId);
      broadcast(sessionId).catch(err => console.error('  ⚠️  Diffusion de la partie ' + sessionId + ' :', err.message));
    }, THROTTLE_MS));
  });

  engine.on('notify', n => { deliver(n).catch(err => console.error('  ⚠️  Notification :', err.message)); });

  return io;
}

async function broadcast(sessionId) {
  const s = Q.session.get(sessionId);
  if (!s || !io) return;
  const sockets = await io.in('s:' + sessionId).fetchSockets();
  const views = new Map();
  for (const sock of sockets) {
    const uid = sock.data.userId;
    if (!views.has(uid)) views.set(uid, engine.stateFor(s, uid));
    const view = views.get(uid);
    sock.emit('state', view);
    if (!view.member) sock.leave('s:' + sessionId);       // retiré de la partie : il ne la suit plus
  }
}

async function deliver(n) {
  const at = Date.now();
  const id = Q.addNotif.run(n.userId, n.sessionId || null, n.kind, n.title, n.body, JSON.stringify(n.data || {}), n.fake ? 1 : 0, at).lastInsertRowid;
  const payload = publicNotif(id, n, at);
  let visible = false;
  if (io) {
    const sockets = await io.in('u:' + n.userId).fetchSockets();
    for (const s of sockets) { s.emit('notification', payload); if (s.data.visible) visible = true; }
  }
  // App fermée ou en arrière-plan : Web Push (le titre et le texte suffisent, rien de plus n'est envoyé).
  if (!visible && push.hasSubscription(n.userId)) {
    const sent = await push.send(n.userId, { title: n.title, body: n.body, url: (n.data && n.data.url) || '/app', tag: 'spyered-' + id });
    if (sent) Q.pushed.run(Date.now(), id);
  }
}

function liveStats() {
  if (!io) return { sockets: 0, users: 0 };
  let users = 0;
  for (const [name] of io.sockets.adapter.rooms) if (name.startsWith('u:')) users++;
  return { sockets: io.engine.clientsCount, users };
}

module.exports = { attach, liveStats, publicNotif };
