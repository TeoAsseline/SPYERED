/**
 * tests/dossier.test.js — Opération Dossier Croisé : packs, salon, boucle et fiches secrètes,
 * désignation (erreur, contre-espionnage, mot piège), élimination confirmée ou contestée, indices,
 * quêtes (mini-jeux, récompense, pénalité), pouvoirs (Brouilleur, Scanner), fins (survivants, chrono).
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { tempDir } = require('./helpers');

process.env.DB_PATH = path.join(tempDir(), 'dossier.db');
process.env.TOTP_ENC_KEY = Buffer.alloc(32, 6).toString('base64');

const { db } = require('../db/connection');
const { engine } = require('../game/engine');
const dossier = require('../game/modules/dossier');
const packs = require('../lib/packs');
const minigames = require('../game/minigames');

const notes = [];
engine.on('notify', x => notes.push(x));

let n = 0;
function makeUser() {
  n++;
  const id = db.prepare(`INSERT INTO users (username, display_name, email, password_hash, email_verified, created_at)
    VALUES (?, ?, ?, 'x', 1, ?)`).run('d' + n, 'Agent' + n, 'd' + n + '@example.org', Date.now()).lastInsertRowid;
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}
function setRules(rules) {
  const base = JSON.parse(db.prepare("SELECT config_json FROM game_types WHERE code = 'dossier'").get().config_json);
  db.prepare("UPDATE game_types SET config_json = ? WHERE code = 'dossier'").run(JSON.stringify({ ...base, ...rules }));
}
function game(count) {
  const host = makeUser();
  const s = engine.create(host, { game: 'dossier' });
  const users = [host];
  for (let i = 1; i < count; i++) { const u = makeUser(); engine.join(u, s.code); users.push(u); }
  return { s, host, users };
}
const st = (g, u) => engine.stateFor(engine.session(g.s.code), u.id);
const pl = g => db.prepare("SELECT * FROM session_players WHERE session_id = ? AND role = 'player'").all(g.s.id)
  .map(p => ({ ...p, state: JSON.parse(p.state_json) }));
const userOfPid = (g, pid) => g.users.find(u => db.prepare('SELECT user_id FROM session_players WHERE id = ?').get(pid).user_id === u.id);
const pidOf = (g, u) => db.prepare('SELECT id FROM session_players WHERE session_id = ? AND user_id = ?').get(g.s.id, u.id).id;
const sstate = g => JSON.parse(engine.session(g.s.code).state_json);
const act = (g, u, name, data) => engine.action(u, g.s.code, name, data);
/** Le chasseur d'un joueur (par l'état serveur). */
const hunterOf = (g, pid) => pl(g).find(p => p.status === 'alive' && p.state.target === pid);

test('packs de l’Agence : 3 packs de 8 fiches complètes, aucune fiche identique', () => {
  const list = packs.usableFor(0, []);
  assert.equal(list.filter(p => p.source === 'system').length, 3);
  for (const p of list) {
    assert.equal(p.count, 8);
    const sig = packs.characters(p.id).map(c => packs.TRAITS.map(t => c[t]).join('|'));
    assert.equal(new Set(sig).size, 8);
  }
});

test('salon : l’hôte choisit pack et durée ; les autres ne voient pas la bibliothèque', () => {
  setRules({ powers: false, quests: false });
  const g = game(4);
  const lib = st(g, g.host).view.library;
  assert.ok(lib.length >= 3 && lib.every(p => !('characters' in p)));
  assert.equal(st(g, g.users[1]).view.library, undefined);
  assert.throws(() => act(g, g.users[1], 'setup', { durationMin: 60 }), /hôte/);
  assert.throws(() => act(g, g.host, 'setup', { durationMin: 10 }), /30 et 480/);
  assert.throws(() => act(g, g.host, 'setup', { packId: 99999 }), /introuvable/);
  act(g, g.host, 'setup', { packId: lib[1].id, durationMin: 45 });
  const v = st(g, g.host).view;
  assert.equal(v.pack.id, lib[1].id);
  assert.equal(JSON.parse(engine.session(g.s.code).config_json).durationMin, 45);
  engine.start(g.host, g.s.code);
  const s = engine.session(g.s.code);
  assert.ok(Math.abs(s.planned_end_at - s.started_at - 45 * 60_000) < 1000, 'fin prévue selon la durée choisie');
  assert.equal(s.pack_id, lib[1].id);
  // « Déjà joué » pour les membres de cette partie.
  assert.ok(packs.usableFor(g.host.id, [g.users[2].id]).find(p => p.id === lib[1].id).played);
});

