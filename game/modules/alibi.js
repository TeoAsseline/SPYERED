/**
 * game/modules/alibi.js — Alibi : interrogatoires en duos, deux salles simultanées.
 *
 * - Nombre de joueurs pair (6 au moins : 3 duos, pour que les investigateurs viennent d'un autre duo).
 *   L'hôte joue normalement ; au salon il choisit des alibis (titre et thème seulement) ou en génère.
 * - Chaque duo reçoit SON alibi à chaque phase : le duo qui passe en 2e écoute le 1er sans entendre
 *   son propre alibi (c'est voulu : ça brouille la mémoire).
 * - Appariements : phase 1 tirée au hasard ; phase 2 inverse les ordres (qui était 1er passe 2e, face
 *   à un autre duo si possible) : chaque duo passe une fois en 1er et une fois en 2e. Nombre impair de
 *   duos : un duo passe seul, jamais le même deux fois de suite si on peut l'éviter.
 * - Une confrontation : salle 1 = personne 1 de chaque duo + investigateur 1, salle 2 = personnes 2 +
 *   investigateur 2. Les investigateurs saisissent la réponse entendue, voient celle de l'autre salle,
 *   puis valident : cohérent (+1) ou contradiction (0).
 * - Phase 3, duel à l'aveugle : pitch de deux lignes (ou rien), questions d'improvisation pure
 *   posées en alternance aux deux duos.
 *
 * Secret : le texte d'un alibi n'est envoyé qu'aux deux membres du duo, et seulement pendant la
 * lecture. Les questions (et réponses attendues) ne vont qu'aux investigateurs de la confrontation.
 */
'use strict';

const crypto = require('crypto');
const { db } = require('../../db/connection');
const { EngineError } = require('../errors');
const library = require('../../lib/alibis');

const ANSWER_MAX = 300;
const CHAT_MAX = 300;

// ── Outils ─────────────────────────────────────────────────────────
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
const players = ctx => ctx.players.filter(p => p.role === 'player');
const byId = (ctx, id) => ctx.players.find(p => p.id === Number(id));
const maxPhase = config => (config.phase3 === false ? 2 : 3);
const pairKey = (a, b) => (a < b ? a + '-' + b : b + '-' + a);

/**
 * Appariements des 3 phases. duoIds : identifiants des duos.
 * Renvoie { 1: [{ first, second }], 2: [...], 3: [...] } ; second = null pour un duo qui passe seul.
 */
function buildPairings(duoIds) {
  const met = new Set();
  const solo = new Set();

  // Phase 1 : au hasard.
  const order = shuffle(duoIds);
  const p1 = [];
  for (let i = 0; i + 1 < order.length; i += 2) { p1.push({ first: order[i], second: order[i + 1] }); met.add(pairKey(order[i], order[i + 1])); }
  if (order.length % 2) { const last = order[order.length - 1]; p1.push({ first: last, second: null }); solo.add(last); }

  // Phase 2 : les 2es de la phase 1 passent en 1er, face à un ancien 1er qu'ils n'ont pas encore affronté.
  const wasFirst = p1.map(m => m.first);
  const wasSecond = p1.filter(m => m.second).map(m => m.second);
  let best = null;
  for (let attempt = 0; attempt < 300; attempt++) {
    // Recherche au hasard de la combinaison la moins coûteuse (même adversaire, puis même duo seul).
    const firsts = shuffle(wasFirst);
    const seconds = shuffle(wasSecond);
    const pairs = seconds.map((s, i) => ({ first: s, second: firsts[i] }));
    const repeats = pairs.filter(m => met.has(pairKey(m.first, m.second))).length;
    const left = firsts.slice(seconds.length);
    const soloAgain = left.filter(d => solo.has(d)).length;
    const cost = repeats * 10 + soloAgain;
    if (!best || cost < best.cost) best = { cost, pairs, left };
    if (cost === 0) break;
  }
  const p2 = [...best.pairs, ...best.left.map(d => ({ first: d, second: null }))];
  for (const m of p2) { if (m.second) met.add(pairKey(m.first, m.second)); else solo.add(m.first); }

  // Phase 3 : de nouveaux adversaires si possible.
  let best3 = null;
  for (let attempt = 0; attempt < 300; attempt++) {
    const o = shuffle(duoIds);
    const pairs = [];
    for (let i = 0; i + 1 < o.length; i += 2) pairs.push({ first: o[i], second: o[i + 1] });
    const left = o.length % 2 ? [o[o.length - 1]] : [];
    const cost = pairs.filter(m => met.has(pairKey(m.first, m.second))).length * 10 + left.filter(d => solo.has(d)).length;
    if (!best3 || cost < best3.cost) best3 = { cost, pairs, left };
    if (cost === 0) break;
  }
  const p3 = [...best3.pairs, ...best3.left.map(d => ({ first: d, second: null }))];
  return { 1: p1, 2: p2, 3: p3 };
}

