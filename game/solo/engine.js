/**
 * game/solo/engine.js — Dossier Croisé en solo (V1), découplé du moteur multijoueur.
 *
 * Déroulé d'une enquête (solo_runs, une seule en cours par compte) :
 *   1. Enquête : le dossier recherché (5 critères) est connu ; les fiches des 6 suspects sont cachées.
 *      1 action = révéler 1 critère d'1 suspect. Les mini-défis (morpion, décryptage) rapportent des actions.
 *   2. Accusation : à tort → 1 point de couverture en moins ; juste → duel.
 *   3. Duel : à chaque échange, une réponse parmi celles proposées avant la fin du chrono. Une mauvaise réponse
 *      ou un temps écoulé coûte 1 point de couverture. Majorité de bonnes réponses : le suspect lâche le mot
 *      piège (gagné) ; sinon il s'échappe.
 *   Perdu aussi si la couverture tombe à 0 (« démasqué ») ou si le compte à rebours global expire (« fuite »).
 *
 * Secret : le client ne reçoit jamais le coupable, le mot piège, ni quelle réponse est la bonne avant la fin.
 * Les délais sont vérifiés à chaque requête (settle) : rien ne tourne en tâche de fond.
 * Règles : RULES.solo de db/catalog.js (copiées dans la partie au lancement).
 */
'use strict';

const crypto = require('crypto');
const { db } = require('../../db/connection');
const { defaultsOf } = require('../../db/catalog');
const { TRAITS, TRAIT_LABELS } = require('../../lib/packs');
const minigames = require('../minigames');
const soloCase = require('./case');

const CHALLENGE_SEC = 180;       // durée d'un mini-défi
const CHALLENGE_REWARD = 2;      // actions gagnées
const MAX_CHALLENGES = 5;        // par enquête
const DAILY_BONUS = 150;
const DIFFICULTIES = {
  recrue: { label: 'Recrue', timerDelta: 3, actionsDelta: 2, coverDelta: 1, mult: 0.8 },
  agent:  { label: 'Agent',  timerDelta: 0, actionsDelta: 0, coverDelta: 0, mult: 1 },
  maitre: { label: 'Maître', timerDelta: -3, actionsDelta: -2, coverDelta: -1, mult: 1.4 },
};

function dailyCaseId(now = Date.now()) {
  const sys = db.prepare("SELECT id FROM solo_cases WHERE source = 'system' ORDER BY id").all();
  if (!sys.length) return null;
  const day = Math.floor(now / 86_400_000);
  return sys[day % sys.length].id;
}

function dailyLeaderboard(now = Date.now()) {
  const caseId = dailyCaseId(now);
  if (!caseId) return { caseId: null, top: [] };
  const dayStart = Math.floor(now / 86_400_000) * 86_400_000;
  const top = db.prepare(`
    SELECT u.display_name AS name, MAX(r.score) AS score
    FROM solo_runs r
    JOIN users u ON u.id = r.user_id
    WHERE r.case_id = ? AND r.status = 'won' AND r.ended_at >= ? AND u.disabled_at IS NULL
    GROUP BY r.user_id
    ORDER BY score DESC, MIN(r.ended_at) ASC
    LIMIT 10
  `).all(caseId, dayStart);
  return { caseId, top };
}

function streak(userId, now = Date.now()) {
  const days = db.prepare(`
    SELECT DISTINCT CAST(ended_at / 86400000 AS INTEGER) AS d
    FROM solo_runs
    WHERE user_id = ? AND status = 'won' AND ended_at IS NOT NULL
    ORDER BY d DESC
    LIMIT 60
  `).all(userId).map(r => r.d);
  if (!days.length) return 0;
  const today = Math.floor(now / 86_400_000);
  if (days[0] < today - 1) return 0;
  let count = 0;
  let expected = days[0];
  for (const d of days) {
    if (d !== expected) break;
    count++;
    expected--;
  }
  return count;
}