test('lancement : boucle fermée, une fiche par joueur, 2 critères connus, rien sur les autres', () => {
  setRules({ powers: false, quests: false, knownAtStart: 2 });
  const g = game(5);
  engine.start(g.host, g.s.code);
  const S = sstate(g);
  const ps = pl(g);
  // Boucle : en suivant les cibles on visite tout le monde une fois.
  let cur = ps[0].id;
  const seen = new Set();
  for (let i = 0; i < ps.length; i++) { seen.add(cur); cur = ps.find(p => p.id === cur).state.target; }
  assert.equal(seen.size, 5);
  assert.equal(cur, ps[0].id);
  assert.equal(new Set(Object.values(S.chars).map(c => c.code_name)).size, 5);

  for (const p of ps) {
    const u = userOfPid(g, p.id);
    const v = st(g, u).view;
    assert.equal(v.char.code_name, S.chars[p.id].code_name, 'sa propre fiche');
    const known = Object.entries(v.dossier).filter(([, vals]) => vals.length);
    assert.equal(known.length, 2, 'deux critères de la cible');
    for (const [t, vals] of known) assert.equal(vals[0], S.chars[p.state.target][t]);
    const json = JSON.stringify(v);
    assert.ok(!json.includes(S.chars[p.state.target].code_name), 'jamais le nom de code de sa cible');
    assert.ok(!('target' in v), 'jamais l’identifiant de sa cible');
    for (const o of ps.filter(o => o.id !== p.id && o.id !== p.state.target)) {
      assert.ok(!json.includes(S.chars[o.id].code_name), 'jamais la fiche d’un autre');
    }
  }
});

test('désignation : erreur (attente, indice au chasseur, contre-espionnage) puis mot piège', () => {
  setRules({ powers: false, quests: false, wrongGuessCooldownMin: 5 });
  const g = game(4);
  engine.start(g.host, g.s.code);
  const ps = pl(g);
  const me = ps[0];
  const meU = userOfPid(g, me.id);
  const myHunterId = ps.find(p => p.state.target === me.id).id;
  const wrong = ps.find(p => p.id !== me.id && p.id !== me.state.target && p.id !== myHunterId);
  // On donne le contre-espionnage à la personne désignée à tort.
  const ce = db.prepare("SELECT * FROM powers WHERE game_code = 'dossier' AND effect = 'counter_intel'").get();
  wrong.state.powers = [{ id: ce.id, name: ce.name, kind: 'passive', effect: 'counter_intel', params: { hints: 1 }, unlocked: true, readyAt: 0, cooldown: 0 }];
  db.prepare('UPDATE session_players SET state_json = ? WHERE id = ?').run(JSON.stringify(wrong.state), wrong.id);
  const myHunter = hunterOf(g, me.id);
  const before = st(g, userOfPid(g, myHunter.id)).view.intel.length;

  const r = act(g, meU, 'designate', { playerId: wrong.id });
  assert.equal(r.correct, false);
  assert.ok(st(g, meU).view.wrongUntil > Date.now());
  assert.throws(() => act(g, meU, 'designate', { playerId: me.state.target }), /Attends encore/);
  assert.equal(st(g, userOfPid(g, myHunter.id)).view.intel.length, before + 1, 'son chasseur reçoit un indice sur lui');
  const ci = st(g, userOfPid(g, wrong.id)).view.intel.filter(e => e.about === 'attacker');
  assert.equal(ci.length, 1, 'contre-espionnage');
  assert.equal(ci[0].value, sstate(g).chars[me.id][ci[0].trait]);

  // Fin de l'attente, bonne désignation : un mot piège.
  const cur = pl(g).find(p => p.id === me.id);
  cur.state.wrongUntil = 0;
  db.prepare('UPDATE session_players SET state_json = ? WHERE id = ?').run(JSON.stringify(cur.state), me.id);
  const ok = act(g, meU, 'designate', { playerId: me.state.target });
  assert.equal(ok.correct, true);
  assert.ok(ok.word);
  assert.equal(st(g, meU).view.word, ok.word);
  assert.equal(st(g, userOfPid(g, me.state.target)).view.word, null, 'la cible ne sait rien');
});

