/**
 * game/modules/foulard.js — Protocole Foulard Rouge : chasse en boucle fermée.
 *
 * - L'hôte est le Directeur de l'Agence : hors de la boucle, il voit tout (cibles, modes, mots,
 *   éliminations), envoie des indices vrais ou faux, arbitre les contestations et règle les trêves.
 * - Au lancement : boucle aléatoire A → B → C → … → A. Chaque agent reçoit sa cible et un mode tiré
 *   parmi ceux autorisés : Poison (gommette sous le gobelet) ou Mot de passe (faire dire un mot piège).
 * - L'assassin signale l'élimination → la victime confirme (ou conteste, le Directeur tranche) →
 *   l'assassin hérite de la cible de sa victime, avec un nouveau mode et un nouveau mot.
 * - Fin quand il ne reste que `finalists` agents (2 par défaut) : ils sont déclarés vainqueurs.
 *
 * Secret : un agent ne voit que SA cible et SON mode. Le flag « faux » d'un indice reste côté serveur
 * jusqu'à la fin de la partie (le récapitulatif le révèle, la partie étant terminée).
 */
'use strict';

const crypto = require('crypto');
const { db } = require('../../db/connection');
const { EngineError } = require('../errors');
const { drawWord } = require('../trap-words');

const TZ = process.env.GAME_TZ || 'Europe/Paris';
const MAX_TRUCES = 6;
const HINT_MAX = 300;
const BLITZ_MS = 10 * 60_000;

const Q = {
  eliminate: db.prepare("UPDATE session_players SET status = 'eliminated', eliminated_at = ?, eliminated_by = ? WHERE id = ? AND status = 'alive'"),
  rank: db.prepare('UPDATE session_players SET final_rank = ?, score = ? WHERE id = ?'),
  hints: db.prepare(`SELECT id, title, body, created_at FROM notifications
    WHERE user_id = ? AND session_id = ? AND kind = 'hint' ORDER BY id DESC LIMIT 30`),
};

// ── Outils ─────────────────────────────────────────────────────────
const pick = arr => arr[crypto.randomInt(arr.length)];
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

function allowedModes(config) {
  if (config.modes === 'poison') return ['poison'];
  if (config.modes === 'password') return ['password'];
  return ['poison', 'password'];
}

function newMission(config, state) {
  const mode = pick(allowedModes(config));
  return { mode, word: mode === 'password' ? drawWord(state) : null };
}

/** Minutes depuis minuit, heure de la soirée (fuseau GAME_TZ). */
function minutesNow(now) {
  const parts = new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(now));
  const h = Number(parts.find(p => p.type === 'hour').value);
  const m = Number(parts.find(p => p.type === 'minute').value);
  return h * 60 + m;
}
const toMin = hhmm => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Trêve en cours à cet instant, ou null. Une trêve peut passer minuit (23:50 → 00:15). */
function activeTruce(state, config, now) {
  if (!config.truces) return null;
  const m = minutesNow(now);
  for (const t of state.truces || []) {
    const a = toMin(t.from), b = toMin(t.to);
    if (a <= b ? m >= a && m < b : m >= a || m < b) return t;
  }
  return null;
}

function validateTruces(list) {
  if (!Array.isArray(list)) throw new EngineError('Trêves invalides.');
  if (list.length > MAX_TRUCES) throw new EngineError('Au plus ' + MAX_TRUCES + ' trêves.');
  const re = /^([01]\d|2[0-3]):[0-5]\d$/;
  return list.map(t => {
    const from = String((t && t.from) || ''), to = String((t && t.to) || '');
    if (!re.test(from) || !re.test(to)) throw new EngineError('Heure de trêve invalide (format HH:MM).');
    if (from === to) throw new EngineError('Une trêve doit durer au moins une minute.');
    return { from, to };
  });
}

const players = ctx => ctx.players.filter(p => p.role === 'player');
const alive = ctx => players(ctx).filter(p => p.status === 'alive');
const byId = (ctx, id) => ctx.players.find(p => p.id === Number(id));
const director = ctx => ctx.players.find(p => p.role === 'director');
const hunterOf = (ctx, victimId) => alive(ctx).find(p => p.state.target === victimId && p.id !== victimId);

function requireDirector(me) {
  if (!me || me.role !== 'director') throw new EngineError('Réservé au Directeur de l’Agence.', 403);
}
function requireAliveAgent(me) {
  if (!me || me.role !== 'player') throw new EngineError('Le Directeur ne joue pas.', 403);
  if (me.status !== 'alive') throw new EngineError('Tu as été éliminé : ta mission est terminée.', 409);
}

