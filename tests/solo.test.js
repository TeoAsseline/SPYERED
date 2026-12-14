/**
 * tests/solo.test.js — mode solo : format des enquêtes, révélations et capital d'actions, mini-défis,
 * accusation (couverture), duel à la majorité, délais (réplique, chrono global), secret et score.
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { tempDir } = require('./helpers');

process.env.DB_PATH = path.join(tempDir(), 'solo.db');
process.env.TOTP_ENC_KEY = Buffer.alloc(32, 8).toString('base64');

const { db } = require('../db/connection');
const solo = require('../game/solo/engine');
const soloCase = require('../game/solo/case');
const { CASES } = require('../db/solo-seed');

let n = 0;
function user() {
  n++;
  return db.prepare(`INSERT INTO users (username, display_name, email, password_hash, email_verified, created_at)
    VALUES (?, ?, ?, 'x', 1, ?)`).run('s' + n, 'Solo' + n, 's' + n + '@example.org', Date.now()).lastInsertRowid;
}
const caseRow = title => db.prepare('SELECT * FROM solo_cases WHERE title = ?').get(title);
const kase = title => CASES.find(c => c.title === title);
const goodIndex = (c, step) => c.duel[step].replies.findIndex(r => r.good);
const runRow = uid => db.prepare('SELECT * FROM solo_runs WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(uid);

test('format : les enquêtes de l’Agence sont valides ; les incohérences sont refusées', () => {
  assert.equal(solo.listCases(0).filter(c => c.source === 'system').length, 3);
  for (const c of CASES) soloCase.validate(c);
  const c = JSON.parse(JSON.stringify(CASES[0]));
  c.suspects[0] = { ...c.suspects[c.culprit] };
  assert.throws(() => soloCase.validate(c), /partage les 5 critères/);
  const d = JSON.parse(JSON.stringify(CASES[0]));
  d.duel[0].replies.forEach(r => { r.good = false; });
  assert.throws(() => soloCase.validate(d), /bonne réponse/);
  assert.throws(() => soloCase.validate({ ...CASES[0], suspects: CASES[0].suspects.slice(0, 5) }), /6 suspects/);
  const ai = soloCase.fromAi({ ...CASES[1], duel: CASES[1].duel.map(x => ({ ...x, replies: x.replies.map(r => ({ ...r, good: r.good ? 'true' : false })) })) });
  assert.equal(ai.duel[0].replies.filter(r => r.good).length, 1);
});

test('enquête gagnée : révélations, mini-défi, erreur d’accusation, duel, score, secret', () => {
  const uid = user();
  const c = kase('Le vol du diamant bleu');
  const now = Date.now();
  solo.start(uid, caseRow(c.title).id, now);
  let v = solo.current(uid, now);
  const json = JSON.stringify(v);
  assert.equal(v.actions, 8);
  assert.equal(v.cover, 3);
  assert.ok(!('culprit' in v) && !json.includes(c.trap_word), 'ni coupable ni mot piège');
  assert.deepEqual(v.suspects.map(s => Object.keys(s.known).length), [0, 0, 0, 0, 0, 0], 'fiches cachées');
  assert.equal(v.wanted.cover, c.suspects[c.culprit].cover, 'dossier recherché connu');

  let r = solo.act(uid, 'reveal', { suspect: 0, trait: 'physical' }, now + 1000);
  assert.equal(r.view.actions, 7);
  assert.equal(r.view.suspects[0].known.physical, c.suspects[0].physical);
  assert.throws(() => solo.act(uid, 'reveal', { suspect: 0, trait: 'physical' }, now + 1000), /déjà révélé/);

  // Mini-défi décryptage gagné : +2 actions ; le code reste secret pendant le défi.
  solo.act(uid, 'challenge', { kind: 'decrypt' }, now + 2000);
  v = solo.current(uid, now + 2000);
  assert.equal(v.challenge.game.code, undefined);
  const code = JSON.parse(runRow(uid).state_json).challenge.game.code;
  r = solo.act(uid, 'move', { code }, now + 3000);
  assert.equal(r.view.actions, 9);
  assert.throws(() => solo.act(uid, 'challenge', { kind: 'tictactoe' }, now + 3500), /déjà en cours/);
  solo.act(uid, 'dismiss', {}, now + 3600);

  // Mauvaise accusation : couverture 2/3, puis bonne : duel.
  r = solo.act(uid, 'accuse', { suspect: 0 }, now + 4000);
  assert.equal(r.result.correct, false);
  assert.equal(r.view.cover, 2);
  assert.throws(() => solo.act(uid, 'accuse', { suspect: 0 }, now + 4100), /déjà accusé/);
  r = solo.act(uid, 'accuse', { suspect: c.culprit }, now + 5000);
  assert.equal(r.result.correct, true);
  assert.equal(r.view.phase, 'duel');
  const d = r.view.duel;
  assert.equal(d.total, 3);
  assert.ok(d.replies.every(x => !('good' in x)), 'jamais la bonne réponse');

  // Bonne, mauvaise, bonne : 2/3, gagné ; la mauvaise coûte 1 point de couverture.
  r = solo.act(uid, 'reply', { choice: goodIndex(c, 0) }, now + 6000);
  assert.equal(r.result.good, true);
  const bad = c.duel[1].replies.findIndex(x => !x.good);
  r = solo.act(uid, 'reply', { choice: bad }, now + 7000);
  assert.equal(r.view.cover, 1);
  r = solo.act(uid, 'reply', { choice: goodIndex(c, 2) }, now + 8000);
  assert.equal(r.view.status, 'won');
  assert.equal(r.view.result, 'caught');
  assert.equal(r.view.end.trapWord, c.trap_word, 'mot piège révélé à la fin');
  assert.equal(r.view.end.culprit, c.culprit);
  assert.ok(r.view.score > 500);
  assert.equal(solo.current(uid), null, 'plus de partie en cours');
  const listed = solo.listCases(uid).find(x => x.title === c.title);
  assert.equal(listed.played, true);
  assert.equal(listed.best, r.view.score);
});

test('pertes : démasqué (3 erreurs), suspect échappé', () => {
  const c = kase('Sabotage au festival');
  const id = caseRow(c.title).id;
  const now = Date.now();

  const a = user();
  solo.start(a, id, now);
  const innocents = [0, 1, 2, 3, 4, 5].filter(i => i !== c.culprit);
  solo.act(a, 'accuse', { suspect: innocents[0] }, now);
  solo.act(a, 'accuse', { suspect: innocents[1] }, now);
  const r = solo.act(a, 'accuse', { suspect: innocents[2] }, now);
  assert.equal(r.view.status, 'lost');
  assert.equal(r.view.result, 'exposed');

  const b = user();
  solo.start(b, id, now);
  solo.act(b, 'accuse', { suspect: c.culprit }, now);
  const badOf = step => c.duel[step].replies.findIndex(x => !x.good);
  solo.act(b, 'reply', { choice: goodIndex(c, 0) }, now + 1000);
  solo.act(b, 'reply', { choice: badOf(1) }, now + 2000);
  const out = solo.act(b, 'reply', { choice: badOf(2) }, now + 3000);
  assert.equal(out.view.status, 'lost');
  assert.equal(out.view.result, 'escaped', '1 bonne réplique sur 3 : le suspect s’échappe');
  assert.equal(out.view.cover, 1, 'chaque mauvaise réplique a coûté 1 point');
});

test('délais : réplique trop lente, puis compte à rebours global', () => {
  const c = kase('L’héritage du manoir Delorme');
  const id = caseRow(c.title).id;
  const now = Date.now();
  const u = user();
  solo.start(u, id, now);
  solo.act(u, 'accuse', { suspect: c.culprit }, now);
  // 31 s sans répondre : réplique perdue, couverture 2/3, échange suivant.
  let v = solo.current(u, now + 31_000);
  assert.equal(v.cover, 2);
  assert.equal(v.duel.step, 2);
  v = solo.current(u, now + 16 * 60_000);
  assert.equal(v.status, 'lost');
  assert.equal(v.result, 'timeout');

  // Une nouvelle partie abandonne la précédente en cours.
  const w = user();
  solo.start(w, id, now);
  solo.start(w, caseRow('Le vol du diamant bleu').id, now);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM solo_runs WHERE user_id = ? AND status = 'abandoned'").get(w).n, 1);
});