test('élimination : contestée (tombe), puis confirmée ; le chasseur hérite d’un nouveau dossier', () => {
  setRules({ powers: false, quests: false, knownAtStart: 2, finalists: 2 });
  const g = game(4);
  engine.start(g.host, g.s.code);
  const me = pl(g)[0];
  const meU = userOfPid(g, me.id);
  const victimU = userOfPid(g, me.state.target);
  assert.throws(() => act(g, meU, 'claim'), /Identifie/);
  const { word } = act(g, meU, 'designate', { playerId: me.state.target });
  act(g, meU, 'claim');
  const onVictim = st(g, victimU).view.claimOnMe;
  assert.equal(onVictim.word, word, 'la cible voit le mot qu’on prétend lui avoir fait dire');
  act(g, victimU, 'contest', { claimId: onVictim.id });
  assert.equal(st(g, meU).view.myClaim, null);
  assert.equal(st(g, meU).view.stage, 'identified', 'le mot reste valable');

  act(g, meU, 'claim');
  act(g, victimU, 'confirm', { claimId: st(g, victimU).view.claimOnMe.id });
  const next = pl(g).find(p => p.id === me.id);
  const victim = pl(g).find(p => p.id === me.state.target);
  assert.equal(victim.status, 'eliminated');
  assert.equal(next.state.target, victim.state.target, 'hérite de la cible de sa victime');
  assert.equal(next.state.kills, 1);
  const v = st(g, meU).view;
  assert.equal(v.stage, 'searching');
  assert.equal(Object.values(v.dossier).filter(x => x.length).length, 2, 'deux critères de la nouvelle cible');
  assert.equal(st(g, victimU).view.alive, false);
});

test('indices réguliers et confirmation d’office', () => {
  setRules({ powers: false, quests: false, knownAtStart: 1, hintEveryMin: 10, autoConfirmMin: 10 });
  const g = game(4);
  engine.start(g.host, g.s.code);
  const u = g.users[0];
  const known = () => Object.values(st(g, u).view.dossier).filter(x => x.length).length;
  assert.equal(known(), 1);
  engine.tickNow(Date.now() + 10 * 60_000 + 1000);
  assert.equal(known(), 2);

  const me = pl(g).find(p => p.id === pidOf(g, u));
  act(g, u, 'designate', { playerId: me.state.target });
  act(g, u, 'claim');
  engine.tickNow(Date.now() + 11 * 60_000);
  assert.equal(pl(g).find(p => p.id === me.state.target).status, 'eliminated');
});

