/**
 * tests/sessions.test.js — parties par l'API et le temps réel : créer, rejoindre, salon poussé par
 * socket.io, retrait, annulation, notifications (jamais le drapeau « faux »), Web Push, origines.
 */
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { io } = require('socket.io-client');
const Database = require('better-sqlite3');
const { startServer, client, registerAndLogin } = require('./helpers');

let srv;
before(async () => { srv = await startServer({ PUSH_SEND: 'false' }); });
after(async () => { await srv.stop(); });

const sockets = [];
after(() => sockets.forEach(s => s.close()));

function connect(c, origin = srv.url) {
  return new Promise((resolve, reject) => {
    const s = io(srv.url, { transports: ['websocket'], extraHeaders: { cookie: c.cookie, origin }, reconnection: false, forceNew: true });
    sockets.push(s);
    s.on('connect', () => resolve(s));
    s.on('connect_error', reject);
  });
}
const next = (s, evt, pred = () => true, ms = 3000) => new Promise((resolve, reject) => {
  const t = setTimeout(() => { s.off(evt, h); reject(new Error('Pas reçu : ' + evt)); }, ms);
  function h(x) { if (pred(x)) { clearTimeout(t); s.off(evt, h); resolve(x); } }
  s.on(evt, h);
});
const emit = (s, evt, data) => new Promise(resolve => s.emit(evt, data, resolve));

test('jeux disponibles ; créer exige une adresse confirmée', async () => {
  const anon = client(srv.url);
  assert.equal((await anon.get('/api/games')).status, 401);
  const { c } = await registerAndLogin(srv.url, 'hote_jeux');
  const g = await c.get('/api/games');
  assert.deepEqual(g.data.games.map(x => x.code), ['foulard', 'alibi', 'dossier', 'solo']);
  assert.deepEqual(g.data.games.filter(x => x.playable).map(x => x.code), ['foulard', 'alibi', 'dossier']);

  // Compte non confirmé : connecté, mais pas de création.
  const u = client(srv.url);
  const reg = await u.post('/api/auth/register', { username: 'pasconfirme', displayName: 'Pas', email: 'pasconfirme@example.org', password: 'une phrase de passe solide 42' });
  assert.equal(reg.status, 201);
  const login = await u.post('/api/auth/login', { identifier: 'pasconfirme', password: 'une phrase de passe solide 42' });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  const r = await u.post('/api/sessions', { game: 'dossier' });
  assert.equal(r.status, 403);
  assert.equal((await c.post('/api/sessions', { game: 'solo' })).status, 400);
});

