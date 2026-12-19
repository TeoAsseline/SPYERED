/**
 * tests/foulard.test.js — Protocole Foulard Rouge : boucle, secret des cartes, éliminations et
 * transferts, contestations, trêves, confirmation automatique, départs, indices, fin à 2 survivants.
 */
'use strict';

const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { tempDir } = require('./helpers');

process.env.DB_PATH = path.join(tempDir(), 'foulard.db');
process.env.TOTP_ENC_KEY = Buffer.alloc(32, 4).toString('base64');

const { db } = require('../db/connection');
const { engine } = require('../game/engine');
const foulard = require('../game/modules/foulard');

const notes = [];
before(() => { engine.on('notify', n => notes.push(n)); });

let n = 0;
function makeUser(name) {
  n++;
  const id = db.prepare(`INSERT INTO users (username, display_name, email, password_hash, email_verified, created_at)
    VALUES (?, ?, ?, 'x', 1, ?)`).run('f' + n, name || 'Agent' + n, 'f' + n + '@example.org', Date.now()).lastInsertRowid;
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}

function setRules(rules) {
  const base = JSON.parse(db.prepare("SELECT config_json FROM game_types WHERE code = 'foulard'").get().config_json);
  db.prepare("UPDATE game_types SET config_json = ? WHERE code = 'foulard'").run(JSON.stringify({ ...base, ...rules }));
}

/** Partie lancée avec `count` agents ; renvoie { s, host, agents } (agents : comptes). */
function game(count, rules = {}) {
  setRules({ modes: 'both', victimConfirms: true, autoConfirmMin: 10, truces: true, directorHints: true, fakeHints: true, finalists: 2, ...rules });
  const host = makeUser('Directeur');
  const s = engine.create(host, { game: 'foulard', title: 'Test' });
  const agents = [];
  for (let i = 0; i < count; i++) { const u = makeUser(); engine.join(u, s.code); agents.push(u); }
  engine.start(host, s.code);
  return { s: engine.session(s.code), host, agents };
}
const view = (s, u) => engine.stateFor(engine.session(s.code), u.id);
const pid = (s, u) => db.prepare('SELECT id FROM session_players WHERE session_id = ? AND user_id = ?').get(s.id, u.id).id;
const userOfPlayer = (agents, s, playerId) => agents.find(u => pid(s, u) === playerId);

/** Vérifie que les agents en vie forment une seule boucle fermée. */
function assertSingleLoop(s, host) {
  const d = view(s, host).view;
  const living = d.agents.filter(a => a.status === 'alive');
  const map = new Map(living.map(a => [a.id, a.target]));
  const seen = new Set();
  let cur = living[0].id;
  for (let i = 0; i < living.length; i++) { seen.add(cur); cur = map.get(cur); }
  assert.equal(cur, living[0].id, 'la boucle se referme');
  assert.equal(seen.size, living.length, 'tous les agents y sont');
}

test('lancement : 3 agents minimum, le Directeur hors de la boucle, une seule boucle', () => {
  const host = makeUser();
  const s = engine.create(host, { game: 'foulard' });
  engine.join(makeUser(), s.code);
  engine.join(makeUser(), s.code);
  assert.throws(() => engine.start(host, s.code), { code: 'notenough' });

  const g = game(7);
  const d = view(g.s, g.host).view;
  assert.equal(d.role, 'director');
  assert.equal(d.agents.length, 7);
  assert.ok(!d.agents.some(a => a.id === pid(g.s, g.host)), 'le Directeur n’est pas une cible');
  assertSingleLoop(g.s, g.host);
  assert.ok(d.agents.every(a => a.mode === 'poison' ? a.word === null : typeof a.word === 'string'));
  assert.ok(notes.filter(x => x.sessionId === g.s.id && x.title === 'Ta mission est prête').length === 7);
});

test('secret : un agent ne voit que sa cible et son mot', () => {
  const g = game(6, { modes: 'password' });
  const d = view(g.s, g.host).view;
  for (const u of g.agents) {
    const st = view(g.s, u);
    const me = d.agents.find(a => a.id === pid(g.s, u));
    assert.equal(st.view.target, me.target);
    assert.equal(st.view.word, me.word);
    const json = JSON.stringify(st);
    for (const other of d.agents.filter(a => a.id !== me.id)) {
      assert.ok(!json.includes('"' + other.word + '"'), 'aucun autre mot piège visible');
    }
    assert.equal(st.view.agents, undefined);
    assert.equal(st.view.claims, undefined);
  }
});