class SoloError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const Q = {
  type: db.prepare("SELECT enabled, config_json FROM game_types WHERE code = 'solo'"),
  case: db.prepare('SELECT * FROM solo_cases WHERE id = ?'),
  cases: db.prepare(`SELECT c.id, c.title, c.theme, c.source, c.created_by,
      (SELECT COUNT(*) FROM solo_runs r WHERE r.case_id = c.id AND r.user_id = @uid AND r.status != 'running') AS played,
      (SELECT MAX(score) FROM solo_runs r WHERE r.case_id = c.id AND r.user_id = @uid AND r.status = 'won') AS best,
      (SELECT json_extract(r.state_json, '$.difficulty') FROM solo_runs r
       WHERE r.case_id = c.id AND r.user_id = @uid AND r.status = 'won' ORDER BY r.score DESC LIMIT 1) AS best_diff
    FROM solo_cases c WHERE c.source = 'system' OR c.created_by = @uid ORDER BY c.source = 'system' DESC, c.id DESC LIMIT 100`),
  insertCase: db.prepare(`INSERT INTO solo_cases (title, theme, schema_version, case_json, source, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`),
  current: db.prepare("SELECT * FROM solo_runs WHERE user_id = ? AND status = 'running' ORDER BY id DESC LIMIT 1"),
  run: db.prepare('SELECT * FROM solo_runs WHERE id = ?'),
  insertRun: db.prepare(`INSERT INTO solo_runs (user_id, case_id, status, time_limit_sec, cover_left, actions_left, state_json, started_at)
    VALUES (?, ?, 'running', ?, ?, ?, ?, ?)`),
  save: db.prepare('UPDATE solo_runs SET cover_left = ?, actions_left = ?, state_json = ? WHERE id = ?'),
  end: db.prepare("UPDATE solo_runs SET status = ?, result = ?, score = ?, cover_left = ?, actions_left = ?, state_json = ?, ended_at = ? WHERE id = ? AND status = 'running'"),
};

const parse = j => { try { return JSON.parse(j || '{}'); } catch (_) { return {}; } };
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

function rules() {
  const t = Q.type.get();
  return { enabled: !!(t && t.enabled), ...defaultsOf('solo'), ...parse(t && t.config_json) };
}

// ── Enquêtes ──────────────────────────────────────────────────────
function listCases(userId) {
  const dailyId = dailyCaseId();
  return Q.cases.all({ uid: userId }).map(c => ({ id: c.id, title: c.title, theme: c.theme, source: c.source,
    mine: c.created_by === userId, played: c.played > 0, best: c.best, bestDiff: c.best_diff || null, daily: c.id === dailyId }));
}

function saveCase(data, { source = 'ai', userId = null } = {}) {
  const { title, theme, ...body } = data;
  return Q.insertCase.run(title, theme, soloCase.SCHEMA_VERSION, JSON.stringify(body), source, userId, Date.now()).lastInsertRowid;
}

function loadCase(row) {
  const body = parse(row.case_json);
  return { id: row.id, title: row.title, theme: row.theme, ...body };
}

// ── Partie ────────────────────────────────────────────────────────
/** Nouvelle enquête : la précédente encore en cours est abandonnée. */
function start(userId, caseId, now = Date.now(), difficulty = 'agent') {
  const r = rules();
  if (!r.enabled) throw new SoloError('Le mode solo est fermé pour le moment.', 403);
  const row = Q.case.get(Number(caseId));
  if (!row || (row.source !== 'system' && row.created_by !== userId)) throw new SoloError('Enquête introuvable.', 404);
  const diffKey = Object.prototype.hasOwnProperty.call(DIFFICULTIES, difficulty) ? difficulty : 'agent';
  const d = DIFFICULTIES[diffKey];
  const timerMin = Math.max(5, r.timerMin + d.timerDelta);
  const maxErrors = Math.max(1, r.maxErrors + d.coverDelta);
  const actions = Math.max(3, r.actions + d.actionsDelta);
  const isDaily = row.id === dailyCaseId(now);
  return db.transaction(() => {
    const cur = Q.current.get(userId);
    if (cur) Q.end.run('abandoned', 'abandoned', 0, cur.cover_left, cur.actions_left, cur.state_json, now, cur.id);
    const state = { rules: { timerMin, maxErrors, actions, challenges: !!r.challenges,
      duelReplies: r.duelReplies, replySec: r.replySec }, difficulty: diffKey, difficultyMult: d.mult, daily: isDaily,
      revealed: {}, accused: [], phase: 'investigate', challenge: null, challenges: 0, duel: null, log: [] };
    const id = Q.insertRun.run(userId, row.id, timerMin * 60, maxErrors, actions, JSON.stringify(state), now).lastInsertRowid;
    return Q.run.get(id);
  })();
}