// ── Élimination, transfert de cible, fin ───────────────────────────
/**
 * Retire `victim` de la boucle. killer : l'assassin (null = départ ou exclusion par le Directeur).
 * Celui qui chassait la victime hérite de sa cible, avec une nouvelle mission.
 */
function removeFromLoop(ctx, victim, { killer = null, how = 'kill', now = Date.now() } = {}) {
  const { engine, session, config, state } = ctx;
  const hunter = killer || hunterOf(ctx, victim.id);
  const inheritedTarget = victim.state.target;

  if (how !== 'left') Q.eliminate.run(now, killer ? killer.id : null, victim.id);
  victim.status = how === 'left' ? 'left' : 'eliminated';

  // Les signalements qui concernent la victime tombent.
  state.claims = (state.claims || []).filter(c => c.victim !== victim.id && c.killer !== victim.id);

  const isBlitz = !!(killer && killer.state.blitzUntil && now <= killer.state.blitzUntil);
  const isBounty = !!(killer && (victim.state.kills || 0) >= 2);
  engine.log(session.id, how === 'kill' ? 'kill' : how, killer ? killer.id : null, victim.id,
    { mode: killer ? killer.state.mode : null, word: killer ? killer.state.word : null, blitz: isBlitz, bounty: isBounty });

  if (hunter && hunter.id !== victim.id && hunter.status === 'alive') {
    const mission = newMission(config, state);
    const myKills = killer
      ? [...(hunter.state.myKills || []), { victimId: victim.id, mode: hunter.state.mode, at: now, blitz: isBlitz, bounty: isBounty }].slice(-20)
      : (hunter.state.myKills || []);
    hunter.state = {
      ...hunter.state,
      target: inheritedTarget,
      ...mission,
      kills: (hunter.state.kills || 0) + (killer ? 1 : 0),
      lastKillAt: killer ? now : hunter.state.lastKillAt,
      blitz: (hunter.state.blitz || 0) + (isBlitz ? 1 : 0),
      blitzUntil: now + BLITZ_MS,
      myKills,
    };
    engine.savePlayerState(hunter.id, hunter.state);
    if (inheritedTarget !== hunter.id) {
      engine.notify(hunter.user_id, session.id, { kind: 'target',
        title: isBounty ? 'Prime encaissée !' : isBlitz ? 'Élimination éclair !' : killer ? 'Élimination confirmée' : 'Nouvelle cible',
        body: (isBounty ? 'Tu as neutralisé un agent très recherché. ' : '') + 'Une nouvelle cible t’est assignée.',
        data: { url: '/partie/' + session.code } });
    }
  }

  const left = alive(ctx);
  if (how !== 'left') {
    engine.notify(victim.user_id, session.id, { kind: 'kill', title: 'Tu as été éliminé',
      body: killer ? killer.display_name + ' a rempli sa mission.' : 'Le Directeur t’a retiré de la boucle.', data: { url: '/partie/' + session.code } });
  }
  for (const p of left) {
    if (hunter && p.id === hunter.id) continue;
    engine.notify(p.user_id, session.id, { kind: 'info', title: 'Un agent est tombé', body: 'Il reste ' + left.length + ' agents en jeu.' });
  }
  const dir = director(ctx);
  if (dir) {
    engine.notify(dir.user_id, session.id, { kind: 'info', title: victim.display_name + (how === 'left' ? ' a quitté la partie' : ' est éliminé'),
      body: (killer ? 'Par ' + killer.display_name + '. ' : '') + 'Il reste ' + left.length + ' agents.' });
  }

  engine.saveState(session.id, state);
  if (left.length <= Math.max(1, Number(config.finalists) || 2)) finish(ctx, now);
}

function finish(ctx, now) {
  const { engine, session } = ctx;
  const ranked = engine.rankSurvivors(alive(ctx));
  for (const r of ranked) Q.rank.run(r.rank, r.kills, r.player.id);
  const winners = ranked.filter(r => r.rank === 1).map(r => r.player);
  // Les autres : le dernier tombé est le mieux classé.
  const out = players(ctx).filter(p => p.status !== 'alive')
    .sort((a, b) => (b.eliminated_at || now) - (a.eliminated_at || now));
  out.forEach((p, i) => Q.rank.run(ranked.length + i + 1, p.state.kills || 0, p.id));
  engine.finish(session.id, { winners: winners.map(p => p.id) });
}