/** Deux investigateurs hors des duos concernés, les moins sollicités d'abord. */
function pickInvestigators(match, duos, invCount, exclude = []) {
  const busy = new Set([match.first, match.second].filter(Boolean));
  const pool = duos.filter(d => !busy.has(d.id)).flatMap(d => [d.p1, d.p2]).filter(p => !exclude.includes(p));
  const ranked = shuffle(pool).sort((a, b) => (invCount[a] || 0) - (invCount[b] || 0));
  return ranked.slice(0, 2);
}

/** Questions d'un duo pour une phase, depuis son alibi. */
function questionsFor(alibiId, phase, config) {
  const n = Number(config.questionsPerPhase) || 10;
  if (!alibiId) return Array.from({ length: n }, () => ({ text: '', expected: '', kind: 'improvised', free: true }));
  const all = library.questions(alibiId).map(q => ({ text: q.question, expected: q.expected_answer, kind: q.kind, free: false }));
  if (phase === 3) return all.filter(q => q.kind === 'improvised').slice(0, n).concat(all.filter(q => q.kind !== 'improvised')).slice(0, n);
  const wantPrepared = Math.min(n, Number(phase === 1 ? config.phase1Prepared : config.phase2Prepared) || 0);
  const prepared = all.filter(q => q.kind === 'prepared');
  const improvised = all.filter(q => q.kind === 'improvised');
  const takeP = Math.min(wantPrepared, prepared.length);
  const takeI = Math.min(n - takeP, improvised.length);
  const picked = [...prepared.slice(0, takeP), ...improvised.slice(0, takeI)];
  // Pas assez d'un type : on complète avec l'autre.
  for (const q of [...prepared.slice(takeP), ...improvised.slice(takeI)]) { if (picked.length >= n) break; picked.push(q); }
  return picked;
}

function buildQueue(match, phase, state, config) {
  const qs = duo => questionsFor((state.alibis[duo] || {})[phase] || null, phase, config).map(q => ({ duo, ...q, a1: '', a2: '', verdict: null }));
  const a = qs(match.first);
  const b = match.second ? qs(match.second) : [];
  if (phase !== 3) return [...a, ...b];
  const out = [];                                       // phase 3 : alternance question par question
  for (let i = 0; i < Math.max(a.length, b.length); i++) { if (a[i]) out.push(a[i]); if (b[i]) out.push(b[i]); }
  return out;
}

function current(state) {
  const list = (state.matches || {})[state.phase] || [];
  return state.step === 'slot' ? list[state.slot] || null : null;
}

/** Alibis retenus : d'abord ceux choisis par l'hôte, puis complétés (jamais joués d'abord). */
function pool(ctx) {
  const usable = library.usableFor(ctx.session.host_user_id, ctx.players.map(p => p.user_id));
  const byIdMap = new Map(usable.map(a => [a.id, a]));
  const picked = (ctx.state.picked || []).map(id => byIdMap.get(id)).filter(Boolean);
  const fill = kind => {
    const chosen = picked.filter(a => a.kind === kind);
    const rest = shuffle(usable.filter(a => a.kind === kind && !chosen.includes(a))).sort((a, b) => Number(a.played) - Number(b.played));
    return [...chosen, ...rest];
  };
  return { full: fill('full'), blind: fill('blind') };
}

function isHost(ctx, me) { return ctx.session.host_user_id === me.user_id; }
function requireHost(ctx, me) { if (!isHost(ctx, me)) throw new EngineError('Seul l’hôte fait avancer la partie.', 403); }
function invRoom(match, me) { return match && (match.inv1 === me.id ? 1 : match.inv2 === me.id ? 2 : 0); }