/** Contexte de travail d'une partie : ligne, enquête, état, valeurs modifiables. */
function ctxOf(run) {
  return { run, kase: loadCase(Q.case.get(run.case_id)), state: parse(run.state_json), cover: run.cover_left, actions: run.actions_left };
}
const endsAt = ctx => ctx.run.started_at + ctx.run.time_limit_sec * 1000;
const log = (ctx, text, now) => { ctx.state.log = [...ctx.state.log, { at: now, text }].slice(-40); };

function persist(ctx) { Q.save.run(ctx.cover, ctx.actions, JSON.stringify(ctx.state), ctx.run.id); }

function finish(ctx, status, result, now) {
  let score = 0;
  if (status === 'won') {
    const secLeft = Math.max(0, Math.round((endsAt(ctx) - now) / 1000));
    const base = 500 + secLeft + ctx.actions * 25 + ctx.cover * 100 + (ctx.state.duel ? ctx.state.duel.good * 50 : 0);
    score = Math.round(base * (ctx.state.difficultyMult || 1)) + (ctx.state.daily ? DAILY_BONUS : 0);
  }
  ctx.state.phase = 'over';
  ctx.state.challenge = null;
  Q.end.run(status, result, score, ctx.cover, ctx.actions, JSON.stringify(ctx.state), now, ctx.run.id);
  ctx.run = Q.run.get(ctx.run.id);
}

/** Perd un point de couverture ; true si l'agent est démasqué (partie perdue). */
function hit(ctx, why, now) {
  ctx.cover -= 1;
  log(ctx, why + ' Couverture : ' + Math.max(0, ctx.cover) + '/' + ctx.state.rules.maxErrors + '.', now);
  if (ctx.cover <= 0) { finish(ctx, 'lost', 'exposed', now); return true; }
  return false;
}

function duelSize(ctx) { return Math.min(ctx.state.rules.duelReplies, ctx.kase.duel.length); }

function openExchange(ctx, now) {
  const d = ctx.state.duel;
  const ex = ctx.kase.duel[d.step];
  d.order = shuffle(ex.replies.map((_, k) => k));
  d.deadline = now + ctx.state.rules.replySec * 1000;
}

/** Fin du duel : majorité de bonnes réponses → le suspect lâche le mot piège. */
function closeDuelIfDone(ctx, now) {
  const d = ctx.state.duel;
  if (d.step < duelSize(ctx)) { openExchange(ctx, now); return; }
  if (d.good * 2 > duelSize(ctx)) { log(ctx, 'Le suspect lâche le mot piège.', now); finish(ctx, 'won', 'caught', now); }
  else { log(ctx, 'Le suspect a flairé le piège et s’échappe.', now); finish(ctx, 'lost', 'escaped', now); }
}

/** Applique les délais échus (compte à rebours global, répliques, mini-défi). */
function settle(ctx, now = Date.now()) {
  if (ctx.run.status !== 'running') return;
  if (now >= endsAt(ctx)) { log(ctx, 'Le réseau a pris la fuite.', now); finish(ctx, 'lost', 'timeout', now); return; }
  const c = ctx.state.challenge;
  if (c && now > c.deadline && !c.game.over) { log(ctx, 'Mini-défi : temps écoulé.', now); ctx.state.challenge = null; }
  const d = ctx.state.duel;
  while (ctx.run.status === 'running' && ctx.state.phase === 'duel' && now > d.deadline) {
    const lost = hit(ctx, 'Trop lent : le suspect se méfie.', d.deadline);
    if (lost) return;
    d.step += 1;
    closeDuelIfDone(ctx, d.deadline);
  }
  if (ctx.run.status === 'running') persist(ctx);
}