// ── Module ─────────────────────────────────────────────────────────
module.exports = {
  validateStart(ctx) {
    if (!director(ctx)) return 'Il manque le Directeur de l’Agence.';
    return null;
  },

  start(ctx) {
    const { engine, session, config } = ctx;
    const now = Date.now();
    const state = { truces: ctx.state.truces || [], claims: [], hints: [], hintVotes: {}, usedWords: [], seq: 0 };
    const loop = shuffle(players(ctx));
    loop.forEach((p, i) => {
      const target = loop[(i + 1) % loop.length];
      p.state = { target: target.id, ...newMission(config, state), kills: 0, blitz: 0, blitzUntil: now + BLITZ_MS };
      engine.savePlayerState(p.id, p.state);
      engine.notify(p.user_id, session.id, { kind: 'target', title: 'Ta mission est prête',
        body: 'Ouvre ton dossier à l’abri des regards : ta cible t’attend.', data: { url: '/partie/' + session.code } });
    });
    engine.saveState(session.id, state);
  },

  lobbyView(ctx, me) {
    return { role: me.role === 'director' ? 'director' : 'agent', truces: ctx.state.truces || [], trucesEnabled: !!ctx.config.truces,
      modes: allowedModes(ctx.config), finalists: ctx.config.finalists };
  },

  viewFor(ctx, me, now = Date.now()) {
    const { state, config, session } = ctx;
    const truce = activeTruce(state, config, now);
    const base = { truces: state.truces || [], trucesEnabled: !!config.truces, inTruce: truce, aliveCount: alive(ctx).length,
      finalists: config.finalists, victimConfirms: !!config.victimConfirms, autoConfirmMin: config.autoConfirmMin,
      directorHints: !!config.directorHints };

    // Partie terminée : récapitulatif pour tous (plus rien à cacher).
    if (session.status === 'finished' || session.status === 'cancelled') {
      const events = db.prepare(`SELECT type, at, actor_id, target_id, payload_json FROM session_events
        WHERE session_id = ? AND type IN ('kill', 'exclude', 'left') ORDER BY id`).all(session.id);
      return { ...base, role: me.role === 'director' ? 'director' : 'agent', recap: {
        winners: players(ctx).filter(p => p.final_rank === 1).map(p => ({ id: p.id, kills: p.state.kills || 0 })),
        eliminations: events.map(e => ({ type: e.type, at: e.at, killer: e.actor_id, victim: e.target_id, ...JSON.parse(e.payload_json) })),
        hints: (state.hints || []).map(h => ({ to: h.to, text: h.text, fake: h.fake, at: h.at })),
      } };
    }

    if (me.role === 'director') {
      const voteCounts = new Map();
      const aliveIds = new Set(alive(ctx).map(p => p.id));
      for (const tid of Object.values(state.hintVotes || {})) {
        if (aliveIds.has(tid)) voteCounts.set(tid, (voteCounts.get(tid) || 0) + 1);
      }
      const hintVotes = [...voteCounts.entries()].map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count);
      return { ...base, role: 'director', directorHints: !!config.directorHints, fakeHints: !!config.fakeHints,
        agents: players(ctx).map(p => ({ id: p.id, status: p.status, target: p.status === 'alive' ? p.state.target : null,
          mode: p.status === 'alive' ? p.state.mode : null, word: p.status === 'alive' ? p.state.word : null,
          kills: p.state.kills || 0, blitz: p.state.blitz || 0, eliminatedBy: p.eliminated_by, eliminatedAt: p.eliminated_at })),
        claims: (state.claims || []).map(c => ({ id: c.id, killer: c.killer, victim: c.victim, at: c.at, status: c.status, mode: c.mode })),
        hintVotes,
        hints: (state.hints || []).slice(-30).reverse() };
    }

    const hints = Q.hints.all(me.user_id, session.id).map(h => ({ id: h.id, text: h.body, at: h.created_at }));
    const lastEvent = state.lastEvent && Date.now() - state.lastEvent.at < 15 * 60_000 ? state.lastEvent : null;
    if (me.status !== 'alive') {
      return { ...base, role: 'agent', alive: false, status: me.status, eliminatedBy: me.eliminated_by, eliminatedAt: me.eliminated_at,
        kills: me.state.kills || 0, blitz: me.state.blitz || 0, hints, lastEvent,
        myHintVote: (state.hintVotes || {})[me.id] || null,
        aliveTargets: alive(ctx).map(p => ({ id: p.id })) };
    }
    const mine = (state.claims || []).find(c => c.killer === me.id) || null;
    const onMe = (state.claims || []).find(c => c.victim === me.id && c.status === 'pending') || null;
    return { ...base, role: 'agent', alive: true, target: me.state.target, mode: me.state.mode, word: me.state.word,
      kills: me.state.kills || 0, blitz: me.state.blitz || 0, blitzUntil: me.state.blitzUntil || null,
      myKills: me.state.myKills || [], hints, lastEvent,
      myClaim: mine && { id: mine.id, status: mine.status, at: mine.at },
      claimOnMe: onMe && { id: onMe.id, killer: onMe.killer, mode: onMe.mode, at: onMe.at } };
  },

  actions: {
    /** Le Directeur règle les trêves, au salon comme pendant la partie. */
    truces: {
      when: ['lobby', 'running'],
      run(ctx, me, data) {
        requireDirector(me);
        if (!ctx.config.truces) throw new EngineError('Les trêves sont désactivées pour ce jeu.', 409);
        const state = ctx.state;
        state.truces = validateTruces(data.truces);
        ctx.engine.saveState(ctx.session.id, state);
        if (ctx.session.status === 'running') {
          for (const p of alive(ctx)) ctx.engine.notify(p.user_id, ctx.session.id, { kind: 'info', title: 'Trêves modifiées',
            body: state.truces.length ? 'Pas d’élimination : ' + state.truces.map(t => t.from + '–' + t.to).join(', ') + '.' : 'Plus aucune trêve.' });
        }
        return { ok: true, truces: state.truces };
      },
    },

    /** L'agent affirme avoir éliminé sa cible. */
    kill(ctx, me) {
      requireAliveAgent(me);
      const { state, config, engine, session } = ctx;
      const now = Date.now();
      const truce = activeTruce(state, config, now);
      if (truce) throw new EngineError('Trêve en cours jusqu’à ' + truce.to + ' : aucune élimination n’est valable.', 409);
      const victim = byId(ctx, me.state.target);
      if (!victim || victim.status !== 'alive' || victim.id === me.id) throw new EngineError('Ta cible n’est plus en jeu.', 409);
      const existing = (state.claims || []).find(c => c.killer === me.id);
      if (existing && existing.status === 'pending') throw new EngineError('Ton signalement attend déjà la réponse de ta cible.', 409);
      state.claims = (state.claims || []).filter(c => c.killer !== me.id);

      if (!config.victimConfirms) {
        engine.saveState(session.id, state);
        removeFromLoop(ctx, victim, { killer: me, now });
        return { ok: true, confirmed: true };
      }
      const claim = { id: ++state.seq, killer: me.id, victim: victim.id, at: now, status: 'pending', mode: me.state.mode };
      state.claims.push(claim);
      engine.saveState(session.id, state);
      engine.log(session.id, 'claim', me.id, victim.id);
      engine.notify(victim.user_id, session.id, { kind: 'kill', title: 'Élimination signalée',
        body: me.display_name + ' affirme t’avoir éliminé. Confirme ou conteste dans ton dossier.', data: { url: '/partie/' + session.code } });
      const dir = director(ctx);
      if (dir) engine.notify(dir.user_id, session.id, { kind: 'info', title: 'Élimination signalée', body: me.display_name + ' → ' + victim.display_name });
      return { ok: true, confirmed: false };
    },

    /** L'assassin retire son signalement. */
    withdraw(ctx, me) {
      requireAliveAgent(me);
      const before = (ctx.state.claims || []).length;
      ctx.state.claims = (ctx.state.claims || []).filter(c => c.killer !== me.id);
      if (ctx.state.claims.length === before) throw new EngineError('Aucun signalement en cours.', 409);
      ctx.engine.saveState(ctx.session.id, ctx.state);
    },

    /** La victime confirme : elle sort de la boucle. */
    confirm(ctx, me, data) {
      requireAliveAgent(me);
      const claim = (ctx.state.claims || []).find(c => c.id === Number(data.claimId) && c.victim === me.id && c.status === 'pending');
      if (!claim) throw new EngineError('Ce signalement n’existe plus.', 409);
      const killer = byId(ctx, claim.killer);
      removeFromLoop(ctx, me, { killer, now: Date.now() });
    },

    /** La victime conteste : le Directeur tranchera, l'assassin est prévenu. */
    contest(ctx, me, data) {
      requireAliveAgent(me);
      const claim = (ctx.state.claims || []).find(c => c.id === Number(data.claimId) && c.victim === me.id && c.status === 'pending');
      if (!claim) throw new EngineError('Ce signalement n’existe plus.', 409);
      claim.status = 'contested';
      ctx.engine.saveState(ctx.session.id, ctx.state);
      ctx.engine.log(ctx.session.id, 'contest', me.id, claim.killer);
      const killer = byId(ctx, claim.killer);
      ctx.engine.notify(killer.user_id, ctx.session.id, { kind: 'info', title: 'Élimination contestée',
        body: 'Ta cible conteste. Le Directeur va trancher.', data: { url: '/partie/' + ctx.session.code } });
      const dir = director(ctx);
      if (dir) ctx.engine.notify(dir.user_id, ctx.session.id, { kind: 'info', title: 'Contestation à arbitrer',
        body: me.display_name + ' conteste l’élimination signalée par ' + killer.display_name + '.' });
    },

    /** Le Directeur valide ou rejette un signalement (en attente ou contesté). */
    arbitrate(ctx, me, data) {
      requireDirector(me);
      const claim = (ctx.state.claims || []).find(c => c.id === Number(data.claimId));
      if (!claim) throw new EngineError('Ce signalement n’existe plus.', 409);
      const killer = byId(ctx, claim.killer);
      const victim = byId(ctx, claim.victim);
      if (data.valid === true) {
        removeFromLoop(ctx, victim, { killer, now: Date.now() });
        return { ok: true };
      }
      ctx.state.claims = ctx.state.claims.filter(c => c.id !== claim.id);
      ctx.engine.saveState(ctx.session.id, ctx.state);
      ctx.engine.log(ctx.session.id, 'reject', me.id, victim.id, { killer: killer.id });
      ctx.engine.notify(killer.user_id, ctx.session.id, { kind: 'info', title: 'Élimination rejetée',
        body: 'Le Directeur n’a pas validé ton élimination. Ta cible reste la même.' });
      ctx.engine.notify(victim.user_id, ctx.session.id, { kind: 'info', title: 'Tu restes en jeu', body: 'Le Directeur a rejeté le signalement.' });
    },

    /** Le Directeur retire un agent de la boucle (absent, tricheur…). */
    exclude(ctx, me, data) {
      requireDirector(me);
      const victim = byId(ctx, data.playerId);
      if (!victim || victim.role !== 'player' || victim.status !== 'alive') throw new EngineError('Cet agent n’est plus en jeu.', 409);
      removeFromLoop(ctx, victim, { how: 'exclude', now: Date.now() });
    },

    /** Indice du Directeur, vrai ou faux, à un agent ou à tous. */
    hint(ctx, me, data) {
      requireDirector(me);
      const { config, state, engine, session } = ctx;
      if (!config.directorHints) throw new EngineError('Les indices du Directeur sont désactivés pour ce jeu.', 409);
      const fake = data.fake === true;
      if (fake && !config.fakeHints) throw new EngineError('Les faux indices sont désactivés pour ce jeu.', 409);
      const text = String(data.text || '').trim().replace(/\s+/g, ' ');
      if (!text) throw new EngineError('Écris l’indice.');
      if (text.length > HINT_MAX) throw new EngineError('Indice trop long (' + HINT_MAX + ' caractères au plus).');
      const targets = data.to === 'all' ? alive(ctx) : [byId(ctx, data.to)].filter(p => p && p.role === 'player' && p.status === 'alive');
      if (!targets.length) throw new EngineError('Choisis un agent encore en jeu.');
      for (const p of targets) {
        engine.notify(p.user_id, session.id, { kind: 'hint', title: 'Message du Directeur', body: text, fake, data: { url: '/partie/' + session.code } });
      }
      state.hints = [...(state.hints || []), { id: ++state.seq, to: data.to === 'all' ? 'all' : targets[0].id, text, fake, at: Date.now() }].slice(-200);
      state.hintVotes = {};
      engine.saveState(session.id, state);
      engine.log(session.id, 'hint', me.id, data.to === 'all' ? null : targets[0].id, { fake });
      return { ok: true, sent: targets.length };
    },

    /** Vote d'un agent éliminé pour demander au Directeur un indice sur un survivant. */
    voteHint(ctx, me, data) {
      if (!me || me.role !== 'player' || me.status !== 'eliminated') {
        throw new EngineError('Réservé aux agents éliminés.', 403);
      }
      if (!ctx.config.directorHints) throw new EngineError('Les indices du Directeur sont désactivés.', 409);
      const target = byId(ctx, data.targetId);
      if (!target || target.role !== 'player' || target.status !== 'alive') {
        throw new EngineError('Choisis un agent encore en jeu.', 400);
      }
      ctx.state.hintVotes = ctx.state.hintVotes || {};
      ctx.state.hintVotes[me.id] = target.id;
      ctx.engine.saveState(ctx.session.id, ctx.state);
      return { ok: true, targetId: target.id };
    },

    /** Événements spéciaux déclenchés par le Directeur pour animer la partie. */
    directorEvent(ctx, me, data) {
      requireDirector(me);
      const { state, config, engine, session } = ctx;
      const now = Date.now();
      const kind = String(data.kind || '');
      const living = alive(ctx);
      if (kind === 'double_blitz') {
        for (const p of living) {
          p.state = { ...p.state, blitzUntil: now + BLITZ_MS };
          engine.savePlayerState(p.id, p.state);
          engine.notify(p.user_id, session.id, { kind: 'info', title: 'Alerte rouge !',
            body: 'Contrat éclair actif pendant 10 minutes pour tous les agents.', data: { url: '/partie/' + session.code } });
        }
        state.lastEvent = { kind, label: 'Alerte rouge : contrat éclair actif 10 min', at: now };
      } else if (kind === 'swap_words') {
        const pw = living.filter(p => p.state.mode === 'password' && p.state.word);
        if (pw.length < 2) throw new EngineError('Il faut au moins 2 agents en mode mot de passe.', 409);
        const words = pw.map(p => p.state.word);
        const rotated = words.slice(1).concat(words[0]);
        pw.forEach((p, i) => {
          p.state = { ...p.state, word: rotated[i] };
          engine.savePlayerState(p.id, p.state);
          engine.notify(p.user_id, session.id, { kind: 'target', title: 'Mots pièges échangés !',
            body: 'Le Directeur a mélangé les mots pièges. Vérifie ton dossier.', data: { url: '/partie/' + session.code } });
        });
        state.lastEvent = { kind, label: 'Le Directeur a échangé les mots pièges', at: now };
      } else if (kind === 'shuffle_loop') {
        if (living.length < 3) throw new EngineError('Il faut au moins 3 agents en jeu.', 409);
        const loop = shuffle(living);
        state.claims = [];
        loop.forEach((p, i) => {
          const target = loop[(i + 1) % loop.length];
          p.state = { ...p.state, target: target.id, ...newMission(config, state), blitzUntil: now + BLITZ_MS };
          engine.savePlayerState(p.id, p.state);
          engine.notify(p.user_id, session.id, { kind: 'target', title: 'Remaniement d’urgence !',
            body: 'Nouvelle cible assignée par le Directeur.', data: { url: '/partie/' + session.code } });
        });
        state.lastEvent = { kind, label: 'Remaniement d’urgence : nouvelles cibles assignées', at: now };
      } else {
        throw new EngineError('Événement inconnu.', 400);
      }
      engine.saveState(session.id, state);
      engine.log(session.id, 'event', me.id, null, { kind });
      return { ok: true, event: state.lastEvent };
    },
  },

  /** Confirmation automatique des signalements restés sans réponse. */
  tick(ctx, now) {
    const minutes = Number(ctx.config.autoConfirmMin) || 0;
    if (!minutes || !ctx.config.victimConfirms) return false;
    const due = (ctx.state.claims || []).filter(c => c.status === 'pending' && now - c.at >= minutes * 60_000);
    let changed = false;
    for (const c of due) {
      const victim = byId(ctx, c.victim);
      const killer = byId(ctx, c.killer);
      if (!victim || victim.status !== 'alive' || !killer || killer.status !== 'alive') continue;
      if (ctx.session.status !== 'running') break;
      removeFromLoop(ctx, victim, { killer, now });
      changed = true;
    }
    return changed;
  },

  /** Un agent quitte la partie : son chasseur hérite de sa cible. */
  onLeave(ctx, player) {
    if (player.role !== 'player') return;
    // Le moteur l'a déjà marqué « left » : son chasseur (encore en vie) hérite de sa cible.
    removeFromLoop(ctx, byId(ctx, player.id), { how: 'left', now: Date.now() });
  },

  // Exposés pour les tests.
  _activeTruce: activeTruce,
  _validateTruces: validateTruces,
};