/** Salle tenue par ce joueur ; l'hôte reprend une salle restée sans investigateur. */
function roomOf(ctx, match, me) {
  const r = invRoom(match, me);
  if (r || !match || !isHost(ctx, me)) return r;
  // Jamais si l'hôte est lui-même interrogé dans cette confrontation (il verrait les questions).
  const suspect = ctx.state.duos.some(d => (d.id === match.first || d.id === match.second) && (d.p1 === me.id || d.p2 === me.id));
  if (suspect) return 0;
  return !match.inv1 ? 1 : !match.inv2 ? 2 : 0;
}

function save(ctx) { ctx.engine.saveState(ctx.session.id, ctx.state); }

/** Passe à la confrontation suivante, à la phase suivante, ou termine. */
function nextSlot(ctx) {
  const { state, config } = ctx;
  const list = state.matches[state.phase];
  if (state.slot + 1 < list.length) {
    state.slot += 1;
    notifyMatch(ctx, list[state.slot]);
    return;
  }
  if (state.phase < maxPhase(config)) {
    state.phase += 1;
    state.step = 'briefing';
    state.slot = 0;
    state.readingEndsAt = null;
    for (const p of players(ctx)) ctx.engine.notify(p.user_id, ctx.session.id, { kind: 'info', title: 'Phase ' + state.phase,
      body: state.phase === 3 ? 'Duel à l’aveugle : préparez-vous à improviser.' : 'Nouvel alibi : la lecture commence quand l’hôte la lance.' });
    return;
  }
  finish(ctx);
}

function notifyMatch(ctx, m) {
  for (const pid of [m.inv1, m.inv2].filter(Boolean)) {
    ctx.engine.notify(byId(ctx, pid).user_id, ctx.session.id, { kind: 'info', title: 'Tu es investigateur',
      body: 'Salle ' + (pid === m.inv1 ? 1 : 2) + ' : prends ta console et rejoins la salle.', data: { url: '/partie/' + ctx.session.code } });
  }
  for (const d of ctx.state.duos.filter(x => x.id === m.first || x.id === m.second)) {
    for (const [pid, room] of [[d.p1, 1], [d.p2, 2]]) {
      ctx.engine.notify(byId(ctx, pid).user_id, ctx.session.id, { kind: 'info', title: 'À vous d’être interrogés',
        body: 'Duo ' + d.id + (d.id === m.first ? ', en 1er' : ', en 2e') + ' : rejoins la salle ' + room + '.', data: { url: '/partie/' + ctx.session.code } });
    }
  }
}

function finish(ctx) {
  const { state, engine, session } = ctx;
  const totals = state.duos.map(d => ({ id: d.id, total: (state.scores[d.id] || []).reduce((a, b) => a + b, 0) }))
    .sort((a, b) => b.total - a.total);
  let rank = 0, prev = null;
  totals.forEach((t, i) => { if (t.total !== prev) { rank = i + 1; prev = t.total; } t.rank = rank; });
  const upd = db.prepare('UPDATE session_players SET final_rank = ?, score = ? WHERE id = ?');
  for (const t of totals) {
    const d = state.duos.find(x => x.id === t.id);
    upd.run(t.rank, t.total, d.p1);
    upd.run(t.rank, t.total, d.p2);
  }
  state.step = 'done';
  save(ctx);
  engine.finish(session.id, { ranking: totals });
}