const ACTIONS = {
  reveal(ctx, data, now) {
    if (ctx.state.phase !== 'investigate') throw new SoloError('L’enquête est terminée : place au duel.', 409);
    const i = Number(data.suspect);
    if (!Number.isInteger(i) || i < 0 || i >= ctx.kase.suspects.length) throw new SoloError('Suspect inconnu.');
    if (!TRAITS.includes(data.trait)) throw new SoloError('Critère inconnu.');
    const known = ctx.state.revealed[i] || [];
    if (known.includes(data.trait)) throw new SoloError('Ce critère est déjà révélé.', 409);
    if (ctx.actions <= 0) throw new SoloError('Plus d’actions : relève un mini-défi pour en gagner.', 409);
    ctx.actions -= 1;
    ctx.state.revealed[i] = [...known, data.trait];
    persist(ctx);
  },

  challenge(ctx, data, now) {
    if (!ctx.state.rules.challenges) throw new SoloError('Les mini-défis sont désactivés.', 409);
    if (ctx.state.phase !== 'investigate') throw new SoloError('Plus de mini-défi pendant le duel.', 409);
    if (ctx.state.challenge) throw new SoloError('Un mini-défi est déjà en cours.', 409);
    if (ctx.state.challenges >= MAX_CHALLENGES) throw new SoloError('Plus de mini-défi disponible pour cette enquête.', 409);
    const kind = data.kind === 'decrypt' ? 'decrypt' : 'tictactoe';
    const game = kind === 'decrypt' ? minigames.decrypt.create({ length: 4, attempts: 8 }) : minigames.tictactoe.create({ difficulty: 'normal' });
    ctx.state.challenge = { kind, game, deadline: now + CHALLENGE_SEC * 1000 };
    ctx.state.challenges += 1;
    persist(ctx);
  },

  move(ctx, data, now) {
    const c = ctx.state.challenge;
    if (!c) throw new SoloError('Aucun mini-défi en cours.', 409);
    try { minigames[c.kind].play(c.game, c.kind === 'decrypt' ? data.code : data.cell); } catch (err) { throw new SoloError(err.message); }
    if (c.game.over === 'won') {
      ctx.actions += CHALLENGE_REWARD;
      log(ctx, 'Mini-défi réussi : +' + CHALLENGE_REWARD + ' actions.', now);
      ctx.state.challenge = { ...c, done: true };
    } else if (c.game.over === 'lost') {
      log(ctx, 'Mini-défi perdu.', now);
      ctx.state.challenge = { ...c, done: true };
    }
    persist(ctx);
  },

  /** Ferme l'écran d'un mini-défi terminé. */
  dismiss(ctx) {
    if (ctx.state.challenge && (ctx.state.challenge.done || ctx.state.challenge.game.over)) ctx.state.challenge = null;
    persist(ctx);
  },

  accuse(ctx, data, now) {
    if (ctx.state.phase !== 'investigate') throw new SoloError('Le suspect est déjà confondu.', 409);
    if (ctx.state.challenge && !ctx.state.challenge.done) throw new SoloError('Termine d’abord ton mini-défi.', 409);
    const i = Number(data.suspect);
    if (!Number.isInteger(i) || i < 0 || i >= ctx.kase.suspects.length) throw new SoloError('Suspect inconnu.');
    if (ctx.state.accused.includes(i)) throw new SoloError('Tu l’as déjà accusé à tort.', 409);
    if (i !== ctx.kase.culprit) {
      ctx.state.accused.push(i);
      if (hit(ctx, ctx.kase.suspects[i].code_name + ' n’est pas le bon : ta couverture se fissure.', now)) return { correct: false };
      persist(ctx);
      return { correct: false };
    }
    ctx.state.phase = 'duel';
    ctx.state.challenge = null;
    ctx.state.duel = { step: 0, good: 0, answers: [] };
    log(ctx, 'Suspect confondu : le duel commence.', now);
    openExchange(ctx, now);
    persist(ctx);
    return { correct: true };
  },

  reply(ctx, data, now) {
    if (ctx.state.phase !== 'duel') throw new SoloError('Pas de duel en cours.', 409);
    const d = ctx.state.duel;
    const k = Number(data.choice);
    if (!d.order.includes(k)) throw new SoloError('Réponse inconnue.');
    const good = ctx.kase.duel[d.step].replies[k].good;
    d.answers.push({ step: d.step, choice: k, good });
    if (good) { d.good += 1; log(ctx, 'Réplique juste : le suspect se détend.', now); }
    else if (hit(ctx, 'Réplique maladroite : le suspect se méfie.', now)) return { good };
    d.step += 1;
    closeDuelIfDone(ctx, now);
    if (ctx.run.status === 'running') persist(ctx);
    return { good };
  },

  abandon(ctx, _data, now) {
    log(ctx, 'Enquête abandonnée.', now);
    finish(ctx, 'abandoned', 'abandoned', now);
  },
};