test('quêtes : décryptage réussi (récompense), morpion perdu (trait révélé au chasseur)', () => {
  setRules({ powers: false, quests: true, questEveryMin: 30, knownAtStart: 0 });
  db.prepare("UPDATE quests SET enabled = CASE WHEN slug = 'decryptage' THEN 1 ELSE 0 END WHERE game_code = 'dossier'").run();
  const g = game(4);
  engine.start(g.host, g.s.code);
  engine.tickNow(Date.now() + 30 * 60_000 + 1000);
  let inst = db.prepare("SELECT * FROM quest_instances WHERE session_id = ? AND status = 'pending'").get(g.s.id);
  assert.ok(inst, 'une quête est assignée');
  const u = userOfPid(g, inst.player_id);
  const q = st(g, u).view.quest;
  assert.equal(q.kind, 'decrypt');
  assert.equal(q.game.code, undefined, 'le code reste secret');
  const code = JSON.parse(inst.state_json).game.code;
  const wrongCode = code.split('').map(d => String((Number(d) + 1) % 10)).join('');
  act(g, u, 'questMove', { code: wrongCode });
  assert.equal(st(g, u).view.quest.game.tries[0].good, 0);
  const before = Object.values(st(g, u).view.dossier).filter(x => x.length).length;
  act(g, u, 'questMove', { code });
  assert.equal(db.prepare('SELECT status FROM quest_instances WHERE id = ?').get(inst.id).status, 'success');
  assert.equal(Object.values(st(g, u).view.dossier).filter(x => x.length).length, before + 1, 'récompense : un indice');

  // Morpion : on force une défaite (Spy « Imbattable » joue, on remplit des cases perdantes).
  db.prepare("UPDATE quests SET enabled = CASE WHEN slug = 'morpion-spy' THEN 1 ELSE 0 END WHERE game_code = 'dossier'").run();
  dossier._assignQuest(engine.ctx(engine.session(g.s.code)), Date.now());
  inst = db.prepare("SELECT * FROM quest_instances WHERE session_id = ? AND status = 'pending'").get(g.s.id);
  const loser = userOfPid(g, inst.player_id);
  const hunter = hunterOf(g, inst.player_id);
  const hunterIntel = () => st(g, userOfPid(g, hunter.id)).view.intel.length;
  const h0 = hunterIntel();
  engine.tickNow(inst.deadline + 1000);                 // temps écoulé : échec
  assert.equal(db.prepare('SELECT status FROM quest_instances WHERE id = ?').get(inst.id).status, 'expired');
  assert.equal(hunterIntel(), h0 + 1, 'pénalité : un trait révélé à son chasseur');
  assert.equal(st(g, loser).view.quest, null);
  db.prepare("UPDATE quests SET enabled = 1 WHERE game_code = 'dossier'").run();
});

test('mini-jeux : morpion (victoire, blocage, nul relancé) et décryptage', () => {
  const t = minigames.tictactoe.create({ difficulty: 'normal' });
  minigames.tictactoe.play(t, 0);
  assert.equal(t.board[4], 'O', 'Spy prend le centre');
  assert.throws(() => minigames.tictactoe.play(t, 4), /Case invalide/);
  assert.equal(minigames._botMove(['X', 'X', '', 'O', '', '', '', '', ''], 'normal'), 2, 'bloque');
  assert.equal(minigames._botMove(['X', 'X', '', 'O', 'O', '', 'X', '', ''], 'normal'), 5, 'gagne d’abord');
  const d = minigames.decrypt.create({ length: 4, attempts: 3 });
  d.code = '1234';
  minigames.decrypt.play(d, '1243');
  assert.deepEqual(d.tries[0], { guess: '1243', good: 2, misplaced: 2 });
  minigames.decrypt.play(d, '1122');
  assert.deepEqual(d.tries[1], { guess: '1122', good: 1, misplaced: 1 });
  minigames.decrypt.play(d, '0000');
  assert.equal(d.over, 'lost');
  assert.equal(minigames.decrypt.publicState(d).code, '1234', 'code révélé une fois fini');
});