// ── Module ─────────────────────────────────────────────────────────
module.exports = {
  validateStart(ctx) {
    const n = players(ctx).length;
    if (n % 2) return 'Il faut un nombre pair de joueurs pour former les duos (vous êtes ' + n + ').';
    if (n < 6) return 'Il faut au moins 6 joueurs : 3 duos, pour que les investigateurs viennent d’un autre duo.';
    const need = (n / 2) * 2;
    const available = pool(ctx).full.length;
    if (available < need) {
      return 'Il manque ' + (need - available) + ' alibi(s) complet(s) (' + need + ' nécessaires : un par duo et par phase). '
        + 'Génère-en avec l’IA ou crée-les dans l’atelier.';
    }
    return null;
  },

  start(ctx) {
    const { config, engine, session } = ctx;
    const chosen = pool(ctx);
    const order = shuffle(players(ctx));
    const duos = [];
    for (let i = 0; i < order.length; i += 2) duos.push({ id: duos.length + 1, p1: order[i].id, p2: order[i + 1].id });
    const D = duos.length;

    const alibis = {};
    duos.forEach((d, i) => {
      alibis[d.id] = { 1: chosen.full[i].id, 2: chosen.full[D + i].id,
        3: maxPhase(config) === 3 && chosen.blind.length ? chosen.blind[i % chosen.blind.length].id : null };
    });

    const state = { picked: ctx.state.picked || [], duos, alibis, phase: 1, step: 'briefing', slot: 0, readingEndsAt: null,
      scores: Object.fromEntries(duos.map(d => [d.id, [0, 0, 0]])), invCount: {}, matches: {} };
    const pairings = buildPairings(duos.map(d => d.id));
    for (let phase = 1; phase <= maxPhase(config); phase++) {
      state.matches[phase] = pairings[phase].map(m => {
        const [inv1, inv2] = pickInvestigators(m, duos, state.invCount);
        for (const p of [inv1, inv2]) if (p) state.invCount[p] = (state.invCount[p] || 0) + 1;
        const match = { first: m.first, second: m.second, inv1: inv1 || null, inv2: inv2 || null, status: 'ready', cursor: 0, chat: [] };
        match.queue = buildQueue(match, phase, state, config);
        return match;
      });
    }
    ctx.state = state;
    save(ctx);
    // « Déjà joué » : tout le monde entend tous les alibis de la partie.
    const used = Object.values(alibis).flatMap(a => [a[1], a[2], a[3]]).filter(Boolean);
    library.markPlayed(ctx.players.map(p => p.user_id), [...new Set(used)], session.id);
    for (const d of duos) {
      const [a, b] = [byId(ctx, d.p1), byId(ctx, d.p2)];
      engine.notify(a.user_id, session.id, { kind: 'info', title: 'Ton duo : Duo ' + d.id, body: 'Tu fais équipe avec ' + b.display_name + '.' });
      engine.notify(b.user_id, session.id, { kind: 'info', title: 'Ton duo : Duo ' + d.id, body: 'Tu fais équipe avec ' + a.display_name + '.' });
    }
  },

  lobbyView(ctx, me) {
    const host = isHost(ctx, me);
    const base = { picked: ctx.state.picked || [], perDuo: maxPhase(ctx.config) === 3 ? 3 : 2, phase3: maxPhase(ctx.config) === 3,
      aiAlibis: ctx.config.aiAlibis !== false, readingSec: ctx.config.readingSec, questionsPerPhase: ctx.config.questionsPerPhase };
    if (!host) return { ...base, host: false };
    // L'hôte voit la bibliothèque : titre et thème seulement, avec « Déjà joué ».
    return { ...base, host: true, library: library.usableFor(ctx.session.host_user_id, ctx.players.map(p => p.user_id)) };
  },

  viewFor(ctx, me, now = Date.now()) {
    const { state, config, session } = ctx;
    if (!state.duos) return { recap: null };                       // annulée avant le lancement
    const myDuo = (state.duos || []).find(d => d.p1 === me.id || d.p2 === me.id) || null;
    const title = id => { const a = id && library.get(id); return a ? { id: a.id, title: a.title, theme: a.theme, isPublic: a.visibility === 'public' } : null; };
    const base = {
      phase: state.phase, maxPhase: maxPhase(config), step: state.step, slot: state.slot, isHost: isHost(ctx, me),
      duos: state.duos, scores: state.scores, myDuo: myDuo && myDuo.id, myPerson: myDuo ? (myDuo.p1 === me.id ? 1 : 2) : null,
      readingEndsAt: state.readingEndsAt, answerSec: config.answerSec,
      matches: ((state.matches || {})[state.phase] || []).map(m => ({ first: m.first, second: m.second, inv1: m.inv1, inv2: m.inv2,
        status: m.status, done: m.queue.filter(q => q.verdict).length, total: m.queue.length })),
    };

    if (session.status === 'finished' || session.status === 'cancelled') {
      return { ...base, recap: { duos: state.duos.map(d => ({ id: d.id, scores: state.scores[d.id],
        alibis: [1, 2, 3].map(p => title((state.alibis[d.id] || {})[p])) })) } };
    }

    // Lecture : son propre alibi, et seulement pendant le temps de lecture.
    if (state.step === 'reading' && myDuo && now < (state.readingEndsAt || 0)) {
      const id = (state.alibis[myDuo.id] || {})[state.phase];
      const a = id && library.get(id);
      if (a && (state.phase < 3 || config.phase3Pitch !== false)) base.reading = { title: a.title, theme: a.theme, story: a.story, kind: a.kind };
    }
    if (myDuo && state.phase < 3) base.myAlibiTitle = title((state.alibis[myDuo.id] || {})[state.phase]);

    const m = current(state);
    if (!m) return base;
    const room = roomOf(ctx, m, me);
    if (room) {
      const other = room === 1 ? 'a2' : 'a1';
      const mine = room === 1 ? 'a1' : 'a2';
      base.console = {
        room, status: m.status, cursor: m.cursor, chat: m.chat.slice(-60),
        questions: m.status === 'questioning' ? m.queue.slice(0, m.cursor + 1).map((q, i) => {
          const both = !!(q.a1 && q.a2);
          return { index: i, duo: q.duo, text: q.text, expected: q.expected, kind: q.kind, free: q.free, verdict: q.verdict,
            mine: q[mine], other: both || q.verdict ? q[other] : null, otherAnswered: !!q[other] };
        }) : [],
      };
    } else if (myDuo && (m.first === myDuo.id || m.second === myDuo.id)) {
      const q = m.queue[m.cursor];
      base.suspect = { room: base.myPerson, status: m.status, onTurn: q ? q.duo === myDuo.id : false, position: m.cursor + 1, total: m.queue.length,
        order: m.first === myDuo.id ? 1 : 2 };
    }
    return base;
  },

  actions: {
    /** Au salon, l'hôte choisit les alibis (identifiants de la bibliothèque utilisable). */
    pickAlibis: {
      when: ['lobby'],
      run(ctx, me, data) {
        requireHost(ctx, me);
        const ids = Array.isArray(data.ids) ? [...new Set(data.ids.map(Number).filter(Number.isInteger))].slice(0, 60) : [];
        const usable = new Set(library.usableFor(ctx.session.host_user_id, []).map(a => a.id));
        const bad = ids.filter(id => !usable.has(id));
        if (bad.length) throw new EngineError('Alibi introuvable ou privé.', 400);
        ctx.state.picked = ids;
        save(ctx);
        return { ok: true, picked: ids };
      },
    },

    /** L'hôte lance la lecture, ou passe directement aux interrogatoires. */
    advance(ctx, me) {
      requireHost(ctx, me);
      const { state, config } = ctx;
      if (state.step === 'briefing') {
        const pitch = state.phase < 3 || (config.phase3Pitch !== false && Object.values(state.alibis).some(a => a[3]));
        if (pitch) {
          state.step = 'reading';
          state.readingEndsAt = Date.now() + (Number(config.readingSec) || 120) * 1000;
        } else {
          state.step = 'slot';
          notifyMatch(ctx, state.matches[state.phase][0]);
        }
      } else if (state.step === 'reading') {
        state.step = 'slot';
        state.readingEndsAt = null;
        notifyMatch(ctx, state.matches[state.phase][0]);
      } else {
        throw new EngineError('Rien à faire avancer : les investigateurs mènent l’interrogatoire.', 409);
      }
      save(ctx);
    },

    /** Un investigateur (ou l'hôte) ouvre l'interrogatoire quand tout le monde est en place. */
    begin(ctx, me) {
      const m = current(ctx.state);
      if (!m || m.status !== 'ready') throw new EngineError('Aucun interrogatoire à ouvrir.', 409);
      if (!roomOf(ctx, m, me) && !isHost(ctx, me)) throw new EngineError('Réservé aux investigateurs.', 403);
      m.status = 'questioning';
      save(ctx);
    },

    /** Question libre (phase 3 sans pitch en base) : l'investigateur l'écrit avant de la poser. */
    question(ctx, me, data) {
      const m = current(ctx.state);
      if (!m || m.status !== 'questioning' || !roomOf(ctx, m, me)) throw new EngineError('Réservé aux investigateurs.', 403);
      const q = m.queue[m.cursor];
      if (!q.free) throw new EngineError('Cette question est déjà écrite.', 409);
      const text = String(data.text || '').trim().replace(/\s+/g, ' ').slice(0, 200);
      if (text.length < 3) throw new EngineError('Écris la question.');
      q.text = text;
      save(ctx);
    },

    /** L'investigateur saisit la réponse entendue dans sa salle. */
    answer(ctx, me, data) {
      const m = current(ctx.state);
      const room = roomOf(ctx, m, me);
      if (!m || m.status !== 'questioning' || !room) throw new EngineError('Réservé aux investigateurs de l’interrogatoire en cours.', 403);
      const q = m.queue[m.cursor];
      if (q.free && !q.text) throw new EngineError('Écris d’abord la question.', 409);
      const text = String(data.text || '').trim().replace(/\s+/g, ' ');
      if (!text) throw new EngineError('Saisis la réponse du suspect.');
      if (text.length > ANSWER_MAX) throw new EngineError('Réponse trop longue (' + ANSWER_MAX + ' caractères au plus).');
      q[room === 1 ? 'a1' : 'a2'] = text;
      save(ctx);
    },

    /** Les deux réponses sont là : cohérent (+1) ou contradiction (0). */
    verdict(ctx, me, data) {
      const { state } = ctx;
      const m = current(state);
      if (!m || m.status !== 'questioning' || !roomOf(ctx, m, me)) throw new EngineError('Réservé aux investigateurs de l’interrogatoire en cours.', 403);
      const q = m.queue[m.cursor];
      if (!q.a1 || !q.a2) throw new EngineError('Il faut les réponses des deux salles avant de trancher.', 409);
      if (data.value !== 'coherent' && data.value !== 'contradiction') throw new EngineError('Verdict invalide.');
      q.verdict = data.value;
      if (q.verdict === 'coherent') state.scores[q.duo][state.phase - 1] += 1;
      m.cursor += 1;
      if (m.cursor >= m.queue.length) {
        m.status = 'done';
        nextSlot(ctx);
      }
      save(ctx);
      return { ok: true };
    },

    /** Chat partagé entre les deux investigateurs. */
    chat(ctx, me, data) {
      const m = current(ctx.state);
      if (!m || !roomOf(ctx, m, me)) throw new EngineError('Réservé aux investigateurs de l’interrogatoire en cours.', 403);
      const text = String(data.text || '').trim().replace(/\s+/g, ' ');
      if (!text) throw new EngineError('Message vide.');
      if (text.length > CHAT_MAX) throw new EngineError('Message trop long.');
      m.chat = [...m.chat, { by: me.id, text, at: Date.now() }].slice(-100);
      save(ctx);
    },
  },

  /** Fin de la lecture : les textes disparaissent, place aux interrogatoires. */
  tick(ctx, now) {
    const { state } = ctx;
    if (state.step !== 'reading' || !state.readingEndsAt || now < state.readingEndsAt) return false;
    state.step = 'slot';
    state.readingEndsAt = null;
    notifyMatch(ctx, state.matches[state.phase][0]);
    save(ctx);
    return true;
  },

  /** Un investigateur part : on le remplace dans les confrontations à venir. */
  onLeave(ctx, player) {
    const { state } = ctx;
    if (!state.matches) return;
    const gone = new Set(ctx.players.filter(p => p.status === 'left').map(p => p.id));
    for (let phase = state.phase; phase <= maxPhase(ctx.config); phase++) {
      state.matches[phase].forEach((m, i) => {
        if (m.status === 'done' || (phase === state.phase && i < state.slot)) return;
        for (const key of ['inv1', 'inv2']) {
          if (m[key] !== player.id) continue;
          const [rep] = pickInvestigators(m, state.duos, state.invCount, [...gone, m.inv1, m.inv2]);
          m[key] = rep || null;
          if (rep) state.invCount[rep] = (state.invCount[rep] || 0) + 1;
        }
      });
    }
    save(ctx);
  },

  // Exposés pour les tests.
  _buildPairings: buildPairings,
  _questionsFor: questionsFor,
};
