/**
 * game/modules/dossier.js — Opération Dossier Croisé : déduction en boucle, 4 à 8 joueurs.
 *
 * - L'hôte joue normalement. Au salon, il choisit un pack de personnages (titre, thème, nombre de
 *   fiches, « Déjà joué ») ou en fait générer un ; il règle la durée. Chaque joueur incarne une fiche
 *   fictive à 5 critères (lib/packs.js : TRAITS) ; boucle de chasse A → B → … → A tirée au hasard.
 * - Le chasseur ne connaît pas le prénom de sa cible : il reçoit `knownAtStart` critères de sa fiche,
 *   puis d'autres par les indices réguliers, les quêtes flash et les pouvoirs. Il désigne un suspect :
 *     · erreur → attente, et SON chasseur reçoit un indice sur lui (contre-espionnage : la personne
 *       désignée à tort reçoit un indice sur lui) ;
 *     · succès → l'app lui donne un mot piège à faire prononcer à sa cible, en vrai.
 * - Il déclare l'élimination ; la cible confirme (ou conteste : la déclaration tombe, pas d'arbitre
 *   puisque l'hôte joue ; confirmée d'office après `autoConfirmMin`). Il hérite alors de la cible
 *   de sa victime, avec une nouvelle fiche à recouper.
 * - Fin à `finalists` survivants (tous premiers), ou à l'heure prévue : survivants classés par
 *   éliminations, puis les éliminés du dernier tombé au premier.
 *
 * Secret : personne ne reçoit la fiche d'un autre joueur ni l'identité de sa cible ou de son chasseur.
 * Les indices du Brouilleur sont des faux : le drapeau reste côté serveur jusqu'au récapitulatif.
 */
'use strict';

const crypto = require('crypto');
const { db } = require('../../db/connection');
const { EngineError } = require('../errors');
const { drawWord } = require('../trap-words');
const minigames = require('../minigames');
const packs = require('../../lib/packs');
const photos = require('../../lib/quest-photos');
const { defaultsOf } = require('../../db/catalog');

const { TRAITS, TRAIT_LABELS } = packs;
const NOTES_MAX = 5000;
const REVEAL_SEC = 180;            // délai pour choisir le trait révélé (Scanner)
const REVIEW_SEC = 300;            // délai pour valider une quête ; sans réponse, elle est acceptée

const Q = {
  powers: db.prepare("SELECT * FROM powers WHERE game_code = 'dossier' AND enabled = 1"),
  quests: db.prepare("SELECT * FROM quests WHERE game_code = 'dossier' AND enabled = 1"),
  quest: db.prepare('SELECT * FROM quests WHERE id = ?'),
  insertQuest: db.prepare(`INSERT INTO quest_instances (session_id, player_id, quest_id, started_at, deadline, state_json)
    VALUES (?, ?, ?, ?, ?, ?)`),
  instance: db.prepare('SELECT * FROM quest_instances WHERE id = ? AND session_id = ?'),
  openOf: db.prepare("SELECT * FROM quest_instances WHERE session_id = ? AND player_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1"),
  open: db.prepare("SELECT * FROM quest_instances WHERE session_id = ? AND status = 'pending'"),
  saveQuest: db.prepare('UPDATE quest_instances SET state_json = ?, proof_path = COALESCE(?, proof_path) WHERE id = ?'),
  resolveQuest: db.prepare("UPDATE quest_instances SET status = ?, validated_by = ?, resolved_at = ? WHERE id = ? AND status = 'pending'"),
  guess: db.prepare('INSERT INTO dossier_guesses (session_id, hunter_id, suspect_id, correct, at) VALUES (?, ?, ?, ?, ?)'),
  powerUse: db.prepare('INSERT INTO power_uses (session_id, player_id, power_id, target_id, payload_json, at) VALUES (?, ?, ?, ?, ?, ?)'),
  notes: db.prepare('SELECT content FROM player_notes WHERE session_id = ? AND player_id = ?'),
  saveNotes: db.prepare(`INSERT INTO player_notes (session_id, player_id, content, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (session_id, player_id) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`),
  eliminate: db.prepare("UPDATE session_players SET status = 'eliminated', eliminated_at = ?, eliminated_by = ? WHERE id = ? AND status = 'alive'"),
  rank: db.prepare('UPDATE session_players SET final_rank = ?, score = ? WHERE id = ?'),
  events: db.prepare(`SELECT type, at, actor_id, target_id FROM session_events
    WHERE session_id = ? AND type IN ('kill', 'left') ORDER BY id`),
};

// ── Outils ─────────────────────────────────────────────────────────
const pick = arr => (arr.length ? arr[crypto.randomInt(arr.length)] : undefined);
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function weighted(list) {
  const total = list.reduce((s, x) => s + Math.max(1, x.weight || 1), 0);
  let r = crypto.randomInt(total);
  for (const x of list) { r -= Math.max(1, x.weight || 1); if (r < 0) return x; }
  return list[list.length - 1];
}
const parse = json => { try { return JSON.parse(json || '{}'); } catch (_) { return {}; } };
const rules = ctx => ({ ...defaultsOf('dossier'), ...ctx.config });

const players = ctx => ctx.players.filter(p => p.role === 'player');
const alive = ctx => players(ctx).filter(p => p.status === 'alive');
const byId = (ctx, id) => ctx.players.find(p => p.id === Number(id));
const hunterOf = (ctx, pid) => alive(ctx).find(p => p.state.target === pid && p.id !== pid);
const url = ctx => ({ url: '/partie/' + ctx.session.code });

function requireAlive(me) {
  if (!me || me.role !== 'player') throw new EngineError('Tu ne fais pas partie de cette opération.', 403);
  if (me.status !== 'alive') throw new EngineError('Tu as été éliminé : ta mission est terminée.', 409);
}
function savePlayer(ctx, p) { ctx.engine.savePlayerState(p.id, p.state); }

