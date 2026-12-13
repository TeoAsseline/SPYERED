/**
 * tests/alibi.test.js — Alibi : appariements (1er/2e une fois chacun, duo seul), duos et alibis,
 * secret des textes et des questions, console des investigateurs, phases, classement, bibliothèque.
 */
'use strict';

const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { tempDir } = require('./helpers');

process.env.DB_PATH = path.join(tempDir(), 'alibi.db');
process.env.TOTP_ENC_KEY = Buffer.alloc(32, 5).toString('base64');

const { db } = require('../db/connection');
const { engine } = require('../game/engine');
const alibi = require('../game/modules/alibi');
const library = require('../lib/alibis');

const notes = [];
before(() => { engine.on('notify', n => notes.push(n)); });

let n = 0;
function makeUser() {
  n++;
  const id = db.prepare(`INSERT INTO users (username, display_name, email, password_hash, email_verified, created_at)
    VALUES (?, ?, ?, 'x', 1, ?)`).run('a' + n, 'Agent' + n, 'a' + n + '@example.org', Date.now()).lastInsertRowid;
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}
function setRules(rules) {
  const base = JSON.parse(db.prepare("SELECT config_json FROM game_types WHERE code = 'alibi'").get().config_json);
  db.prepare("UPDATE game_types SET config_json = ? WHERE code = 'alibi'").run(JSON.stringify({ ...base, ...rules }));
}
function lobby(count) {
  const host = makeUser();
  const s = engine.create(host, { game: 'alibi' });
  const users = [host];
  for (let i = 1; i < count; i++) { const u = makeUser(); engine.join(u, s.code); users.push(u); }
  return { s, host, users };
}
const st = (s, u) => engine.stateFor(engine.session(s.code), u.id);
const pidOf = (s, u) => db.prepare('SELECT id FROM session_players WHERE session_id = ? AND user_id = ?').get(s.id, u.id).id;
const userOf = (g, pid) => g.users.find(u => pidOf(g.s, u) === pid);
const state = s => JSON.parse(engine.session(s.code).state_json);

test('appariements : chacun 1er une fois et 2e une fois, adversaires renouvelés, duo seul tournant', () => {
  for (let duos = 3; duos <= 8; duos++) {
    for (let run = 0; run < 30; run++) {
      const ids = Array.from({ length: duos }, (_, i) => i + 1);
      const p = alibi._buildPairings(ids);
      for (const phase of [1, 2, 3]) {
        const seen = p[phase].flatMap(m => [m.first, m.second]).filter(Boolean).sort((a, b) => a - b);
        assert.deepEqual(seen, ids, 'phase ' + phase + ' : chaque duo passe une fois');
      }
      const first1 = new Set(p[1].map(m => m.first));
      const second1 = new Set(p[1].filter(m => m.second).map(m => m.second));
      // Phase 2 : les 2es passent 1ers, les 1ers passent 2es (ou seuls).
      for (const m of p[2]) {
        if (m.second) {
          assert.ok(second1.has(m.first), duos + ' duos : un ancien 2e passe 1er');
          assert.ok(first1.has(m.second), duos + ' duos : un ancien 1er passe 2e');
        } else {
          assert.ok(first1.has(m.first), 'le duo seul en phase 2 était 1er en phase 1');
        }
      }
      // Pas deux fois le même adversaire en phases 1 et 2.
      const key = m => [m.first, m.second].sort().join('-');
      const met1 = new Set(p[1].filter(m => m.second).map(key));
      assert.ok(p[2].filter(m => m.second).every(m => !met1.has(key(m))), duos + ' duos : nouvel adversaire en phase 2');
      if (duos % 2) {
        const solo1 = p[1].find(m => !m.second).first;
        const solo2 = p[2].find(m => !m.second).first;
        assert.notEqual(solo1, solo2, 'jamais le même duo seul deux fois de suite');
      } else {
        assert.ok(p[1].every(m => m.second) && p[2].every(m => m.second), 'nombre pair de duos : personne seul');
      }
    }
  }
});

test('lancement : nombre pair, 6 minimum, alibis assez nombreux', () => {
  setRules({ phase3: true, phase3Pitch: true, readingSec: 120, questionsPerPhase: 10, phase1Prepared: 6, phase2Prepared: 4 });
  const odd = lobby(7);
  assert.throws(() => engine.start(odd.host, odd.s.code), /nombre pair/);
  const big = lobby(10);
  assert.throws(() => engine.start(big.host, big.s.code), /Il manque 2 alibi/);
});