test('élimination confirmée : transfert de cible, compteur, notifications', () => {
  const g = game(5);
  const killer = g.agents[0];
  const victimId = view(g.s, killer).view.target;
  const victim = userOfPlayer(g.agents, g.s, victimId);
  const victimTarget = view(g.s, victim).view.target;

  const r = engine.action(killer, g.s.code, 'kill');
  assert.equal(r.confirmed, false);
  assert.throws(() => engine.action(killer, g.s.code, 'kill'), /attend déjà/);
  const vv = view(g.s, victim).view;
  assert.ok(vv.claimOnMe && vv.claimOnMe.killer === pid(g.s, killer));
  assert.ok(notes.some(x => x.userId === victim.id && x.title === 'Élimination signalée'));
  // Le Directeur ne joue pas.
  assert.throws(() => engine.action(g.host, g.s.code, 'kill'), /Directeur ne joue pas/);
  // Un autre agent ne peut pas confirmer à la place de la victime.
  assert.throws(() => engine.action(killer, g.s.code, 'confirm', { claimId: vv.claimOnMe.id }), /n’existe plus/);

  engine.action(victim, g.s.code, 'confirm', { claimId: vv.claimOnMe.id });
  const kv = view(g.s, killer).view;
  assert.equal(kv.target, victimTarget, 'l’assassin hérite de la cible de sa victime');
  assert.equal(kv.kills, 1);
  assert.equal(kv.aliveCount, 4);
  const dead = view(g.s, victim).view;
  assert.equal(dead.alive, false);
  assert.equal(dead.eliminatedBy, pid(g.s, killer));
  assert.throws(() => engine.action(victim, g.s.code, 'kill'), /éliminé/);
  assertSingleLoop(g.s, g.host);
});

test('contestation : le Directeur rejette puis valide', () => {
  const g = game(4);
  const killer = g.agents[1];
  const victim = userOfPlayer(g.agents, g.s, view(g.s, killer).view.target);
  engine.action(killer, g.s.code, 'kill');
  const claim = view(g.s, victim).view.claimOnMe;
  engine.action(victim, g.s.code, 'contest', { claimId: claim.id });
  assert.equal(view(g.s, killer).view.myClaim.status, 'contested');
  assert.equal(view(g.s, g.host).view.claims[0].status, 'contested');
  assert.throws(() => engine.action(killer, g.s.code, 'arbitrate', { claimId: claim.id, valid: true }), /Réservé au Directeur/);

  engine.action(g.host, g.s.code, 'arbitrate', { claimId: claim.id, valid: false });
  assert.equal(view(g.s, victim).view.alive, true);
  assert.equal(view(g.s, killer).view.myClaim, null);

  engine.action(killer, g.s.code, 'kill');
  const c2 = view(g.s, g.host).view.claims[0];
  engine.action(g.host, g.s.code, 'arbitrate', { claimId: c2.id, valid: true });
  assert.equal(view(g.s, victim).view.alive, false);
});

test('signalement retiré ; sans confirmation de la victime, élimination immédiate', () => {
  const g = game(4);
  engine.action(g.agents[0], g.s.code, 'kill');
  engine.action(g.agents[0], g.s.code, 'withdraw');
  assert.equal(view(g.s, g.host).view.claims.length, 0);
  assert.throws(() => engine.action(g.agents[0], g.s.code, 'withdraw'), /Aucun signalement/);

  const h = game(4, { victimConfirms: false });
  const victimId = view(h.s, h.agents[0]).view.target;
  assert.equal(engine.action(h.agents[0], h.s.code, 'kill').confirmed, true);
  assert.equal(view(h.s, h.host).view.agents.find(a => a.id === victimId).status, 'eliminated');
});