// ── Indices ───────────────────────────────────────────────────────
/**
 * Ajoute un renseignement au carnet d'un joueur et le prévient.
 * subject : le joueur dont parle le renseignement (jamais envoyé au client).
 * about : 'target' (complète la fiche de sa cible), 'hunter' (son chasseur), 'attacker' (qui l'a visé à tort).
 */
function giveIntel(ctx, to, { subject, about = 'target', trait, value, fake = false, src = 'hint', title }) {
  const entry = { id: ++ctx.state.seq, at: Date.now(), subject, about, trait, value, fake, src };
  to.state.intel = [...(to.state.intel || []), entry].slice(-80);
  savePlayer(ctx, to);
  if (fake) ctx.state.fakes = [...(ctx.state.fakes || []), { to: to.id, trait, value, at: entry.at, by: src }].slice(-200);
  const lead = about === 'target' ? 'Ta cible' : about === 'hunter' ? 'Ton chasseur' : 'Ton agresseur';
  ctx.engine.notify(to.user_id, ctx.session.id, { kind: 'hint', fake,
    title: title || (about === 'target' ? 'Indice sur ta cible' : about === 'hunter' ? 'Indice sur ton chasseur' : 'Quelqu’un t’a visé à tort'),
    body: lead + ' · ' + TRAIT_LABELS[trait] + ' : ' + value, data: url(ctx) });
  if (src !== 'start' && !fake && ctx.state.eavesdrops && ctx.state.eavesdrops[to.id] && ctx.state.eavesdrops[to.id].length) {
    const spies = ctx.state.eavesdrops[to.id];
    delete ctx.state.eavesdrops[to.id];
    for (const sid of spies) {
      const spy = byId(ctx, sid);
      if (spy && spy.status === 'alive') {
        ctx.engine.notify(spy.user_id, ctx.session.id, { kind: 'info', title: 'Oreille indiscrète',
          body: to.display_name + ' vient de recevoir : ' + lead + ' · ' + TRAIT_LABELS[trait] + ' : ' + value, data: url(ctx) });
      }
    }
  }
  return entry;
}

/** Traits déjà connus (vrais) d'un sujet dans le carnet d'un joueur. */
const knownTrue = (p, subject) => new Set((p.state.intel || []).filter(e => e.subject === subject && !e.fake).map(e => e.trait));

/** Donne `n` vrais traits du sujet, en privilégiant ceux encore inconnus. Renvoie le nombre donné. */
function revealTrue(ctx, to, subjectId, n = 1, opts = {}) {
  const char = ctx.state.chars[subjectId];
  if (!char) return 0;
  const known = knownTrue(to, subjectId);
  const fresh = shuffle(TRAITS.filter(t => !known.has(t)));
  const list = opts.allowKnown ? [...fresh, ...shuffle(TRAITS.filter(t => known.has(t)))] : fresh;
  const out = list.slice(0, n);
  for (const t of out) giveIntel(ctx, to, { subject: subjectId, trait: t, value: char[t], ...opts });
  return out.length;
}

/** Faux indice crédible : un trait que le joueur ignore, avec la valeur d'une autre fiche du pack. */
function revealFake(ctx, to, src) {
  const subject = to.state.target;
  const real = ctx.state.chars[subject];
  if (!real) return;
  const known = new Set((to.state.intel || []).filter(e => e.subject === subject).map(e => e.trait));
  const trait = pick(TRAITS.filter(t => !known.has(t)).length ? TRAITS.filter(t => !known.has(t)) : TRAITS);
  const others = [...new Set((ctx.state.pool || []).map(c => c[trait]).filter(v => v && v !== real[trait]))];
  const value = others.length ? pick(others) : real[trait] + ' (ou presque)';
  giveIntel(ctx, to, { subject, trait, value, fake: true, src });
}

// ── Mission ───────────────────────────────────────────────────────
function newDossier(ctx, p, targetId) {
  p.state.target = targetId;
  p.state.stage = 'searching';
  p.state.word = null;
  p.state.altWord = null;
  savePlayer(ctx, p);
  const n = Math.min(4, Math.max(0, Number(rules(ctx).knownAtStart) || 0));
  const char = ctx.state.chars[targetId];
  if (!char) return;
  const known = knownTrue(p, targetId);
  for (const t of shuffle(TRAITS.filter(x => !known.has(x))).slice(0, n)) {
    const entry = { id: ++ctx.state.seq, at: Date.now(), subject: targetId, about: 'target', trait: t, value: char[t], fake: false, src: 'start' };
    p.state.intel = [...(p.state.intel || []), entry].slice(-80);
  }
  savePlayer(ctx, p);
}

function allowedPowers(ctx) {
  const all = Q.powers.all();
  if (!Array.isArray(ctx.state.powerIds)) return all;
  const set = new Set(ctx.state.powerIds.map(Number));
  return all.filter(p => set.has(p.id));
}

function makePowerObj(p, now) {
  return { id: p.id, slug: p.slug, name: p.name, description: p.description, kind: p.kind, effect: p.effect,
    params: parse(p.params_json), cooldown: p.cooldown_sec, unlocked: p.unlock !== 'quest',
    readyAt: p.unlock === 'cooldown' ? now + p.cooldown_sec * 1000 : now };
}

function drawPowers(ctx, now, pool = allowedPowers(ctx)) {
  const r = rules(ctx);
  if (!r.powers) return [];
  const out = [];
  let left = pool.slice();
  for (let i = 0; i < Math.min(3, Number(r.powersPerPlayer) || 0) && left.length; i++) {
    const p = weighted(left);
    left = left.filter(x => x.id !== p.id);
    out.push(makePowerObj(p, now));
  }
  return out;
}

const passive = (p, effect) => (p.state.powers || []).find(x => x.kind === 'passive' && x.effect === effect && x.unlocked);