test('partie : duos, alibis propres, lecture secrète, console des investigateurs, phases, classement', () => {
  setRules({ phase3: true, phase3Pitch: true, readingSec: 120, questionsPerPhase: 4, phase1Prepared: 3, phase2Prepared: 1 });
  const g = lobby(6);
  // L'hôte choisit un alibi : il sera utilisé en premier.
  const lib = st(g.s, g.host).view.library;
  assert.ok(lib.length >= 12 && lib.every(a => !('story' in a)), 'au salon : titre et thème seulement');
  assert.equal(st(g.s, g.users[1]).view.library, undefined, 'un joueur ne voit pas la bibliothèque');
  const chosen = lib.find(a => a.kind === 'full' && a.title === 'L’escape game');
  assert.throws(() => engine.action(g.users[1], g.s.code, 'pickAlibis', { ids: [chosen.id] }), /hôte/);
  engine.action(g.host, g.s.code, 'pickAlibis', { ids: [chosen.id] });

  engine.start(g.host, g.s.code);
  const S = state(g.s);
  assert.equal(S.duos.length, 3);
  const used = S.duos.flatMap(d => [S.alibis[d.id][1], S.alibis[d.id][2]]);
  assert.equal(new Set(used).size, 6, 'un alibi différent par duo et par phase');
  assert.ok(used.includes(chosen.id), 'l’alibi choisi est utilisé');
  assert.ok(S.duos.every(d => S.alibis[d.id][3]), 'un pitch pour la phase 3');
  // « Déjà joué » pour les membres.
  assert.ok(library.usableFor(g.host.id, [g.users[2].id]).find(a => a.id === chosen.id).played);

  // Investigateurs jamais issus des duos interrogés.
  for (const phase of [1, 2, 3]) {
    for (const m of S.matches[phase]) {
      const involved = S.duos.filter(d => d.id === m.first || d.id === m.second).flatMap(d => [d.p1, d.p2]);
      assert.ok(m.inv1 && m.inv2 && m.inv1 !== m.inv2);
      assert.ok(!involved.includes(m.inv1) && !involved.includes(m.inv2));
    }
  }

  // Lecture : seul le duo voit son texte, et seulement pendant la lecture.
  assert.throws(() => engine.action(g.users[1], g.s.code, 'advance'), /hôte/);
  engine.action(g.host, g.s.code, 'advance');
  const d1 = S.duos[0];
  const d1user = userOf(g, d1.p1);
  const story = library.get(S.alibis[d1.id][1]).story;
  assert.equal(st(g.s, d1user).view.reading.story, story);
  assert.equal(st(g.s, userOf(g, d1.p2)).view.reading.story, story);
  for (const d of S.duos.slice(1)) {
    const v = JSON.stringify(st(g.s, userOf(g, d.p1)));
    assert.ok(!v.includes(story.slice(0, 40)), 'un autre duo ne voit pas ce texte');
  }
  engine.tickNow(Date.now() + 121_000);
  assert.equal(st(g.s, d1user).view.reading, undefined, 'le texte disparaît après la lecture');
  assert.equal(st(g.s, d1user).view.step, 'slot');

  // Jouer toutes les confrontations : cohérent une fois sur deux.
  let verdicts = 0;
  for (let guard = 0; guard < 50 && engine.session(g.s.code).status === 'running'; guard++) {
    const cur = state(g.s);
    if (cur.step === 'briefing') { engine.action(g.host, g.s.code, 'advance'); if (state(g.s).step === 'reading') engine.action(g.host, g.s.code, 'advance'); continue; }
    const m = cur.matches[cur.phase][cur.slot];
    const inv1 = userOf(g, m.inv1), inv2 = userOf(g, m.inv2);
    if (m.status === 'ready') {
      // Les suspects ne voient pas les questions ; un suspect ne peut pas ouvrir l'interrogatoire.
      const suspectDuo = cur.duos.find(d => d.id === m.first);
      const suspect = userOf(g, suspectDuo.p1);
      if (suspect.id !== g.host.id) assert.throws(() => engine.action(suspect, g.s.code, 'begin'), /investigateurs/);
      engine.action(inv1, g.s.code, 'begin');
      continue;
    }
    const q = m.queue[m.cursor];
    const suspectView = st(g.s, userOf(g, cur.duos.find(d => d.id === q.duo).p1)).view;
    assert.equal(suspectView.console, undefined);
    assert.ok(!JSON.stringify(suspectView).includes(q.expected || '§§'), 'aucune réponse attendue chez le suspect');
    if (cur.phase === 3 && m.second && m.cursor === 1) assert.notEqual(m.queue[0].duo, m.queue[1].duo, 'phase 3 : alternance');

    engine.action(inv1, g.s.code, 'answer', { text: 'réponse salle 1' });
    const c2 = st(g.s, inv2).view.console;
    const now2 = c2.questions[c2.cursor];
    assert.equal(now2.other, null, 'la réponse de l’autre salle reste cachée avant la sienne');
    assert.equal(now2.otherAnswered, true);
    assert.throws(() => engine.action(inv2, g.s.code, 'verdict', { value: 'coherent' }), /deux salles/);
    engine.action(inv2, g.s.code, 'answer', { text: 'réponse salle 2' });
    assert.equal(st(g.s, inv1).view.console.questions[m.cursor].other, 'réponse salle 2');
    engine.action(inv2, g.s.code, 'chat', { text: 'Ça colle ?' });
    engine.action(inv1, g.s.code, 'verdict', { value: verdicts++ % 2 ? 'contradiction' : 'coherent' });
  }
  const end = st(g.s, g.host);
  assert.equal(end.status, 'finished');
  const final = state(g.s);
  const totals = final.duos.map(d => final.scores[d.id].reduce((a, b) => a + b, 0));
  assert.equal(totals.reduce((a, b) => a + b, 0), Math.ceil(verdicts / 2), 'un point par réponse cohérente');
  assert.ok(final.duos.every(d => final.scores[d.id].length === 3));
  // Les deux membres d'un duo ont le même rang et le même score.
  for (const d of final.duos) {
    const [a, b] = [end.players.find(p => p.id === d.p1), end.players.find(p => p.id === d.p2)];
    assert.equal(a.rank, b.rank);
    assert.equal(a.score, b.score);
  }
  assert.equal(end.view.recap.duos.length, 3);
});