test('trêves : validées, réglables au salon, bloquent les éliminations', () => {
  assert.throws(() => foulard._validateTruces([{ from: '25:00', to: '01:00' }]), /invalide/);
  assert.throws(() => foulard._validateTruces([{ from: '10:00', to: '10:00' }]), /une minute/);
  assert.throws(() => foulard._validateTruces(new Array(7).fill({ from: '10:00', to: '11:00' })), /Au plus/);
  // Trêve qui passe minuit.
  const cfg = { truces: true };
  const st = { truces: [{ from: '23:50', to: '00:15' }] };
  const paris = (hh, mm) => Date.parse(`2026-12-13T${hh}:${mm}:00+01:00`);
  assert.ok(foulard._activeTruce(st, cfg, paris('23', '55')));
  assert.ok(foulard._activeTruce(st, cfg, paris('00', '10')));
  assert.equal(foulard._activeTruce(st, cfg, paris('00', '15')), null);
  assert.equal(foulard._activeTruce(st, cfg, paris('22', '00')), null);
  assert.equal(foulard._activeTruce(st, { truces: false }, paris('23', '55')), null);

  // Au salon : seul le Directeur règle les trêves ; les agents les voient.
  setRules({ truces: true });
  const host = makeUser();
  const s = engine.create(host, { game: 'foulard' });
  const a = makeUser();
  engine.join(a, s.code);
  assert.throws(() => engine.action(a, s.code, 'truces', { truces: [] }), /Réservé au Directeur/);
  assert.throws(() => engine.action(host, s.code, 'kill'), /pas encore commencé/);
  engine.action(host, s.code, 'truces', { truces: [{ from: '23:50', to: '00:15' }] });
  assert.deepEqual(view(s, a).view.truces, [{ from: '23:50', to: '00:15' }]);

  // En partie : une trêve qui couvre toute la journée bloque les éliminations.
  const g = game(4);
  engine.action(g.host, g.s.code, 'truces', { truces: [{ from: '00:00', to: '23:59' }, { from: '23:59', to: '00:00' }] });
  assert.ok(view(g.s, g.agents[0]).view.inTruce);
  assert.throws(() => engine.action(g.agents[0], g.s.code, 'kill'), /Trêve en cours/);
});

test('confirmation automatique après le délai', () => {
  const g = game(4, { autoConfirmMin: 5 });
  const killer = g.agents[2];
  const victimId = view(g.s, killer).view.target;
  engine.action(killer, g.s.code, 'kill');
  engine.tickNow(Date.now() + 4 * 60_000);
  assert.equal(view(g.s, g.host).view.agents.find(a => a.id === victimId).status, 'alive');
  engine.tickNow(Date.now() + 6 * 60_000);
  assert.equal(view(g.s, g.host).view.agents.find(a => a.id === victimId).status, 'eliminated');
  assert.equal(view(g.s, killer).view.kills, 1);
});

test('départ et exclusion : le chasseur hérite de la cible', () => {
  const g = game(5);
  const d = view(g.s, g.host).view;
  const leaver = g.agents[3];
  const leaverId = pid(g.s, leaver);
  const hunter = d.agents.find(a => a.target === leaverId);
  const leaverTarget = d.agents.find(a => a.id === leaverId).target;
  engine.leave(leaver, g.s.code);
  const d2 = view(g.s, g.host).view;
  assert.equal(d2.agents.find(a => a.id === hunter.id).target, leaverTarget);
  assert.equal(d2.agents.find(a => a.id === hunter.id).kills, 0, 'un départ ne compte pas comme élimination');
  assertSingleLoop(g.s, g.host);

  const victim = d2.agents.find(a => a.status === 'alive');
  assert.throws(() => engine.action(g.agents[0], g.s.code, 'exclude', { playerId: victim.id }), /Réservé/);
  engine.action(g.host, g.s.code, 'exclude', { playerId: victim.id });
  assert.equal(view(g.s, g.host).view.aliveCount, 3);
  assertSingleLoop(g.s, g.host);
});

test('indices : vrais ou faux, le drapeau ne sort jamais vers l’agent', () => {
  const g = game(4, { fakeHints: false });
  const target = pid(g.s, g.agents[0]);
  assert.throws(() => engine.action(g.host, g.s.code, 'hint', { to: target, text: 'x', fake: true }), /faux indices sont désactivés/);
  assert.throws(() => engine.action(g.agents[1], g.s.code, 'hint', { to: target, text: 'x' }), /Réservé/);

  const h = game(4);
  const to = pid(h.s, h.agents[0]);
  const before = notes.length;
  assert.throws(() => engine.action(h.host, h.s.code, 'hint', { to, text: '   ' }), /Écris/);
  assert.equal(notes.length, before, 'une action refusée ne notifie personne');
  engine.action(h.host, h.s.code, 'hint', { to, text: 'Ta cible porte du rouge.', fake: true });
  const sent = notes.slice(before);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].fake, true);
  assert.equal(sent[0].kind, 'hint');
  assert.equal(engine.action(h.host, h.s.code, 'hint', { to: 'all', text: 'Quelqu’un ment.' }).sent, 4);
  assert.equal(view(h.s, h.host).view.hints[1].fake, true, 'le Directeur sait ce qu’il a envoyé');
});