// ── Élimination et fin ────────────────────────────────────────────
function closeQuestsOf(ctx, p, now) {
  for (const q of Q.open.all(ctx.session.id)) {
    if (q.player_id === p.id) Q.resolveQuest.run('expired', null, now, q.id);
    else {
      const st = parse(q.state_json);
      if (st.review && st.review.validator === p.id) {       // le validateur sort : on en tire un autre
        const other = pick(alive(ctx).filter(x => x.id !== q.player_id && x.id !== p.id));
        st.review.validator = other ? other.id : null;
        Q.saveQuest.run(JSON.stringify(st), null, q.id);
      }
    }
  }
}

function removeFromLoop(ctx, victim, { killer = null, how = 'kill', now = Date.now() } = {}) {
  const { engine, session, state } = ctx;
  const hunter = killer || hunterOf(ctx, victim.id);
  const inherited = victim.state.target;
  if (how !== 'left') Q.eliminate.run(now, killer ? killer.id : null, victim.id);
  victim.status = how === 'left' ? 'left' : 'eliminated';
  state.claims = (state.claims || []).filter(c => c.victim !== victim.id && c.killer !== victim.id);
  closeQuestsOf(ctx, victim, now);
  engine.log(session.id, how === 'kill' ? 'kill' : how, killer ? killer.id : null, victim.id, { word: killer ? killer.state.word : null });

  if (hunter && hunter.id !== victim.id && hunter.status === 'alive') {
    if (killer) {
      hunter.state.kills = (hunter.state.kills || 0) + 1;
      hunter.state.lastKillAt = now;
    }
    newDossier(ctx, hunter, inherited);
    if (inherited !== hunter.id) {
      engine.notify(hunter.user_id, session.id, { kind: 'target', title: killer ? 'Élimination confirmée' : 'Nouvelle cible',
        body: 'Un nouveau dossier t’attend : de nouveaux critères à recouper.', data: url(ctx) });
    }
  }
  const left = alive(ctx);
  if (how !== 'left') {
    engine.notify(victim.user_id, session.id, { kind: 'kill', title: 'Tu as été éliminé',
      body: (killer ? killer.display_name + ' t’a démasqué.' : 'Tu es sorti de la boucle.') + ' Reste discret jusqu’à la fin.', data: url(ctx) });
  }
  for (const p of left) {
    if (hunter && p.id === hunter.id) continue;
    engine.notify(p.user_id, session.id, { kind: 'info', title: 'Un agent est tombé', body: 'Il reste ' + left.length + ' agents en jeu.' });
  }
  engine.saveState(session.id, state);
  if (left.length <= Math.max(1, Number(rules(ctx).finalists) || 2)) finish(ctx, now, 'survivors');
}

/** reason : 'survivors' ou 'time' : les survivants sont classés par éliminations puis rapidité. */
function finish(ctx, now, reason) {
  const { engine, session } = ctx;
  const ranked = engine.rankSurvivors(alive(ctx));
  for (const r of ranked) Q.rank.run(r.rank, r.kills, r.player.id);
  const winners = ranked.filter(r => r.rank === 1).map(r => r.player);
  const out = players(ctx).filter(p => p.status !== 'alive').sort((a, b) => (b.eliminated_at || now) - (a.eliminated_at || now));
  out.forEach((p, i) => Q.rank.run(ranked.length + i + 1, p.state.kills || 0, p.id));
  for (const q of Q.open.all(session.id)) Q.resolveQuest.run('expired', null, now, q.id);
  ctx.finished = true;
  ctx.state.endReason = reason;
  engine.saveState(session.id, ctx.state);
  engine.finish(session.id, { winners: winners.map(p => p.id), reason });
  try { photos.removeSession(session.id); } catch (_) { /* la purge horaire repassera */ }
}

// ── Quêtes flash ──────────────────────────────────────────────────
function assignQuest(ctx, now) {
  const quests = Q.quests.all();
  if (!quests.length) return false;
  const busy = new Set(Q.open.all(ctx.session.id).map(q => q.player_id));
  const free = alive(ctx).filter(p => !busy.has(p.id));
  if (!free.length) return false;
  const p = pick(free);
  const quest = weighted(quests);
  const params = parse(quest.params_json);
  const game = quest.kind === 'tictactoe' ? minigames.tictactoe.create(params) : quest.kind === 'decrypt' ? minigames.decrypt.create(params) : null;
  const id = Q.insertQuest.run(ctx.session.id, p.id, quest.id, now, now + quest.duration_sec * 1000, JSON.stringify({ game })).lastInsertRowid;
  ctx.engine.log(ctx.session.id, 'quest', null, p.id, { quest: quest.slug, id });
  ctx.engine.notify(p.user_id, ctx.session.id, { kind: 'quest', title: 'Quête flash : ' + quest.title,
    body: quest.description + ' (' + Math.round(quest.duration_sec / 60) + ' min)', data: url(ctx) });
  return true;
}

/** Résout une quête : récompense ou pénalité (un trait du joueur révélé à son chasseur). */
function resolveQuest(ctx, inst, success, { by = null, now = Date.now(), status } = {}) {
  if (!Q.resolveQuest.run(status || (success ? 'success' : 'failed'), by, now, inst.id).changes) return;
  const quest = Q.quest.get(inst.quest_id);
  const p = byId(ctx, inst.player_id);
  if (!p || p.status !== 'alive') return;
  const { engine, session } = ctx;
  if (success) {
    let msg = 'Bien joué.';
    if (quest.reward === 'hint') { msg = revealTrue(ctx, p, p.state.target, 1, { src: 'quest' }) ? 'Un indice sur ta cible t’attend.' : msg; }
    if (quest.reward === 'unlock_power') {
      const locked = (p.state.powers || []).filter(x => !x.unlocked);
      for (const x of p.state.powers || []) { x.unlocked = true; x.readyAt = Math.min(x.readyAt || now, now); }
      savePlayer(ctx, p);
      msg = locked.length ? 'Ton pouvoir est débloqué.' : 'Ton pouvoir est rechargé.';
    }
    if (quest.reward === 'cooldown_reset') {
      for (const x of p.state.powers || []) x.readyAt = now;
      p.state.wrongUntil = 0;
      savePlayer(ctx, p);
      msg = 'Tes attentes sont remises à zéro.';
    }
    engine.notify(p.user_id, session.id, { kind: 'quest', title: 'Quête réussie', body: msg, data: url(ctx) });
  } else {
    engine.notify(p.user_id, session.id, { kind: 'quest', title: 'Quête échouée',
      body: quest.penalty === 'reveal_trait_to_hunter' ? 'Ton chasseur reçoit un indice sur toi.' : 'Pas de récompense cette fois.', data: url(ctx) });
    const hunter = hunterOf(ctx, p.id);
    if (quest.penalty === 'reveal_trait_to_hunter' && hunter) revealTrue(ctx, hunter, p.id, 1, { src: 'quest', title: 'Indice : ta cible a raté une quête' });
  }
  engine.log(session.id, 'quest_' + (success ? 'success' : 'failed'), p.id, null, { id: inst.id });
}