test('pouvoirs : Brouilleur (faux indice indiscernable), Scanner (trait choisi révélé au chasseur)', () => {
  setRules({ powers: true, powersPerPlayer: 1, quests: false, knownAtStart: 1 });
  db.prepare("UPDATE powers SET enabled = CASE WHEN effect = 'fake_hint' THEN 1 ELSE 0 END WHERE game_code = 'dossier'").run();
  const g = game(4);
  engine.start(g.host, g.s.code);
  const [a, b] = pl(g);
  const aU = userOfPid(g, a.id), bU = userOfPid(g, b.id);
  const pw = st(g, aU).view.powers[0];
  assert.equal(pw.effect, 'fake_hint');
  assert.throws(() => act(g, aU, 'power', { powerId: pw.id, targetId: a.id }), /encore en jeu/);
  act(g, aU, 'power', { powerId: pw.id, targetId: b.id });
  assert.throws(() => act(g, aU, 'power', { powerId: pw.id, targetId: b.id }), /recharge/);
  const vb = st(g, bU).view;
  const fake = vb.intel[vb.intel.length - 1];
  assert.ok(!('fake' in fake) && !('subject' in fake), 'aucun drapeau envoyé');
  assert.notEqual(fake.value, sstate(g).chars[b.state.target][fake.trait], 'valeur fausse');
  assert.ok(vb.dossier[fake.trait].includes(fake.value), 'mêlé à sa fiche comme un vrai');
  assert.equal(notes.filter(x => x.userId === bU.id && x.kind === 'hint').pop().fake, true, 'le serveur le sait (jamais envoyé au client)');

  // Scanner donné à la main : b doit révéler un trait à son chasseur.
  db.prepare("UPDATE powers SET enabled = 1 WHERE game_code = 'dossier'").run();
  const sc = db.prepare("SELECT * FROM powers WHERE game_code = 'dossier' AND effect = 'force_reveal'").get();
  const aNow = pl(g).find(p => p.id === a.id);
  aNow.state.powers = [{ id: sc.id, name: sc.name, kind: 'active', effect: 'force_reveal', params: { chooser: 'target' }, unlocked: true, readyAt: 0, cooldown: 60 }];
  db.prepare('UPDATE session_players SET state_json = ? WHERE id = ?').run(JSON.stringify(aNow.state), a.id);
  act(g, aU, 'power', { powerId: sc.id, targetId: b.id });
  assert.ok(st(g, bU).view.reveal);
  const hb = hunterOf(g, b.id);
  const hbU = userOfPid(g, hb.id);
  const n0 = st(g, hbU).view.intel.length;
  act(g, bU, 'reveal', { trait: 'habits' });
  const got = st(g, hbU).view.intel;
  assert.equal(got.length, n0 + 1);
  assert.equal(got[got.length - 1].value, sstate(g).chars[b.id].habits);
  assert.equal(st(g, bU).view.reveal, null);

  // Récapitulatif : les faux indices sont révélés.
  engine.cancel(g.s.code, { user: g.host });
  assert.equal(st(g, g.host).view.recap.fakes.length, 1);
});

test('fin : 2 survivants (vainqueur par éliminations) ou chrono, et départage par rapidité', () => {
  setRules({ powers: false, quests: false, finalists: 2, autoConfirmMin: 10 });
  const g = game(4);
  engine.start(g.host, g.s.code);
  // Un joueur élimine deux cibles d'affilée.
  const me = pl(g)[0];
  const meU = userOfPid(g, me.id);
  for (let k = 0; k < 2; k++) {
    const cur = pl(g).find(p => p.id === me.id);
    act(g, meU, 'designate', { playerId: cur.state.target });
    act(g, meU, 'claim');
    const vU = userOfPid(g, cur.state.target);
    act(g, vU, 'confirm', { claimId: st(g, vU).view.claimOnMe.id });
  }
  const end = st(g, meU);
  assert.equal(end.status, 'finished');
  const winners = end.players.filter(p => p.rank === 1);
  assert.equal(winners.length, 1, 'seul le meilleur éliminateur gagne');
  assert.equal(winners[0].id, me.id);
  assert.equal(end.players.find(p => p.id === me.id).score, 2);
  assert.equal(end.view.recap.characters.length, 4, 'toutes les fiches révélées à la fin');

  // Départage par rapidité moyenne en cas d'égalité de kills.
  const rankedTie = engine.rankSurvivors([
    { id: 1, state: { kills: 2, lastKillAt: 2000 } },
    { id: 2, state: { kills: 2, lastKillAt: 1000 } },
  ]);
  assert.equal(rankedTie[0].player.id, 2);
  assert.equal(rankedTie[0].rank, 1);
  assert.equal(rankedTie[1].rank, 2);

  const g2 = game(4);
  engine.start(g2.host, g2.s.code);
  const m2 = pl(g2)[0];
  const m2U = userOfPid(g2, m2.id);
  act(g2, m2U, 'designate', { playerId: m2.state.target });
  act(g2, m2U, 'claim');
  const v2 = userOfPid(g2, m2.state.target);
  act(g2, v2, 'confirm', { claimId: st(g2, v2).view.claimOnMe.id });
  engine.tickNow(engine.session(g2.s.code).planned_end_at + 1000);
  const e2 = st(g2, m2U);
  assert.equal(e2.status, 'finished');
  assert.equal(e2.view.recap.reason, 'time');
  assert.equal(e2.players.find(p => p.id === m2.id).rank, 1, 'le plus d’éliminations en tête');
  assert.equal(e2.players.filter(p => p.rank === 2).length, 2, 'les autres survivants ex aequo');
  assert.equal(e2.players.find(p => p.id === m2.state.target).rank, 4);
});

