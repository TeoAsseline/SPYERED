/**
 * tests/dossier-api.test.js — Dossier Croisé par HTTP : photo d'une quête flash (réencodée, visible par
 * son auteur et son validateur seulement, vote), refus d'un fichier qui n'est pas une image, routes de
 * l'IA pour les packs (adresse confirmée, IA désactivée).
 */
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const sharp = require('sharp');
const Database = require('better-sqlite3');
const { startServer, client, registerAndLogin, PASSWORD } = require('./helpers');

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });

async function rawPost(c, url, body, type) {
  const res = await fetch(srv.url + url, { method: 'POST', body, headers: { cookie: c.cookie, origin: srv.url, 'content-type': type } });
  const data = (res.headers.get('content-type') || '').includes('json') ? await res.json() : await res.text();
  return { status: res.status, data };
}

test('quête photo : envoi réencodé, accès limité, validation par un autre joueur', async () => {
  const agents = [];
  for (const name of ['photo_hote', 'photo_b', 'photo_c', 'photo_d']) agents.push(await registerAndLogin(srv.url, name));
  const [host] = agents;
  const code = (await host.c.post('/api/sessions', { game: 'dossier' })).data.code;
  for (const a of agents.slice(1)) assert.equal((await a.c.post('/api/sessions/' + code + '/join')).status, 200);
  assert.equal((await host.c.post('/api/sessions/' + code + '/start')).status, 200);

  // Pas de quête photo en cours : refus.
  const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#c00' } })
    .withMetadata({ exif: { IFD0: { Copyright: 'secret' } } }).png().toBuffer();
  assert.equal((await rawPost(agents[1].c, '/api/dossier/' + code + '/photo', png, 'image/png')).status, 409);

  // On assigne une quête photo (validation par vote) au joueur B, directement en base.
  const db = new Database(path.join(srv.dir, 'test.db'));
  const s = db.prepare('SELECT id FROM game_sessions WHERE code = ?').get(code);
  const pid = name => db.prepare('SELECT p.id FROM session_players p JOIN users u ON u.id = p.user_id WHERE p.session_id = ? AND u.username = ?').get(s.id, name).id;
  const quest = db.prepare("SELECT id FROM quests WHERE slug = 'photo-verre'").get();
  db.prepare("UPDATE quests SET validation = 'vote' WHERE id = ?").run(quest.id);
  const qid = db.prepare(`INSERT INTO quest_instances (session_id, player_id, quest_id, started_at, deadline, state_json)
    VALUES (?, ?, ?, ?, ?, '{"game":null}')`).run(s.id, pid('photo_b'), quest.id, Date.now(), Date.now() + 300_000).lastInsertRowid;

  const view = (await agents[1].c.get('/api/sessions/' + code)).data.session.view;
  assert.equal(view.quest.kind, 'photo');
  assert.equal((await rawPost(agents[1].c, '/api/dossier/' + code + '/photo', Buffer.from('pas une image'), 'image/png')).status, 400);
  assert.equal((await rawPost(agents[2].c, '/api/dossier/' + code + '/photo', png, 'image/png')).status, 409, 'pas sa quête');
  const up = await rawPost(agents[1].c, '/api/dossier/' + code + '/photo', png, 'image/png');
  assert.equal(up.status, 200, JSON.stringify(up.data));

  const st = JSON.parse(db.prepare('SELECT state_json FROM quest_instances WHERE id = ?').get(qid).state_json);
  const validatorId = st.review.validator;
  assert.notEqual(validatorId, pid('photo_b'));
  const byPid = Object.fromEntries(agents.map(a => [pid(a.user.username), a]));
  const validator = byPid[validatorId];
  const outsider = agents.find(a => a !== agents[1] && a !== validator);

  const photoUrl = srv.url + '/api/dossier/' + code + '/photo/' + qid;
  const get = c => fetch(photoUrl, { headers: { cookie: c.cookie } });
  const mine = await get(agents[1].c);
  assert.equal(mine.status, 200);
  assert.equal(mine.headers.get('content-type'), 'image/jpeg');
  const meta = await sharp(Buffer.from(await mine.arrayBuffer())).metadata();
  assert.equal(meta.format, 'jpeg');
  assert.equal(meta.exif, undefined, 'métadonnées retirées');
  assert.equal((await get(validator.c)).status, 200);
  assert.equal((await get(outsider.c)).status, 404, 'invisible pour les autres');

  const review = (await validator.c.get('/api/sessions/' + code)).data.session.view.reviews;
  assert.equal(review.length, 1);
  assert.equal(review[0].hasPhoto, true);
  assert.equal((await outsider.c.post('/api/sessions/' + code + '/action', { action: 'questVote', data: { id: qid, ok: true } })).status, 409);
  assert.equal((await validator.c.post('/api/sessions/' + code + '/action', { action: 'questVote', data: { id: qid, ok: true } })).status, 200);
  assert.equal(db.prepare('SELECT status FROM quest_instances WHERE id = ?').get(qid).status, 'success');

  // Rangée à côté de la base ; une partie annulée est nettoyée par la purge horaire (fin normale : tout de suite).
  assert.ok(fs.existsSync(path.join(srv.dir, 'quests', String(s.id), qid + '.jpg')));
  await host.c.post('/api/sessions/' + code + '/cancel');
  db.close();
});

test('packs par l’IA : adresse confirmée exigée, IA désactivée, salon requis pour compléter', async () => {
  const u = client(srv.url);
  await u.post('/api/auth/register', { username: 'pack_nc', displayName: 'Nc', email: 'pack_nc@example.org', password: PASSWORD });
  await u.post('/api/auth/login', { identifier: 'pack_nc', password: PASSWORD });
  assert.equal((await u.post('/api/dossier/packs/generate', { theme: 'pirates' })).status, 403);

  const { c } = await registerAndLogin(srv.url, 'pack_ok');
  const gen = await c.post('/api/dossier/packs/generate', { theme: 'pirates' });
  assert.equal(gen.status, 503);
  assert.match(gen.data.error, /désactivée/);
  const code = (await c.post('/api/sessions', { game: 'dossier' })).data.code;
  const ext = await c.post('/api/dossier/packs/extend', { code });
  assert.equal(ext.status, 409);
  assert.match(ext.data.error, /Choisis d’abord un pack/);
  const other = await registerAndLogin(srv.url, 'pack_autre');
  assert.equal((await other.c.post('/api/dossier/packs/extend', { code })).status, 403);
});