function startReview(ctx, inst, st, now) {
  const p = byId(ctx, inst.player_id);
  const validator = pick(alive(ctx).filter(x => x.id !== p.id));
  if (!validator) return resolveQuest(ctx, inst, true, { now });
  st.review = { validator: validator.id, at: now };
  Q.saveQuest.run(JSON.stringify(st), null, inst.id);
  const quest = Q.quest.get(inst.quest_id);
  ctx.engine.notify(validator.user_id, ctx.session.id, { kind: 'quest', title: 'Valide une quête',
    body: p.display_name + ' a terminé « ' + quest.title + ' ». Valide ou refuse dans l’app.', data: url(ctx) });
}

function myQuest(ctx, me) {
  const inst = Q.openOf.get(ctx.session.id, me.id);
  if (!inst) throw new EngineError('Aucune quête en cours.', 409);
  return { inst, quest: Q.quest.get(inst.quest_id), st: parse(inst.state_json) };
}

function questView(ctx, me, now) {
  const inst = Q.openOf.get(ctx.session.id, me.id);
  if (!inst) return null;
  const quest = Q.quest.get(inst.quest_id);
  const st = parse(inst.state_json);
  const params = parse(quest.params_json);
  const game = st.game ? (quest.kind === 'tictactoe' ? minigames.tictactoe : minigames.decrypt).publicState(st.game) : null;
  return { id: inst.id, title: quest.title, description: quest.description, kind: quest.kind, validation: quest.validation,
    instruction: params.instruction || '', deadline: inst.deadline, game, uploaded: !!st.uploaded, done: !!st.done,
    inReview: !!st.review, expired: now > inst.deadline };
}

// ── Pouvoirs ──────────────────────────────────────────────────────
const NEEDS_TARGET = ['fake_hint', 'force_reveal', 'eavesdrop'];

function usePower(ctx, me, power, target, now) {
  const p = power.params || {};
  switch (power.effect) {
    case 'fake_hint':
      for (let i = 0; i < Math.min(3, Number(p.traits) || 1); i++) revealFake(ctx, target, 'brouilleur');
      return 'Faux renseignement envoyé.';
    case 'force_reveal': {
      if (p.chooser === 'random') {
        const hunter = hunterOf(ctx, target.id);
        if (hunter) revealTrue(ctx, hunter, target.id, 1, { src: 'scanner', allowKnown: true, title: 'Révélé par le Scanner' });
        ctx.engine.notify(target.user_id, ctx.session.id, { kind: 'info', title: 'Tu as été scanné', body: 'Un de tes traits a été révélé à ton chasseur.' });
        return 'Scan effectué : un trait est révélé à son chasseur.';
      }
      target.state.reveal = { by: me.id, deadline: now + REVEAL_SEC * 1000 };
      savePlayer(ctx, target);
      ctx.engine.notify(target.user_id, ctx.session.id, { kind: 'info', title: 'Tu as été scanné',
        body: 'Choisis l’un de tes traits à révéler à ton chasseur (3 min, sinon au hasard).', data: url(ctx) });
      return 'Scan lancé : la cible doit révéler un trait à son chasseur.';
    }
    case 'extra_hint':
      return revealTrue(ctx, me, me.state.target, Math.min(2, Number(p.hints) || 1), { src: 'power' })
        ? 'Nouvel indice sur ta cible.' : 'Tu connais déjà toute la fiche de ta cible.';
    case 'hunter_trace': {
      const hunter = hunterOf(ctx, me.id);
      if (!hunter) return 'Personne ne te chasse.';
      revealTrue(ctx, me, hunter.id, Math.min(2, Number(p.hints) || 1), { about: 'hunter', src: 'power', allowKnown: true });
      return 'Indice sur ton chasseur reçu.';
    }
    case 'shield':
      me.state.shieldUntil = now + Math.min(60, Math.max(1, Number(p.durationMin) || 5)) * 60_000;
      savePlayer(ctx, me);
      return 'Bouclier actif.';
    case 'double_trap':
      if (me.state.stage !== 'identified') throw new EngineError('Identifie d’abord ta cible pour obtenir un mot de secours.', 409);
      if (me.state.altWord) throw new EngineError('Tu as déjà un mot de secours pour cette cible.', 409);
      me.state.altWord = drawWord(ctx.state);
      savePlayer(ctx, me);
      return 'Mot de secours ajouté : « ' + me.state.altWord + ' ».';
    case 'eavesdrop':
      ctx.state.eavesdrops = ctx.state.eavesdrops || {};
      ctx.state.eavesdrops[target.id] = [...new Set([...(ctx.state.eavesdrops[target.id] || []), me.id])];
      return 'Écoute posée sur ' + target.display_name + '.';
    default:
      throw new EngineError('Ce pouvoir n’a pas d’effet actif.', 409);
  }
}

// ── Module ─────────────────────────────────────────────────────────
function lobbyPacks(ctx) {
  const members = ctx.players.map(p => p.user_id).filter(Boolean);
  return packs.usableFor(ctx.session.host_user_id, members);
}