/** Action du joueur sur sa partie en cours ; renvoie { result, view }. */
function act(userId, name, data = {}, now = Date.now()) {
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) throw new SoloError('Action inconnue.');
  return db.transaction(() => {
    const run = Q.current.get(userId);
    if (!run) throw new SoloError('Aucune enquête en cours.', 409);
    const ctx = ctxOf(run);
    settle(ctx, now);
    if (ctx.run.status !== 'running') return { result: { over: true }, view: viewOf(ctx, now) };
    const result = ACTIONS[name](ctx, data && typeof data === 'object' ? data : {}, now) || { ok: true };
    return { result, view: viewOf(ctx, now) };
  })();
}

/** Vue de la partie en cours (ou de la dernière, pour l'écran de fin). */
function current(userId, now = Date.now()) {
  return db.transaction(() => {
    const run = Q.current.get(userId);
    if (!run) return null;
    const ctx = ctxOf(run);
    settle(ctx, now);
    return viewOf(ctx, now);
  })();
}

function view(userId, runId, now = Date.now()) {
  const run = Q.run.get(Number(runId));
  if (!run || run.user_id !== userId) return null;
  return viewOf(ctxOf(run), now);
}

function viewOf(ctx, now) {
  const { run, kase, state } = ctx;
  const over = run.status !== 'running';
  const culprit = kase.suspects[kase.culprit];
  const v = {
    id: run.id, caseId: run.case_id, status: run.status, result: run.result, score: run.score, phase: state.phase,
    difficulty: state.difficulty || 'agent', daily: !!state.daily,
    title: kase.title, theme: kase.theme, endsAt: endsAt(ctx), now,
    cover: over ? run.cover_left : ctx.cover, maxCover: state.rules.maxErrors,
    actions: over ? run.actions_left : ctx.actions, challengesLeft: state.rules.challenges ? MAX_CHALLENGES - state.challenges : 0,
    traits: TRAITS.map(t => ({ key: t, label: TRAIT_LABELS[t] })),
    wanted: Object.fromEntries(TRAITS.map(t => [t, culprit[t]])),
    suspects: kase.suspects.map((s, i) => ({ i, code_name: s.code_name, accused: state.accused.includes(i),
      known: Object.fromEntries((over ? TRAITS : state.revealed[i] || []).map(t => [t, s[t]])) })),
    log: state.log.slice().reverse(),
  };
  if (state.challenge) {
    const c = state.challenge;
    v.challenge = { kind: c.kind, deadline: c.deadline, done: !!c.done, game: minigames[c.kind].publicState(c.game), reward: CHALLENGE_REWARD };
  }
  if (state.phase === 'duel' && state.duel && !over) {
    const d = state.duel;
    const ex = kase.duel[d.step];
    v.duel = { step: d.step + 1, total: duelSize(ctx), good: d.good, deadline: d.deadline, prompt: ex.prompt,
      replies: d.order.map(k => ({ k, text: ex.replies[k].text })) };
  }
  if (over) {
    v.end = { culprit: kase.culprit, trapWord: kase.trap_word, slip: kase.slip || null,
      duelGood: state.duel ? state.duel.good : 0, duelTotal: state.duel ? duelSize(ctx) : 0 };
  }
  return v;
}

module.exports = { rules, listCases, saveCase, start, act, current, view, settle, dailyLeaderboard, streak, SoloError, CHALLENGE_REWARD, MAX_CHALLENGES };
