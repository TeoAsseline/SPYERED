/**
 * tests/alibis-api.test.js — atelier d'alibis par l'API : créer, relire (auteur seulement), modifier,
 * supprimer, validation, génération refusée sans adresse confirmée ou IA désactivée.
 */
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, client, registerAndLogin, PASSWORD } = require('./helpers');

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });

const alibi = (over = {}) => ({
  kind: 'full', title: 'La nuit du phare', theme: 'Mer', visibility: 'private',
  story: 'Samedi soir, vous avez gardé le phare de Kerbrat de 21 h à minuit, avec une thermos de café et un vieux poste de radio.',
  questions: [
    { kind: 'prepared', question: 'Quel phare gardiez-vous ?', answer: 'Kerbrat' },
    { kind: 'prepared', question: 'De quelle heure à quelle heure ?', answer: '21 h à minuit' },
    { kind: 'improvised', question: 'Quelle station écoutiez-vous ?', answer: '' },
    { kind: 'improvised', question: 'Qui a apporté le café ?', answer: '' },
  ],
  ...over,
});

test('créer, relire, modifier, supprimer ; un autre compte ne lit pas le texte', async () => {
  const { c } = await registerAndLogin(srv.url, 'auteur_alibi');
  const other = await registerAndLogin(srv.url, 'curieux_alibi');
  assert.equal((await client(srv.url).get('/api/alibis')).status, 401);

  const created = await c.post('/api/alibis', alibi());
  assert.equal(created.status, 201);
  const id = created.data.id;
  const list = await c.get('/api/alibis');
  assert.equal(list.data.alibis.length, 1);
  assert.equal(list.data.alibis[0].questions, 4);
  assert.equal(list.data.alibis[0].story, undefined, 'la liste ne contient pas le texte');

  const read = await c.get('/api/alibis/' + id);
  assert.equal(read.data.alibi.questions[0].answer, 'Kerbrat');
  assert.equal((await other.c.get('/api/alibis/' + id)).status, 404);
  assert.equal((await other.c.get('/api/alibis/1')).status, 404, 'un alibi de l’Agence ne se lit pas en entier');

  const put = await fetch(srv.url + '/api/alibis/' + id, { method: 'PUT', headers: { 'content-type': 'application/json', cookie: c.cookie, origin: srv.url },
    body: JSON.stringify(alibi({ title: 'La nuit du grand phare', visibility: 'public' })) });
  assert.equal(put.status, 200);
  assert.equal((await c.get('/api/alibis')).data.alibis[0].visibility, 'public');
  const hijack = await fetch(srv.url + '/api/alibis/' + id, { method: 'PUT', headers: { 'content-type': 'application/json', cookie: other.c.cookie, origin: srv.url },
    body: JSON.stringify(alibi()) });
  assert.equal(hijack.status, 404);

  const bad = await c.post('/api/alibis', alibi({ questions: [] }));
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /questions/);
  assert.equal((await c.post('/api/alibis', alibi({ title: '<script>' }))).status, 400);

  const del = await fetch(srv.url + '/api/alibis/' + id, { method: 'DELETE', headers: { cookie: c.cookie, origin: srv.url } });
  assert.equal(del.status, 200);
  assert.equal((await c.get('/api/alibis')).data.alibis.length, 0);
});

test('génération : adresse confirmée exigée, IA désactivée par défaut', async () => {
  const u = client(srv.url);
  await u.post('/api/auth/register', { username: 'nonconfirme_alibi', displayName: 'Nc', email: 'nonconfirme_alibi@example.org', password: PASSWORD });
  await u.post('/api/auth/login', { identifier: 'nonconfirme_alibi', password: PASSWORD });
  assert.equal((await u.post('/api/alibis/generate', { kind: 'full' })).status, 403);
  assert.equal((await u.post('/api/alibis', alibi())).status, 201, 'créer à la main ne demande pas de confirmation');

  const { c } = await registerAndLogin(srv.url, 'genere_alibi');
  const r = await c.post('/api/alibis/generate', { kind: 'full', theme: 'pirates' });
  assert.equal(r.status, 503);
  assert.match(r.data.error, /désactivée/);
});

test('la page de l’atelier existe pour un compte connecté', async () => {
  const { c } = await registerAndLogin(srv.url, 'page_alibi');
  const page = await c.get('/alibis');
  assert.equal(page.status, 200);
  assert.match(page.data, /Atelier d'alibis/);
  assert.equal((await fetch(srv.url + '/alibis', { redirect: 'manual' })).status, 302);
});

test('bibliothèque communautaire : liste publique sans spoil et votes', async () => {
  const { c: author } = await registerAndLogin(srv.url, 'pub_author');
  const { c: voter } = await registerAndLogin(srv.url, 'pub_voter');
  const created = await author.post('/api/alibis', alibi({ title: 'Alibi Public Top', visibility: 'public' }));
  assert.equal(created.status, 201);
  const id = created.data.id;

  const list = await voter.get('/api/alibis/public');
  assert.equal(list.status, 200);
  const item = list.data.alibis.find(a => a.id === id);
  assert.ok(item);
  assert.equal(item.story, undefined, 'jamais de spoil');
  assert.equal(item.votes, 0);

  const v1 = await voter.post('/api/alibis/' + id + '/vote', {});
  assert.equal(v1.status, 200);
  assert.equal(v1.data.voted, true);
  assert.equal(v1.data.votes, 1);

  const v2 = await voter.post('/api/alibis/' + id + '/vote', {});
  assert.equal(v2.data.voted, false);
  assert.equal(v2.data.votes, 0);
});