/** Pack de la partie : celui choisi par l'hôte, sinon un pack assez grand, jamais joué si possible. */
function choosePack(ctx, n) {
  if (ctx.state.packId) return packs.get(ctx.state.packId);
  const list = lobbyPacks(ctx).filter(p => p.count >= n);
  const fresh = list.filter(p => !p.played);
  const chosen = pick(fresh.length ? fresh : list);
  return chosen ? packs.get(chosen.id) : null;
}

module.exports = {
  validateStart(ctx) {
    const n = players(ctx).length;
    if (ctx.state.packId) {
      const count = packs.count(ctx.state.packId);
      if (count < n) return 'Le pack choisi a ' + count + ' fiches pour ' + n + ' joueurs : complète-le avec Spy ou choisis-en un autre.';
      return null;
    }
    return choosePack(ctx, n) ? null : 'Aucun pack de personnages assez grand pour ' + n + ' joueurs.';
  },

  start(ctx) {
    const { engine, session } = ctx;
    const now = Date.now();
    const r = rules(ctx);
    const list = players(ctx);
    const pack = choosePack(ctx, list.length);
    const pool = packs.characters(pack.id).map(c => ({ code_name: c.code_name, ...Object.fromEntries(TRAITS.map(t => [t, c[t]])) }));
    const chars = shuffle(pool);
    const state = { packId: pack.id, packTitle: pack.title, packTheme: pack.theme, chars: {}, pool, claims: [], fakes: [], eavesdrops: {}, seq: 0, usedWords: [],
      powerDistribution: ctx.state.powerDistribution || 'each', powerIds: ctx.state.powerIds || null,
      nextHintAt: now + r.hintEveryMin * 60_000, nextQuestAt: r.quests ? now + r.questEveryMin * 60_000 : null };
    list.forEach((p, i) => { state.chars[p.id] = chars[i]; });
    ctx.state = state;
    packs.setSessionPack(session.id, pack.id);

    const loop = shuffle(list);
    const allowed = allowedPowers(ctx);
    const uniqueAssign = new Map();
    if (r.powers && state.powerDistribution === 'unique' && allowed.length) {
      const holders = shuffle(loop);
      shuffle(allowed).slice(0, holders.length).forEach((pw, idx) => {
        uniqueAssign.set(holders[idx].id, [makePowerObj(pw, now)]);
      });
    }
    loop.forEach((p, i) => {
      const powers = state.powerDistribution === 'unique'
        ? (uniqueAssign.get(p.id) || [])
        : drawPowers(ctx, now, allowed);
      p.state = { intel: [], kills: 0, powers, wrongUntil: 0 };
      newDossier(ctx, p, loop[(i + 1) % loop.length].id);
      engine.notify(p.user_id, session.id, { kind: 'target', title: 'Ton dossier est prêt',
        body: 'Ta fiche, ton pouvoir et les premiers critères de ta cible t’attendent. Ouvre-les à l’abri des regards.', data: url(ctx) });
    });
    engine.saveState(session.id, state);
  },

  lobbyView(ctx, me) {
    const r = rules(ctx);
    const isHost = me.user_id === ctx.session.host_user_id;
    const base = { durationMin: r.durationMin, knownAtStart: r.knownAtStart, powers: !!r.powers, quests: !!r.quests, aiPacks: !!r.aiPacks,
      powerDistribution: ctx.state.powerDistribution || 'each', powerIds: ctx.state.powerIds || null };
    const picked = ctx.state.packId ? packs.get(ctx.state.packId) : null;
    const view = { ...base, host: isHost, pack: picked ? { id: picked.id, title: picked.title, theme: picked.theme, count: packs.count(picked.id) } : null };
    if (isHost) {
      view.library = lobbyPacks(ctx);
      view.allPowers = Q.powers.all().map(p => ({ id: p.id, name: p.name, description: p.description }));
    }
    return view;
  },

  viewFor(ctx, me, now = Date.now()) {
    const { state, session } = ctx;
    const r = rules(ctx);
    const base = { aliveCount: alive(ctx).length, finalists: r.finalists, traits: TRAITS.map(t => ({ key: t, label: TRAIT_LABELS[t] })),
      pack: { title: state.packTitle, theme: state.packTheme }, autoConfirmMin: r.autoConfirmMin };

    if (session.status === 'finished' || session.status === 'cancelled') {
      if (!state.chars) return { ...base, recap: null };          // annulée avant le lancement
      return { ...base, recap: {
        reason: state.endReason || null,
        characters: players(ctx).map(p => ({ id: p.id, char: state.chars[p.id], kills: p.state.kills || 0, status: p.status })),
        eliminations: Q.events.all(session.id).map(e => ({ type: e.type, at: e.at, killer: e.actor_id, victim: e.target_id })),
        fakes: (state.fakes || []).map(f => ({ to: f.to, trait: TRAIT_LABELS[f.trait], value: f.value, at: f.at })),
      } };
    }

    const intel = (me.state.intel || []).map(e => ({ id: e.id, at: e.at, about: e.about, trait: e.trait, label: TRAIT_LABELS[e.trait],
      value: e.value, src: e.src, current: e.about === 'target' && e.subject === me.state.target }));
    const notes = (Q.notes.get(session.id, me.id) || {}).content || '';
    const mine = { char: state.chars[me.id], kills: me.state.kills || 0, notes, intel };
    if (me.status !== 'alive') {
      return { ...base, alive: false, status: me.status, eliminatedBy: me.eliminated_by, eliminatedAt: me.eliminated_at, ...mine };
    }

    // Fiche de la cible : toutes les valeurs reçues par critère (vraies et fausses, sans distinction).
    const dossier = Object.fromEntries(TRAITS.map(t => [t, []]));
    for (const e of me.state.intel || []) {
      if (e.about === 'target' && e.subject === me.state.target && !dossier[e.trait].includes(e.value)) dossier[e.trait].push(e.value);
    }
    const myClaim = (state.claims || []).find(c => c.killer === me.id);
    const onMe = (state.claims || []).find(c => c.victim === me.id && c.status === 'pending');
    const reviews = Q.open.all(session.id).map(q => ({ q, st: parse(q.state_json) }))
      .filter(x => x.st.review && x.st.review.validator === me.id)
      .map(({ q, st }) => { const quest = Q.quest.get(q.quest_id);
        return { id: q.id, player: q.player_id, title: quest.title, description: quest.description, kind: quest.kind, hasPhoto: !!st.uploaded, since: st.review.at }; });

    return { ...base, alive: true, ...mine,
      dossier, stage: me.state.stage, word: me.state.stage === 'identified' ? me.state.word : null,
      altWord: me.state.stage === 'identified' ? (me.state.altWord || null) : null,
      wrongUntil: me.state.wrongUntil > now ? me.state.wrongUntil : 0,
      shieldUntil: me.state.shieldUntil > now ? me.state.shieldUntil : 0,
      suspects: alive(ctx).filter(p => p.id !== me.id).map(p => p.id),
      powers: (me.state.powers || []).map(x => ({ id: x.id, name: x.name, description: x.description, kind: x.kind, effect: x.effect,
        unlocked: x.unlocked, readyAt: x.readyAt > now ? x.readyAt : 0, needsTarget: NEEDS_TARGET.includes(x.effect) })),
      myClaim: myClaim ? { id: myClaim.id, at: myClaim.at, status: myClaim.status } : null,
      claimOnMe: onMe ? { id: onMe.id, killer: onMe.killer, word: onMe.word, at: onMe.at } : null,
      reveal: me.state.reveal ? { deadline: me.state.reveal.deadline } : null,
      quest: questView(ctx, me, now), reviews };
  },

  actions: {
    /** L'hôte choisit le pack et la durée, au salon. */
    setup: {
      when: ['lobby'],
      run(ctx, me, data) {
        if (me.user_id !== ctx.session.host_user_id) throw new EngineError('Réservé à l’hôte.', 403);
        if (data.packId !== undefined) {
          if (data.packId === null) delete ctx.state.packId;
          else {
            const id = Number(data.packId);
            if (!lobbyPacks(ctx).some(p => p.id === id)) throw new EngineError('Pack introuvable.', 404);
            ctx.state.packId = id;
          }
          ctx.engine.saveState(ctx.session.id, ctx.state);
        }
        if (data.durationMin !== undefined) {
          const m = Number(data.durationMin);
          if (!Number.isInteger(m) || m < 30 || m > 480) throw new EngineError('Durée : entre 30 et 480 minutes.');
          ctx.engine.saveConfig(ctx.session.id, { ...ctx.config, durationMin: m });
        }
        if (data.powerDistribution !== undefined) {
          ctx.state.powerDistribution = data.powerDistribution === 'unique' ? 'unique' : 'each';
          ctx.engine.saveState(ctx.session.id, ctx.state);
        }
        if (data.powerIds !== undefined) {
          ctx.state.powerIds = Array.isArray(data.powerIds) ? data.powerIds.map(Number).filter(Number.isInteger) : null;
          ctx.engine.saveState(ctx.session.id, ctx.state);
        }
      },
    },

    /** Désigner le joueur qui correspond au dossier recherché. */
    designate(ctx, me, data) {
      requireAlive(me);
      const now = Date.now();
      const { engine, session } = ctx;
      if (me.state.stage === 'identified') throw new EngineError('Ta cible est déjà identifiée : fais-lui dire le mot piège.', 409);
      if (me.state.wrongUntil > now) throw new EngineError('Attends encore ' + Math.ceil((me.state.wrongUntil - now) / 60_000) + ' min avant de désigner quelqu’un.', 429);
      const suspect = byId(ctx, data.playerId);
      if (!suspect || suspect.role !== 'player' || suspect.status !== 'alive' || suspect.id === me.id) throw new EngineError('Choisis un agent encore en jeu.');
      const right = suspect.id === me.state.target;
      const shielded = right && suspect.state.shieldUntil > now;
      Q.guess.run(session.id, me.id, suspect.id, right && !shielded ? 1 : 0, now);
      if (right && !shielded) {
        me.state.stage = 'identified';
        me.state.word = drawWord(ctx.state);
        savePlayer(ctx, me);
        engine.log(session.id, 'identify', me.id, suspect.id);
        const trace = passive(suspect, 'hunter_trace');
        if (trace) revealTrue(ctx, suspect, me.id, Math.min(2, Number(trace.params.hints) || 1), { about: 'hunter', src: 'power', allowKnown: true, title: 'Ton chasseur t’a démasqué' });
        engine.saveState(session.id, ctx.state);
        return { correct: true, word: me.state.word };
      }
      me.state.wrongUntil = now + (Number(rules(ctx).wrongGuessCooldownMin) || 0) * 60_000;
      savePlayer(ctx, me);
      engine.log(session.id, 'wrong_guess', me.id, suspect.id);
      if (shielded) {
        engine.notify(suspect.user_id, session.id, { kind: 'info', title: 'Bouclier activé !',
          body: 'Ton Bouclier vient de bloquer une tentative de désignation.', data: url(ctx) });
      }
      if (ctx.state.eavesdrops && ctx.state.eavesdrops[me.id] && ctx.state.eavesdrops[me.id].length) {
        const spies = ctx.state.eavesdrops[me.id];
        delete ctx.state.eavesdrops[me.id];
        for (const sid of spies) {
          const spy = byId(ctx, sid);
          if (spy && spy.status === 'alive') {
            engine.notify(spy.user_id, session.id, { kind: 'info', title: 'Oreille indiscrète',
              body: me.display_name + ' vient de rater une désignation !', data: url(ctx) });
          }
        }
      }
      const hunter = hunterOf(ctx, me.id);
      if (hunter) revealTrue(ctx, hunter, me.id, 1, { src: 'error', title: 'Ta cible s’est trompée de cible' });
      const counter = !shielded && passive(suspect, 'counter_intel');
      if (counter) revealTrue(ctx, suspect, me.id, Math.min(3, Number(counter.params.hints) || 1), { about: 'attacker', src: 'counter', allowKnown: true });
      engine.saveState(session.id, ctx.state);
      return { correct: false, wrongUntil: me.state.wrongUntil };
    },

    /** Le chasseur affirme que sa cible a prononcé le mot piège. */
    claim(ctx, me, data) {
      requireAlive(me);
      if (me.state.stage !== 'identified') throw new EngineError('Identifie d’abord ta cible.', 409);
      const victim = byId(ctx, me.state.target);
      if (!victim || victim.status !== 'alive') throw new EngineError('Ta cible n’est plus en jeu.', 409);
      const state = ctx.state;
      if ((state.claims || []).some(c => c.killer === me.id)) throw new EngineError('Ta déclaration attend déjà la réponse de ta cible.', 409);
      const usedWord = data && data.word === 'alt' && me.state.altWord ? me.state.altWord : me.state.word;
      const claim = { id: ++state.seq, killer: me.id, victim: victim.id, word: usedWord, at: Date.now(), status: 'pending' };
      state.claims = [...(state.claims || []), claim];
      ctx.engine.saveState(ctx.session.id, state);
      ctx.engine.log(ctx.session.id, 'claim', me.id, victim.id);
      ctx.engine.notify(victim.user_id, ctx.session.id, { kind: 'kill', title: 'Élimination déclarée',
        body: me.display_name + ' affirme t’avoir fait dire « ' + me.state.word + ' ». Confirme ou conteste.', data: url(ctx) });
    },

    withdraw(ctx, me) {
      requireAlive(me);
      const before = (ctx.state.claims || []).length;
      ctx.state.claims = (ctx.state.claims || []).filter(c => c.killer !== me.id);
      if (ctx.state.claims.length === before) throw new EngineError('Aucune déclaration en cours.', 409);
      ctx.engine.saveState(ctx.session.id, ctx.state);
    },

    confirm(ctx, me, data) {
      requireAlive(me);
      const claim = (ctx.state.claims || []).find(c => c.id === Number(data.claimId) && c.victim === me.id);
      if (!claim) throw new EngineError('Cette déclaration n’existe plus.', 409);
      removeFromLoop(ctx, me, { killer: byId(ctx, claim.killer) });
    },

    /** Contester : pas d'arbitre (l'hôte joue), la déclaration tombe. */
    contest(ctx, me, data) {
      requireAlive(me);
      const claim = (ctx.state.claims || []).find(c => c.id === Number(data.claimId) && c.victim === me.id);
      if (!claim) throw new EngineError('Cette déclaration n’existe plus.', 409);
      ctx.state.claims = ctx.state.claims.filter(c => c.id !== claim.id);
      ctx.engine.saveState(ctx.session.id, ctx.state);
      ctx.engine.log(ctx.session.id, 'contest', me.id, claim.killer);
      const killer = byId(ctx, claim.killer);
      ctx.engine.notify(killer.user_id, ctx.session.id, { kind: 'info', title: 'Élimination contestée',
        body: 'Ta cible affirme ne pas avoir dit le mot. Retente ta chance, discrètement.', data: url(ctx) });
    },

    /** Utiliser un pouvoir actif. */
    power(ctx, me, data) {
      requireAlive(me);
      const now = Date.now();
      const power = (me.state.powers || []).find(x => x.id === Number(data.powerId));
      if (!power) throw new EngineError('Tu n’as pas ce pouvoir.', 404);
      if (power.kind !== 'active') throw new EngineError('Ce pouvoir agit tout seul.', 409);
      if (!power.unlocked) throw new EngineError('Pouvoir verrouillé : réussis une quête pour le débloquer.', 409);
      if (power.readyAt > now) throw new EngineError('Pouvoir en recharge encore ' + Math.ceil((power.readyAt - now) / 60_000) + ' min.', 429);
      let target = null;
      if (NEEDS_TARGET.includes(power.effect)) {
        target = byId(ctx, data.targetId);
        if (!target || target.role !== 'player' || target.status !== 'alive' || target.id === me.id) throw new EngineError('Choisis un agent encore en jeu.');
        if (power.effect === 'force_reveal' && target.state.reveal) throw new EngineError('Cet agent est déjà en train d’être scanné.', 409);
      }
      power.readyAt = now + power.cooldown * 1000;
      savePlayer(ctx, me);
      const message = usePower(ctx, byId(ctx, me.id), power, target, now);
      Q.powerUse.run(ctx.session.id, me.id, power.id, target ? target.id : null, JSON.stringify({ effect: power.effect }), now);
      ctx.engine.log(ctx.session.id, 'power', me.id, target ? target.id : null, { effect: power.effect });
      ctx.engine.saveState(ctx.session.id, ctx.state);
      return { ok: true, message };
    },

    /** Scanné : choisir le trait révélé à son chasseur. */
    reveal(ctx, me, data) {
      requireAlive(me);
      if (!me.state.reveal) throw new EngineError('Personne ne te scanne.', 409);
      if (!TRAITS.includes(data.trait)) throw new EngineError('Choisis un de tes critères.');
      me.state.reveal = null;
      savePlayer(ctx, me);
      const hunter = hunterOf(ctx, me.id);
      const char = ctx.state.chars[me.id];
      if (hunter) giveIntel(ctx, hunter, { subject: me.id, trait: data.trait, value: char[data.trait], src: 'scanner', title: 'Révélé par le Scanner' });
      ctx.engine.saveState(ctx.session.id, ctx.state);
    },

    notes(ctx, me, data) {
      if (!me || me.role !== 'player') throw new EngineError('Réservé aux joueurs.', 403);
      const text = String(data.text == null ? '' : data.text);
      if (text.length > NOTES_MAX) throw new EngineError('Carnet trop long (' + NOTES_MAX + ' caractères au plus).');
      Q.saveNotes.run(ctx.session.id, me.id, text, Date.now());
      return { ok: true, saved: Date.now() };
    },

    // ── Quêtes ──
    questMove(ctx, me, data) {
      requireAlive(me);
      const { inst, quest, st } = myQuest(ctx, me);
      if (Date.now() > inst.deadline) throw new EngineError('Temps écoulé.', 409);
      if (!['tictactoe', 'decrypt'].includes(quest.kind)) throw new EngineError('Cette quête ne se joue pas ici.', 409);
      const game = minigames[quest.kind];
      try { game.play(st.game, quest.kind === 'tictactoe' ? data.cell : data.code); } catch (err) { throw new EngineError(err.message); }
      Q.saveQuest.run(JSON.stringify(st), null, inst.id);
      if (st.game.over === 'won') resolveQuest(ctx, inst, true);
      else if (st.game.over === 'lost') resolveQuest(ctx, inst, false);
      ctx.engine.saveState(ctx.session.id, ctx.state);
      return { ok: true, over: st.game.over };
    },

    /** Photo envoyée (route dédiée) ou défi libre terminé : sur l'honneur ou au vote d'un autre joueur. */
    questDone(ctx, me) {
      requireAlive(me);
      const { inst, quest, st } = myQuest(ctx, me);
      const now = Date.now();
      if (now > inst.deadline) throw new EngineError('Temps écoulé.', 409);
      if (!['photo', 'free'].includes(quest.kind)) throw new EngineError('Cette quête se joue dans l’app.', 409);
      if (quest.kind === 'photo' && !photos.exists(ctx.session.id, inst.id)) throw new EngineError('Envoie d’abord ta photo.', 409);
      if (st.review) throw new EngineError('Ta quête attend déjà sa validation.', 409);
      st.done = true;
      st.uploaded = quest.kind === 'photo';
      Q.saveQuest.run(JSON.stringify(st), st.uploaded ? photos.fileOf(ctx.session.id, inst.id) : null, inst.id);
      if (quest.validation === 'vote') startReview(ctx, inst, st, now);
      else resolveQuest(ctx, inst, true, { now });
      ctx.engine.saveState(ctx.session.id, ctx.state);
    },

    questVote(ctx, me, data) {
      requireAlive(me);
      const inst = Q.instance.get(Number(data.id), ctx.session.id);
      const st = inst && parse(inst.state_json);
      if (!inst || inst.status !== 'pending' || !st.review || st.review.validator !== me.id) throw new EngineError('Rien à valider.', 409);
      resolveQuest(ctx, inst, data.ok === true, { by: me.id });
      ctx.engine.saveState(ctx.session.id, ctx.state);
    },
  },

  tick(ctx, now) {
    if (ctx.session.status !== 'running') return false;
    const r = rules(ctx);
    const state = ctx.state;
    let changed = false;

    if (ctx.session.planned_end_at && now >= ctx.session.planned_end_at) { finish(ctx, now, 'time'); return true; }

    if (state.nextHintAt && now >= state.nextHintAt) {
      for (const p of alive(ctx)) revealTrue(ctx, p, p.state.target, 1, { src: 'hint' });
      state.nextHintAt = now + r.hintEveryMin * 60_000;
      changed = true;
    }
    if (r.quests && state.nextQuestAt && now >= state.nextQuestAt) {
      assignQuest(ctx, now);
      state.nextQuestAt = now + r.questEveryMin * 60_000;
      changed = true;
    }
    for (const inst of Q.open.all(ctx.session.id)) {
      const st = parse(inst.state_json);
      if (st.review) {
        if (!st.review.validator || now - st.review.at >= REVIEW_SEC * 1000) { resolveQuest(ctx, inst, true, { now }); changed = true; }
      } else if (now > inst.deadline) {
        resolveQuest(ctx, inst, false, { now, status: 'expired' });
        changed = true;
      }
    }
    for (const p of alive(ctx)) {
      if (p.state.reveal && now >= p.state.reveal.deadline) {
        p.state.reveal = null;
        savePlayer(ctx, p);
        const hunter = hunterOf(ctx, p.id);
        if (hunter) revealTrue(ctx, hunter, p.id, 1, { src: 'scanner', allowKnown: true, title: 'Révélé par le Scanner' });
        changed = true;
      }
    }
    const minutes = Number(r.autoConfirmMin) || 0;
    if (minutes) {
      for (const c of (state.claims || []).filter(x => x.status === 'pending' && now - x.at >= minutes * 60_000)) {
        const victim = byId(ctx, c.victim), killer = byId(ctx, c.killer);
        if (!victim || victim.status !== 'alive' || !killer || killer.status !== 'alive') continue;
        removeFromLoop(ctx, victim, { killer, now });
        changed = true;
        if (ctx.finished) return true;
      }
    }
    if (changed) ctx.engine.saveState(ctx.session.id, state);
    return changed;
  },

  onLeave(ctx, player) {
    if (player.role !== 'player') return;
    removeFromLoop(ctx, byId(ctx, player.id), { how: 'left', now: Date.now() });
  },

  // Pour la route des photos.
  photoAccess(ctx, me, questId) {
    const inst = Q.instance.get(Number(questId), ctx.session.id);
    if (!inst || !me) return null;
    const st = parse(inst.state_json);
    const allowed = inst.player_id === me.id || (st.review && st.review.validator === me.id);
    return allowed && photos.exists(ctx.session.id, inst.id) ? photos.fileOf(ctx.session.id, inst.id) : null;
  },
  photoTarget(ctx, me) {
    if (!me || me.status !== 'alive') return null;
    const inst = Q.openOf.get(ctx.session.id, me.id);
    if (!inst) return null;
    const quest = Q.quest.get(inst.quest_id);
    const st = parse(inst.state_json);
    return quest.kind === 'photo' && !st.review && Date.now() <= inst.deadline ? inst.id : null;
  },

  // Exposés pour les tests.
  _rules: rules,
  _assignQuest: assignQuest,
};
