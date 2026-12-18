/**
 * tests/solo-api.test.js — solo par HTTP : connexion requise, page, enquêtes, partie, actions,
 * vue de fin réservée à son joueur, génération par l'IA (adresse confirmée, IA désactivée).
 */
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, client, registerAndLogin, PASSWORD } = require('./helpers');

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });

test('solo : enquêtes, partie, actions, fin, IA', async () => {
  assert.equal((await client(srv.url).get('/api/solo')).status, 401);
  const { c } = await registerAndLogin(srv.url, 'agent_solo');
  const page = await c.get('/solo');
  assert.equal(page.status, 200);
  assert.match(page.data, /Six suspects/);

  const home = await c.get('/api/solo');
  assert.equal(home.data.rules.enabled, true);
  assert.equal(home.data.cases.length, 3);
  assert.equal(home.data.current, null);
  assert.equal((await c.post('/api/solo/action', { action: 'reveal', data: { suspect: 0, trait: 'cover' } })).status, 409);

  const started = await c.post('/api/solo/runs', { caseId: home.data.cases[0].id });
  assert.equal(started.status, 201);
  const run = started.data.run;
  assert.equal(run.suspects.length, 6);
  assert.ok(!JSON.stringify(run).includes('"culprit"'));
  const rev = await c.post('/api/solo/action', { action: 'reveal', data: { suspect: 2, trait: 'outfit' } });
  assert.equal(rev.status, 200);
  assert.equal(rev.data.run.actions, run.actions - 1);
  assert.equal((await c.post('/api/solo/action', { action: 'pirater', data: {} })).status, 400);

  const ab = await c.post('/api/solo/action', { action: 'abandon', data: {} });
  assert.equal(ab.data.run.status, 'abandoned');
  assert.ok(ab.data.run.end.trapWord);
  assert.equal((await c.get('/api/solo/runs/' + run.id)).status, 200);
  const other = await registerAndLogin(srv.url, 'curieux_solo');
  assert.equal((await other.c.get('/api/solo/runs/' + run.id)).status, 404, 'la partie d’un autre');
  const hist = await c.get('/api/account/history');
  assert.equal(hist.data.solo.length, 1);

  const gen = await c.post('/api/solo/generate', { theme: 'espace' });
  assert.equal(gen.status, 503);
  const u = client(srv.url);
  await u.post('/api/auth/register', { username: 'solo_nc', displayName: 'Nc', email: 'solo_nc@example.org', password: PASSWORD });
  await u.post('/api/auth/login', { identifier: 'solo_nc', password: PASSWORD });
  assert.equal((await u.post('/api/solo/generate', {})).status, 403);
  assert.equal((await u.post('/api/solo/runs', { caseId: home.data.cases[0].id })).status, 201, 'jouer ne demande pas de confirmation');

  // Mission du jour, classement du jour, série et difficulté Maître
  assert.equal(home.data.cases.filter(x => x.daily).length, 1);
  assert.equal(typeof home.data.streak, 'number');
  assert.ok(home.data.dailyTop && Array.isArray(home.data.dailyTop.top));
  const hard = await u.post('/api/solo/runs', { caseId: home.data.cases[0].id, difficulty: 'maitre' });
  assert.equal(hard.status, 201);
  assert.ok(hard.data.run.actions < run.actions);
});