test('partie annulée au salon : la vue de fin se calcule pour les trois jeux', () => {
  for (const code of ['foulard', 'alibi', 'dossier']) {
    const host = makeUser();
    const s = engine.create(host, { game: code });
    engine.cancel(s.code, { user: host });
    const v = engine.stateFor(engine.session(s.code), host.id);
    assert.equal(v.status, 'cancelled', code);
  }
});

test('rôles uniques au salon, Bouclier (notif), Mot de secours et Oreille indiscrète', () => {
  setRules({ powers: true, powersPerPlayer: 1, quests: false, knownAtStart: 1, wrongGuessCooldownMin: 0 });
  const trapPw = db.prepare("SELECT id FROM powers WHERE game_code = 'dossier' AND effect = 'double_trap'").get();
  const earPw = db.prepare("SELECT id FROM powers WHERE game_code = 'dossier' AND effect = 'eavesdrop'").get();
  const shieldPw = db.prepare("SELECT id FROM powers WHERE game_code = 'dossier' AND effect = 'shield'").get();
  db.prepare("UPDATE powers SET unlock = 'start' WHERE id IN (?, ?, ?)").run(trapPw.id, earPw.id, shieldPw.id);

  // 1. Distribution unique : 2 pouvoirs sélectionnés pour 4 joueurs -> exactement 2 joueurs ont un pouvoir
  const g = game(4);
  act(g, g.host, 'setup', { powerDistribution: 'unique', powerIds: [trapPw.id, earPw.id] });
  engine.start(g.host, g.s.code);
  const holders = pl(g).filter(p => st(g, userOfPid(g, p.id)).view.powers.length > 0);
  assert.equal(holders.length, 2, 'exactement 2 détenteurs de pouvoirs uniques');

  // 2. Mot de secours : refusé avant identification, puis utilisable après désignation
  const trapHolder = holders.find(p => p.state.powers[0].effect === 'double_trap');
  const trapUser = userOfPid(g, trapHolder.id);
  const earHolder = holders.find(p => p.state.powers[0].effect === 'eavesdrop');
  const earUser = userOfPid(g, earHolder.id);
  assert.throws(() => act(g, trapUser, 'power', { powerId: trapPw.id }), /Identifie/);

  // 3. Oreille indiscrète sur un autre joueur qui rate sa désignation
  const watched = pl(g).find(p => p.id !== earHolder.id);
  const watchedUser = userOfPid(g, watched.id);
  const wrongTarget = pl(g).find(p => p.id !== watched.id && p.id !== watched.state.target);
  act(g, earUser, 'power', { powerId: earPw.id, targetId: watched.id });
  const beforeEar = notes.length;
  act(g, watchedUser, 'designate', { playerId: wrongTarget.id });
  assert.ok(notes.slice(beforeEar).some(n => n.userId === earUser.id && n.title === 'Oreille indiscrète'));

  // 4. Mot de secours après identification + déclaration avec word: 'alt'
  act(g, trapUser, 'designate', { playerId: trapHolder.state.target });
  act(g, trapUser, 'power', { powerId: trapPw.id });
  const altWord = st(g, trapUser).view.altWord;
  assert.ok(altWord);
  act(g, trapUser, 'claim', { word: 'alt' });
  const victimUser = userOfPid(g, trapHolder.state.target);
  assert.equal(st(g, victimUser).view.claimOnMe.word, altWord);

  // 5. Bouclier : bloque la désignation et notifie le joueur protégé
  const g2 = game(4);
  act(g2, g2.host, 'setup', { powerDistribution: 'each', powerIds: [shieldPw.id] });
  engine.start(g2.host, g2.s.code);
  const [pA] = pl(g2);
  const pAUser = userOfPid(g2, pA.id);
  const pAHunter = hunterOf(g2, pA.id);
  const pAHunterUser = userOfPid(g2, pAHunter.id);
  act(g2, pAUser, 'power', { powerId: shieldPw.id });
  const beforeShield = notes.length;
  const blocked = act(g2, pAHunterUser, 'designate', { playerId: pA.id });
  assert.equal(blocked.correct, false);
  assert.ok(notes.slice(beforeShield).some(n => n.userId === pAUser.id && n.title === 'Bouclier activé !'));
});
