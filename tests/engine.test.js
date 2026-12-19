/**
 * tests/engine.test.js — moteur de parties, en direct (sans HTTP), avec un faux module de jeu :
 * cycle de vie, règles copiées, ce que chacun voit, actions, fin, horloge, notifications.
 */
'use strict';

const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { tempDir } = require('./helpers');

process.env.DB_PATH = path.join(tempDir(), 'engine.db');
process.env.TOTP_ENC_KEY = Buffer.alloc(32, 3).toString('base64');

const { db } = require('../db/connection');
const modules = require('../game/modules');
const { engine, EngineError, normalizeCode, CODE_ALPHABET } = require('../game/engine');

// Faux module branché sur « dossier » : chaque joueur a un secret que lui seul voit.
const fake = {
  validateStart: ctx => (ctx.players.some(p => p.display_name === 'Bloqueur') ? 'Un joueur bloque le départ.' : null),
  start(ctx) {
    for (const p of ctx.players) db.prepare('UPDATE session_players SET state_json = ? WHERE id = ?').run(JSON.stringify({ secret: 'S-' + p.id }), p.id);
  },
  viewFor(ctx, me) { return { mySecret: JSON.parse(me.state_json).secret }; },
  actions: {
    gagner(ctx, me) {
      db.prepare('UPDATE session_players SET final_rank = 1, score = 10 WHERE id = ?').run(me.id);
      ctx.engine.finish(ctx.session.id, { winner: me.id });
      return { ok: true, won: true };
    },
    refuser() { throw new EngineError('Non.', 409); },
  },
  ticks: 0,
  tick() { fake.ticks++; },
};

let n = 0;
function makeUser(verified = true) {
  n++;
  const id = db.prepare(`INSERT INTO users (username, display_name, email, password_hash, email_verified, created_at)
    VALUES (?, ?, ?, 'x', ?, ?)`).run('agent' + n, 'Agent ' + n, 'agent' + n + '@example.org', verified ? 1 : 0, Date.now()).lastInsertRowid;
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}

const notes = [];
before(() => { engine.on('notify', x => notes.push(x)); });

test('codes : alphabet sans caractères ambigus, saisie tolérante', () => {
  for (const c of '01ILO') assert.ok(!CODE_ALPHABET.includes(c));
  assert.equal(normalizeCode(' ab2 c-d3 '), 'AB2CD3');
  assert.equal(normalizeCode('abc'), null);
  assert.equal(normalizeCode('<script>'), null);
});

test('création : adresse confirmée, jeu ouvert, règles copiées, hôte placé', () => {
  assert.throws(() => engine.create(makeUser(false), { game: 'dossier' }), { code: 'unverified' });
  assert.throws(() => engine.create(makeUser(), { game: 'solo' }), /Jeu inconnu/);
  const host = makeUser();
  db.prepare("UPDATE game_types SET enabled = 0 WHERE code = 'alibi'").run();
  assert.throws(() => engine.create(host, { game: 'alibi' }), { code: 'disabled' });
  db.prepare("UPDATE game_types SET enabled = 1 WHERE code = 'alibi'").run();

  const s = engine.create(host, { game: 'foulard', title: '  Soirée   test  ' });
  assert.match(s.code, /^[A-Z2-9]{6}$/);
  assert.equal(s.title, 'Soirée test');
  const cfg = JSON.parse(s.config_json);
  assert.equal(cfg.minPlayers, 3);
  assert.ok('modes' in cfg, 'règles du jeu copiées');
  // Le Directeur de Foulard Rouge ne joue pas.
  const st = engine.stateFor(s, host.id);
  assert.equal(st.me.role, 'director');
  assert.equal(st.playerCount, 0);

  // Modifier l'admin ensuite ne change pas cette partie.
  db.prepare("UPDATE game_types SET config_json = json_set(config_json, '$.modes', 'poison') WHERE code = 'foulard'").run();
  assert.equal(JSON.parse(engine.session(s.code).config_json).modes, cfg.modes);

  // Au plus 3 parties ouvertes par hôte.
  engine.create(host, { game: 'alibi' });
  engine.create(host, { game: 'dossier' });
  assert.throws(() => engine.create(host, { game: 'dossier' }), /déjà 3 parties/);
});