test('fin à 2 survivants : vainqueur unique par éliminations, rangs, scores, récapitulatif', () => {
  const g = game(4, { victimConfirms: false });
  const killer = g.agents[0];
  engine.action(killer, g.s.code, 'kill');
  assert.equal(engine.session(g.s.code).status, 'running');
  engine.action(killer, g.s.code, 'kill');
  const end = view(g.s, killer);
  assert.equal(end.status, 'finished');
  const winners = end.players.filter(p => p.rank === 1);
  assert.equal(winners.length, 1);
  assert.equal(winners[0].id, pid(g.s, killer));
  assert.equal(end.view.recap.winners.length, 1);
  assert.equal(end.players.find(p => p.id === pid(g.s, killer)).score, 2);
  assert.ok(end.players.filter(p => p.role === 'player').every(p => p.rank >= 1));
  assert.equal(end.view.recap.eliminations.length, 2);
  assert.ok(end.view.recap.eliminations.every(e => e.killer === pid(g.s, killer)));
  assert.ok(Array.isArray(end.trophies) && end.trophies.length >= 2);
  assert.throws(() => engine.action(killer, g.s.code, 'kill'), /pas en cours/);
});

test('contrat éclair et vote des éliminés pour un indice', () => {
  const g = game(6, { victimConfirms: false, finalists: 1 });
  const killer = g.agents[0];
  const victimId = view(g.s, killer).view.target;
  const victim = userOfPlayer(g.agents, g.s, victimId);

  // Un agent vivant ne peut pas voter pour un indice
  assert.throws(() => engine.action(killer, g.s.code, 'voteHint', { targetId: pid(g.s, g.agents[1]) }), /éliminés/);

  // Élimination rapide -> contrat éclair + myKills comptabilisés
  engine.action(killer, g.s.code, 'kill');
  assert.equal(view(g.s, killer).view.blitz, 1);
  assert.equal(view(g.s, killer).view.myKills.length, 1);
  assert.equal(view(g.s, killer).view.myKills[0].blitz, true);

  // 2e élimination par killer -> il devient « Recherché » (2 éliminations), puis son chasseur encaisse la prime
  engine.action(killer, g.s.code, 'kill');
  assert.equal(view(g.s, killer).view.kills, 2);
  const killerHunter = g.agents.find(u => view(g.s, u).view.alive && view(g.s, u).view.target === pid(g.s, killer));
  engine.action(killerHunter, g.s.code, 'kill');
  assert.equal(view(g.s, killerHunter).view.myKills[0].bounty, true);

  // La victime éliminée vote pour un indice sur killerHunter (qui est encore en jeu)
  const targetPid = pid(g.s, killerHunter);
  const res = engine.action(victim, g.s.code, 'voteHint', { targetId: targetPid });
  assert.equal(res.targetId, targetPid);
  assert.equal(view(g.s, victim).view.myHintVote, targetPid);
  assert.equal(view(g.s, g.host).view.hintVotes[0].id, targetPid);
  assert.equal(view(g.s, g.host).view.hintVotes[0].count, 1);

  // Après l'envoi d'un indice, les votes sont réinitialisés
  engine.action(g.host, g.s.code, 'hint', { to: targetPid, text: 'Surveille tes arrières.' });
  assert.equal(view(g.s, g.host).view.hintVotes.length, 0);

  // Événements du Directeur : contrat éclair global et remaniement
  const ev = engine.action(g.host, g.s.code, 'directorEvent', { kind: 'double_blitz' });
  assert.equal(ev.ok, true);
  assert.ok(view(g.s, killerHunter).view.lastEvent);
  const shuf = engine.action(g.host, g.s.code, 'directorEvent', { kind: 'shuffle_loop' });
  assert.equal(shuf.ok, true);
  assertSingleLoop(g.s, g.host);
});