test('salon en direct : rejoindre, liste poussée, retrait, annulation, notifications', async () => {
  const host = await registerAndLogin(srv.url, 'hote_salon');
  const p1 = await registerAndLogin(srv.url, 'agent_un');
  const p2 = await registerAndLogin(srv.url, 'agent_deux');

  const created = await host.c.post('/api/sessions', { game: 'dossier', title: 'Soirée <b>test</b>' });
  assert.equal(created.status, 200);
  const code = created.data.code;
  assert.match(code, /^[A-Z2-9]{6}$/);

  // La page existe ; un curieux voit l'aperçu, pas la liste.
  const page = await p1.c.get('/partie/' + code);
  assert.equal(page.status, 200);
  assert.match(page.data, /socket\.io\/socket\.io\.js/);
  const peek = await p1.c.get('/api/sessions/' + code.toLowerCase());
  assert.equal(peek.data.session.member, false);
  assert.equal(peek.data.session.players, undefined);
  assert.equal((await p1.c.get('/api/sessions/ZZZZZZ')).status, 404);

  // Socket de l'hôte : il suit la partie.
  const hs = await connect(host.c);
  const watched = await emit(hs, 'watch', { code });
  assert.equal(watched.ok, true);
  assert.equal(watched.state.playerCount, 1);

  // Un non-membre ne peut pas suivre la partie par socket.
  const s1 = await connect(p1.c);
  assert.equal((await emit(s1, 'watch', { code })).ok, false);

  const pushed = next(hs, 'state', s => s.playerCount === 2);
  const joined = await p1.c.post('/api/sessions/' + code + '/join');
  assert.equal(joined.status, 200);
  assert.equal(joined.data.session.member, true);
  const st = await pushed;
  assert.ok(st.players.some(p => p.name === 'Agent agent_un'));
  assert.equal((await emit(s1, 'watch', { code })).ok, true);

  await p2.c.post('/api/sessions/' + code + '/join');
  const mine = await p2.c.get('/api/sessions');
  assert.equal(mine.data.sessions[0].code, code);

  // Seul l'hôte lance, retire, annule ; lancer à 3 (il en faut 4) est refusé proprement.
  assert.equal((await p1.c.post('/api/sessions/' + code + '/start')).status, 403);
  const start = await host.c.post('/api/sessions/' + code + '/start');
  assert.equal(start.status, 409);
  assert.equal(start.data.code, 'notenough');

  // Retrait : la notification arrive au retiré par son socket.
  const s2 = await connect(p2.c);
  const notified = next(s2, 'notification');
  const p2Id = (await host.c.get('/api/sessions/' + code)).data.session.players.find(p => p.name === 'Agent agent_deux').id;
  assert.equal((await host.c.post('/api/sessions/' + code + '/kick', { playerId: p2Id })).status, 200);
  const n = await notified;
  assert.match(n.title, /Retiré/);
  assert.equal('is_fake' in n || 'fake' in n, false, 'le drapeau « faux » ne sort jamais');
  assert.equal((await p2.c.post('/api/sessions/' + code + '/join')).status, 403);

  // Annulation : le joueur restant voit l'état « annulée » poussé.
  const cancelled = next(s1, 'state', s => s.status === 'cancelled');
  assert.equal((await host.c.post('/api/sessions/' + code + '/cancel')).status, 200);
  await cancelled;

  const inbox = await p1.c.get('/api/notifications');
  assert.ok(inbox.data.unread >= 1);
  assert.ok(inbox.data.notifications.some(x => /annulée/.test(x.title)));
  assert.ok(inbox.data.notifications.every(x => !('is_fake' in x) && !('fake' in x)));
  await p1.c.post('/api/notifications/read', {});
  assert.equal((await p1.c.get('/api/notifications')).data.unread, 0);

  // QR code et revanche après fin/annulation
  const qr = await host.c.get('/api/sessions/' + code + '/qr');
  assert.equal(qr.status, 200);
  assert.match(qr.data.qr, /^data:image\/png;base64,/);

  assert.equal((await p2.c.post('/api/sessions/' + code + '/rematch')).status, 403);
  const rematch = await host.c.post('/api/sessions/' + code + '/rematch');
  assert.equal(rematch.status, 200);
  assert.ok(rematch.data.code && rematch.data.code !== code);
  const inbox2 = await p1.c.get('/api/notifications');
  assert.ok(inbox2.data.notifications.some(x => /Revanche ouverte/.test(x.title)));
});

test('socket : connexion requise, origine étrangère refusée', async () => {
  const anon = client(srv.url);
  await assert.rejects(connect(anon), /Connexion requise/);
  const { c } = await registerAndLogin(srv.url, 'agent_origine');
  await assert.rejects(connect(c, 'https://pirate.example'));
  const ok = await connect(c);
  assert.ok(ok.connected);
});

test('Web Push : clé VAPID générée et chiffrée, abonnement validé', async () => {
  const { c } = await registerAndLogin(srv.url, 'agent_push');
  const k = await c.get('/api/push/key');
  assert.equal(k.data.enabled, true);
  assert.match(k.data.publicKey, /^[\w-]{80,}$/);
  assert.equal(k.data.subscribed, false);

  assert.equal((await c.post('/api/push/subscribe', { subscription: { endpoint: 'http://non-https.example/x', keys: { p256dh: 'a'.repeat(87), auth: 'b'.repeat(22) } } })).status, 400);
  assert.equal((await c.post('/api/push/subscribe', { subscription: { endpoint: 'https://push.example/x', keys: { p256dh: '<script>', auth: 'b' } } })).status, 400);
  const sub = { endpoint: 'https://push.example/abc', keys: { p256dh: 'B' + 'a'.repeat(86), auth: 'b'.repeat(22) } };
  assert.equal((await c.post('/api/push/subscribe', { subscription: sub })).status, 201);
  assert.equal((await c.get('/api/push/key')).data.subscribed, true);
  assert.equal((await c.get('/api/push/key')).data.publicKey, k.data.publicKey, 'clé stable');

  const db = new Database(srv.env.DB_PATH, { readonly: true });
  const stored = JSON.parse(db.prepare("SELECT value FROM app_settings WHERE key = 'push.vapid'").get().value);
  db.close();
  assert.ok(stored.privateEnc && !('privateKey' in stored), 'clé privée chiffrée en base');

  await c.post('/api/push/unsubscribe', { endpoint: sub.endpoint });
  assert.equal((await c.get('/api/push/key')).data.subscribed, false);
});