test('salon : rejoindre, complet, retirer, quitter ; un curieux ne voit pas la liste', () => {
  const host = makeUser();
  const s = engine.create(host, { game: 'dossier' });
  const outsider = makeUser();
  const view = engine.stateFor(s, outsider.id);
  assert.equal(view.member, false);
  assert.equal(view.players, undefined, 'pas de liste de joueurs pour un non-membre');

  const unverified = makeUser(false);
  engine.join(unverified, s.code);                       // adresse non confirmée : peut rejoindre
  engine.join(unverified, s.code.toLowerCase());          // deux fois : sans effet
  assert.equal(engine.stateFor(s, host.id).playerCount, 2);

  const guests = [];
  for (let i = 0; i < 8; i++) { const u = makeUser(); engine.join(u, s.code); guests.push(u); }
  assert.throws(() => engine.join(makeUser(), s.code), { code: 'full' });     // Dossier : 10 au plus

  const kickedId = engine.stateFor(s, host.id).players.find(p => p.isMe === false && !p.isHost).id;
  assert.throws(() => engine.kick(guests[0], s.code, kickedId), { code: 'nothost' });
  engine.kick(host, s.code, kickedId);
  assert.throws(() => engine.join(unverified, s.code), { code: 'kicked' });
  assert.ok(notes.some(x => x.userId === unverified.id && /Retiré/.test(x.title)));

  engine.leave(guests[1], s.code);
  assert.equal(engine.stateFor(s, host.id).playerCount, 8);
  assert.throws(() => engine.leave(host, s.code), /annule la partie/);
});

test('lancement, vues privées, actions, fin', () => {
  const host = makeUser();
  const s = engine.create(host, { game: 'dossier' });
  const [a, b] = [makeUser(), makeUser()];
  engine.join(a, s.code);
  engine.join(b, s.code);

  const real = modules.dossier;            // un jeu sans module ne se lance pas
  delete modules.dossier;
  assert.throws(() => engine.start(host, s.code), { code: 'nomodule' });
  modules.dossier = fake;
  try {
    assert.throws(() => engine.start(host, s.code), { code: 'notenough' });     // 3 joueurs, il en faut 4
    const c = makeUser();
    c.display_name = 'Bloqueur';
    engine.join(c, s.code);
    assert.throws(() => engine.start(a, s.code), { code: 'nothost' });
    assert.throws(() => engine.start(host, s.code), /bloque le départ/);
    db.prepare("UPDATE session_players SET display_name = 'Agent C' WHERE user_id = ?").run(c.id);

    assert.throws(() => engine.action(a, s.code, 'gagner'), /pas encore commencé/);
    engine.start(host, s.code);
    assert.throws(() => engine.start(host, s.code), /déjà été lancée/);
    assert.throws(() => engine.join(makeUser(), s.code), { code: 'closed' });
    const fresh = engine.session(s.code);
    assert.equal(fresh.status, 'running');
    assert.ok(fresh.planned_end_at > Date.now(), 'durée du Dossier appliquée');

    // Chacun ne voit que son propre secret.
    const va = engine.stateFor(fresh, a.id).view;
    const vb = engine.stateFor(fresh, b.id).view;
    assert.notEqual(va.mySecret, vb.mySecret);
    assert.ok(!JSON.stringify(engine.stateFor(fresh, a.id)).includes(vb.mySecret), 'aucune fuite du secret de B chez A');

    assert.throws(() => engine.action(a, s.code, 'inexistante'), /Action inconnue/);
    assert.throws(() => engine.action(a, s.code, 'constructor'), /Action inconnue/);
    assert.throws(() => engine.action(makeUser(), s.code, 'gagner'), { code: 'notmember' });
    assert.throws(() => engine.action(a, s.code, 'refuser'), /Non\./);

    // Horloge : appelée pour les parties en cours.
    const before = fake.ticks;
    engine.startTicker();
    clearInterval(engine.ticker);
    engine.ticker = null;
    assert.equal(fake.ticks, before);           // l'intervalle seul n'appelle rien tout de suite

    const res = engine.action(b, s.code, 'gagner');
    assert.equal(res.won, true);
    const end = engine.stateFor(engine.session(s.code), a.id);
    assert.equal(end.status, 'finished');
    assert.equal(end.players.find(p => p.rank === 1).score, 10);
    assert.ok(notes.some(x => x.userId === a.id && /terminée/.test(x.title)));
    assert.throws(() => engine.cancel(s.code, { user: host }), /déjà terminée/);

    const types = db.prepare('SELECT type FROM session_events WHERE session_id = ? ORDER BY id').all(fresh.id).map(r => r.type);
    assert.deepEqual(types.filter(t => ['create', 'start', 'finish'].includes(t)), ['create', 'start', 'finish']);
  } finally {
    modules.dossier = real;
  }
});

test('annulation par l’hôte et par un admin ; compte suspendu', () => {
  const host = makeUser();
  const s1 = engine.create(host, { game: 'alibi' });
  const p = makeUser();
  engine.join(p, s1.code);
  engine.cancel(s1.code, { user: host });
  assert.equal(engine.session(s1.code).status, 'cancelled');
  assert.ok(notes.some(x => x.userId === p.id && /annulée/.test(x.title)));
  assert.ok(!notes.some(x => x.userId === host.id && x.sessionId === s1.id && /annulée/.test(x.title)), 'l’hôte ne se prévient pas lui-même');

  const s2 = engine.create(host, { game: 'alibi' });
  engine.cancel(s2.code, { by: 'admin' });
  const s3 = engine.create(host, { game: 'alibi' });
  engine.cancelHostedBy(host.id);
  assert.equal(engine.session(s3.code).status, 'cancelled');
  assert.equal(engine.mine(host.id).length, 0);
});
