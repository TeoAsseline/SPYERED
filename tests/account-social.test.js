/**
 * tests/account-social.test.js — statistiques d'agent, badges et escouade (/api/account/stats, /allies).
 */
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, client, registerAndLogin } = require('./helpers');

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });

test('stats, badges et escouade : accès, ajout, retrait, validation', async () => {
  assert.equal((await client(srv.url).get('/api/account/stats')).status, 401);
  assert.equal((await client(srv.url).get('/api/account/allies')).status, 401);

  const { c: alice, user: uAlice } = await registerAndLogin(srv.url, 'alice_soc');
  const { c: bob, user: uBob } = await registerAndLogin(srv.url, 'bob_soc');

  // Stats initiales : 0 mission, badge squad verrouillé
  const st0 = await alice.get('/api/account/stats');
  assert.equal(st0.status, 200);
  assert.equal(st0.data.totalPlayed, 0);
  assert.equal(st0.data.badges.find(b => b.id === 'squad').unlocked, false);

  // Erreurs d'ajout d'allié
  assert.equal((await alice.post('/api/account/allies', { username: '' })).status, 400);
  assert.equal((await alice.post('/api/account/allies', { username: uAlice.username })).status, 400);
  assert.equal((await alice.post('/api/account/allies', { username: 'inconnu_xyz' })).status, 404);

  // Ajout valide (insensible à la casse)
  const add = await alice.post('/api/account/allies', { username: uBob.username.toUpperCase() });
  assert.equal(add.status, 200);
  assert.equal(add.data.ally.id, uBob.id);

  const list = await alice.get('/api/account/allies');
  assert.equal(list.status, 200);
  assert.equal(list.data.allies.length, 1);
  assert.equal(list.data.allies[0].username, uBob.username);

  // Le badge squad est désormais débloqué
  const st1 = await alice.get('/api/account/stats');
  assert.equal(st1.data.allies, 1);
  assert.equal(st1.data.badges.find(b => b.id === 'squad').unlocked, true);

  // Invitation d'un allié dans un salon
  const created = await alice.post('/api/sessions', { game: 'foulard', title: 'Test Escouade' });
  const inv = await alice.post('/api/sessions/' + created.data.code + '/invite', {});
  assert.equal(inv.status, 200);
  assert.equal(inv.data.invited, 1);
  const bobInbox = await bob.get('/api/notifications');
  assert.ok(bobInbox.data.notifications.some(n => /Invitation en mission/.test(n.title)));

  // Retrait
  const del = await alice.del('/api/account/allies/' + uBob.id);
  assert.equal(del.status, 200);
  const list2 = await alice.get('/api/account/allies');
  assert.equal(list2.data.allies.length, 0);

  // Ligue hebdomadaire
  const lb = await alice.get('/api/account/leaderboard');
  assert.equal(lb.status, 200);
  assert.ok(Array.isArray(lb.data.top));
});