test('questions : quotas préparées / imprévues, phase 3 sans pitch = questions libres', () => {
  const a = library.usableFor(0, []).find(x => x.kind === 'full');
  const q1 = alibi._questionsFor(a.id, 1, { questionsPerPhase: 10, phase1Prepared: 6 });
  assert.equal(q1.length, 10);
  assert.equal(q1.filter(q => q.kind === 'prepared').length, 6);
  const q2 = alibi._questionsFor(a.id, 2, { questionsPerPhase: 10, phase2Prepared: 4 });
  assert.equal(q2.filter(q => q.kind === 'prepared').length, 4);
  const free = alibi._questionsFor(null, 3, { questionsPerPhase: 5 });
  assert.equal(free.length, 5);
  assert.ok(free.every(q => q.free && q.text === ''));
});

test('bibliothèque : validation et réponse de l’IA', () => {
  assert.throws(() => library.validate({ title: 'X', theme: 'Art', story: 'a'.repeat(60), questions: [] }), /Titre/);
  assert.throws(() => library.validate({ title: 'Titre', theme: 'Art', story: 'court', questions: [] }), /Texte/);
  const qs = Array.from({ length: 4 }, (_, i) => ({ kind: 'prepared', question: 'Question ' + i + ' ?', answer: '' }));
  assert.throws(() => library.validate({ title: 'Titre', theme: 'Art', story: 'a'.repeat(60), questions: qs }), /réponse/);
  const ok = library.validate({ title: '  Mon   alibi ', theme: 'Art', story: 'a'.repeat(60), visibility: 'public',
    questions: qs.map(q => ({ ...q, answer: 'oui' })) });
  assert.equal(ok.title, 'Mon alibi');
  assert.equal(ok.visibility, 'public');

  const ai = library.fromAi('full', { title: 'La nuit du phare', theme: 'Mer', story: 'b'.repeat(80), questions: [
    { type: 'preparee', question: 'Où étiez-vous ?', answer: 'Au phare' },
    { type: 'preparee', question: 'Avec qui ?', answer: '' },
    { type: 'imprevue', question: 'Quel temps ?', answer: '' },
    { type: 'imprevue', question: 'Qui a conduit ?', answer: '' },
  ] });
  assert.deepEqual(ai.questions.map(q => q.kind), ['prepared', 'improvised', 'improvised', 'improvised'], 'préparée sans réponse → imprévue');
  const blind = library.fromAi('blind', { title: 'Pitch test', theme: 'Polar', pitch: 'Deux lignes de pitch ici.', questions: ['Où ?', 'Quand ?', 'Qui ?', 'Pourquoi ?'] });
  assert.equal(blind.kind, 'blind');
  assert.equal(blind.questions.length, 4);
});
