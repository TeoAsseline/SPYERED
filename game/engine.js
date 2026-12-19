/**
 * game/engine.js — moteur commun des parties multijoueurs.
 *
 * Principes :
 * - La base fait foi (game_sessions, session_players, session_events) : une partie de 3 heures
 *   survit à un redémarrage du serveur ; rien d'important ne vit seulement en mémoire.
 * - Les actions arrivent par l'API REST (routes/sessions.js) ; le moteur les valide, écrit en base,
 *   puis signale « cette partie a changé » (événement 'changed'). La couche temps réel recalcule
 *   alors la vue de CHAQUE joueur : personne ne reçoit ce qu'il n'a pas le droit de voir.
 * - Chaque jeu est un module (game/modules/<code>.js) branché sur ce moteur. Interface :
 *     validateStart(ctx)            → message d'erreur ou null (avant le lancement)
 *     start(ctx)                    → prépare la partie (dans une transaction)
 *     viewFor(ctx, me)              → ce que ce joueur voit, et rien d'autre
 *     lobbyView(ctx, me)            → facultatif, vue dans le salon (ex. trêves du Directeur)
 *     actions: { nom(ctx, me, data) → résultat }  (lève EngineError pour refuser)
 *       ou { nom: { when: ['lobby', 'running'], run(ctx, me, data) } } pour une action permise au salon
 *     tick(ctx)                     → facultatif, appelé toutes les 5 s pour les parties en cours
 *     onLeave(ctx, player)          → facultatif, un joueur quitte une partie en cours
 *   ctx = { session, config, players, engine, state } ; le moteur relit tout en base à chaque appel.
 *   Aides : engine.saveState(sessionId, obj), engine.savePlayerState(playerId, obj),
 *   engine.saveConfig(sessionId, obj) (au salon), engine.notify(...) (envoyée seulement si la transaction
 *   aboutit), engine.log(...), engine.finish(...).
 */
'use strict';

const crypto = require('crypto');
const { EventEmitter } = require('events');
const { db } = require('../db/connection');
const modules = require('./modules');
const { EngineError } = require('./errors');

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';     // sans 0/O, 1/I/L : se dicte à voix haute
const LIVE = ['lobby', 'running', 'paused'];
const MULTI_GAMES = ['foulard', 'alibi', 'dossier'];        // le solo a son propre module (étape 8)
// Rôle de l'hôte : le Directeur de Foulard Rouge est hors de la boucle ; ailleurs il joue.
const HOST_ROLE = { foulard: 'director', alibi: 'player', dossier: 'player' };


const Q = {
  game: db.prepare('SELECT * FROM game_types WHERE code = ?'),
  byCode: db.prepare('SELECT * FROM game_sessions WHERE code = ?'),
  byId: db.prepare('SELECT * FROM game_sessions WHERE id = ?'),
  codeTaken: db.prepare('SELECT 1 FROM game_sessions WHERE code = ?'),
  insert: db.prepare(`INSERT INTO game_sessions (code, game_code, host_user_id, status, title, config_json, created_at)
                      VALUES (?, ?, ?, 'lobby', ?, ?, ?)`),
  players: db.prepare('SELECT * FROM session_players WHERE session_id = ? ORDER BY joined_at, id'),
  player: db.prepare('SELECT * FROM session_players WHERE session_id = ? AND user_id = ?'),
  playerById: db.prepare('SELECT * FROM session_players WHERE id = ? AND session_id = ?'),
  addPlayer: db.prepare(`INSERT INTO session_players (session_id, user_id, display_name, role, joined_at) VALUES (?, ?, ?, ?, ?)`),
  delPlayer: db.prepare('DELETE FROM session_players WHERE id = ?'),
  setPlayerStatus: db.prepare('UPDATE session_players SET status = ? WHERE id = ?'),
  countPlayers: db.prepare("SELECT COUNT(*) AS n FROM session_players WHERE session_id = ? AND role = 'player'"),
  start: db.prepare(`UPDATE game_sessions SET status = 'running', started_at = ?, planned_end_at = ? WHERE id = ? AND status = 'lobby'`),
  setStatus: db.prepare('UPDATE game_sessions SET status = ? WHERE id = ?'),
  end: db.prepare(`UPDATE game_sessions SET status = ?, ended_at = ? WHERE id = ? AND status IN ('lobby', 'running', 'paused')`),
  event: db.prepare(`INSERT INTO session_events (session_id, at, type, actor_id, target_id, payload_json) VALUES (?, ?, ?, ?, ?, ?)`),
  kicked: db.prepare(`SELECT 1 FROM session_events WHERE session_id = ? AND type = 'kick' AND json_extract(payload_json, '$.userId') = ?`),
  mine: db.prepare(`SELECT s.id, s.code, s.game_code, g.name AS game_name, s.status, s.title, s.created_at, s.started_at,
      (s.host_user_id = @uid) AS is_host, p.role,
      (SELECT COUNT(*) FROM session_players x WHERE x.session_id = s.id AND x.role = 'player') AS players
    FROM game_sessions s JOIN game_types g ON g.code = s.game_code
    LEFT JOIN session_players p ON p.session_id = s.id AND p.user_id = @uid
    WHERE s.status IN ('lobby', 'running', 'paused') AND (p.id IS NOT NULL OR s.host_user_id = @uid)
    ORDER BY s.id DESC LIMIT 20`),
  running: db.prepare("SELECT * FROM game_sessions WHERE status = 'running'"),
  hostedLive: db.prepare(`SELECT * FROM game_sessions WHERE host_user_id = ? AND status IN ('lobby', 'running', 'paused')`),
  hostedRecent: db.prepare('SELECT COUNT(*) AS n FROM game_sessions WHERE host_user_id = ? AND created_at > ?'),
  userName: db.prepare('SELECT username FROM users WHERE id = ?'),
  saveState: db.prepare('UPDATE game_sessions SET state_json = ? WHERE id = ?'),
  saveConfig: db.prepare("UPDATE game_sessions SET config_json = ? WHERE id = ? AND status = 'lobby'"),
  savePlayerState: db.prepare('UPDATE session_players SET state_json = ? WHERE id = ?'),
  firstKill: db.prepare("SELECT actor_id FROM session_events WHERE session_id = ? AND type = 'kill' AND actor_id IS NOT NULL ORDER BY id LIMIT 1"),
};

const parse = json => { try { return JSON.parse(json); } catch (_) { return {}; } };

function newCode() {
  for (;;) {
    const bytes = crypto.randomBytes(6);
    const code = [...bytes].map(b => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
    if (!Q.codeTaken.get(code)) return code;
  }
}

/** Code saisi par un humain : majuscules, sans espaces ; null s'il ne peut pas être un code. */
function normalizeCode(raw) {
  const code = String(raw || '').toUpperCase().replace(/[\s-]+/g, '');
  return /^[A-Z0-9]{6}$/.test(code) ? code : null;
}

class Engine extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(50);
    this.ticker = null;
    this.queue = null;
  }

  // ── Lecture ──────────────────────────────────────────────────────
  session(code) {
    const c = normalizeCode(code);
    const s = c && Q.byCode.get(c);
    if (!s) throw new EngineError('Partie introuvable. Vérifie le code.', 404, 'notfound');
    return s;
  }

  ctx(session) {
    return { session, config: parse(session.config_json), state: parse(session.state_json || '{}'),
      players: Q.players.all(session.id).map(p => ({ ...p, state: parse(p.state_json || '{}') })), engine: this };
  }

  saveState(sessionId, state) { Q.saveState.run(JSON.stringify(state), sessionId); }
  /** Règles propres à une partie, modifiables au salon seulement (ex. durée choisie par l'hôte). */
  saveConfig(sessionId, config) { Q.saveConfig.run(JSON.stringify(config), sessionId); }
  savePlayerState(playerId, state) { Q.savePlayerState.run(JSON.stringify(state), playerId); }

  /**
   * Transaction du moteur : les notifications émises pendant fn ne partent qu'une fois la
   * transaction validée (une action refusée ne prévient personne).
   */
  tx(fn) {
    const outer = !this.queue;
    if (outer) this.queue = [];
    try {
      const out = db.transaction(fn)();
      if (outer) { const q = this.queue; this.queue = null; for (const n of q) this.emit('notify', n); }
      return out;
    } catch (err) {
      if (outer) this.queue = null;
      throw err;
    }
  }

  /** Vue complète d'une partie pour un compte (membre ou non). */
  stateFor(session, userId) {
    const ctx = this.ctx(session);
    const me = ctx.players.find(p => p.user_id === userId) || null;
    const isHost = session.host_user_id === userId;
    const game = Q.game.get(session.game_code);
    const base = {
      code: session.code, game: session.game_code, gameName: game.name, title: session.title, status: session.status,
      createdAt: session.created_at, startedAt: session.started_at, plannedEndAt: session.planned_end_at, endedAt: session.ended_at,
      minPlayers: ctx.config.minPlayers, maxPlayers: ctx.config.maxPlayers,
      playerCount: ctx.players.filter(p => p.role === 'player').length,
      isHost, member: !!me || isHost, canStart: !!modules[session.game_code],
    };
    if (!base.member) return base;            // un curieux voit juste de quoi décider de rejoindre

    // Prénoms en double : on ajoute le pseudo pour lever l'ambiguïté.
    const counts = new Map();
    for (const p of ctx.players) counts.set(p.display_name.toLowerCase(), (counts.get(p.display_name.toLowerCase()) || 0) + 1);
    base.players = ctx.players.map(p => ({
      id: p.id, name: counts.get(p.display_name.toLowerCase()) > 1 && p.user_id
        ? p.display_name + ' (' + ((Q.userName.get(p.user_id) || {}).username || '?') + ')' : p.display_name,
      role: p.role, status: p.status, isMe: p.user_id === userId, isHost: p.user_id === session.host_user_id,
      rank: p.final_rank, score: session.status === 'finished' ? p.score : undefined,
    }));
    base.me = me ? { id: me.id, role: me.role, status: me.status } : null;
    if (session.status === 'finished') {
      const trophies = [];
      const byPid = new Map(base.players.map(p => [p.id, p]));
      const winners = base.players.filter(p => p.rank === 1);
      if (winners.length) trophies.push({ label: winners.length > 1 ? 'Vainqueurs' : 'Vainqueur', who: winners.map(w => w.name).join(' & ') });
      const topScore = base.players.reduce((best, p) => (p.score > 0 && (!best || p.score > best.score) ? p : best), null);
      if (topScore) trophies.push({ label: 'Meilleur score', who: topScore.name + ' (' + topScore.score + ')' });
      const fk = Q.firstKill.get(session.id);
      if (fk && byPid.get(fk.actor_id)) trophies.push({ label: 'Premier sang', who: byPid.get(fk.actor_id).name });
      const dir = base.players.find(p => p.role === 'director');
      if (dir) trophies.push({ label: 'Directeur de l’ombre', who: dir.name });
      base.trophies = trophies;
    }
    const mod = modules[session.game_code];
    if (mod && me) {
      if (session.status !== 'lobby') base.view = mod.viewFor(ctx, ctx.players.find(p => p.id === me.id));
      else if (mod.lobbyView) base.view = mod.lobbyView(ctx, ctx.players.find(p => p.id === me.id));
    }
    return base;
  }

  mine(userId) {
    return Q.mine.all({ uid: userId }).map(s => ({ ...s, is_host: !!s.is_host }));
  }

  memberUserIds(sessionId) {
    const s = Q.byId.get(sessionId);
    const ids = new Set(Q.players.all(sessionId).map(p => p.user_id).filter(Boolean));
    if (s && s.host_user_id) ids.add(s.host_user_id);
    return [...ids];
  }

  // ── Cycle de vie ─────────────────────────────────────────────────
  create(user, { game, title }) {
    if (!user.email_verified) throw new EngineError('Confirme d’abord ton adresse e-mail pour créer une partie.', 403, 'unverified');
    if (!MULTI_GAMES.includes(game)) throw new EngineError('Jeu inconnu.', 400);
    const type = Q.game.get(game);
    if (!type || !type.enabled) throw new EngineError('Ce jeu est fermé pour le moment.', 403, 'disabled');
    if (Q.hostedLive.all(user.id).length >= 3) throw new EngineError('Tu as déjà 3 parties ouvertes : termine ou annule l’une d’elles.', 429);
    if (Q.hostedRecent.get(user.id, Date.now() - 3600_000).n >= 15) throw new EngineError('Trop de parties créées en une heure.', 429);
    const name = String(title || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    // Les règles sont COPIÉES : modifier l'admin ne change pas une partie déjà créée.
    const config = { ...parse(type.config_json), minPlayers: type.min_players, maxPlayers: type.max_players };
    const now = Date.now();
    const code = newCode();
    const session = db.transaction(() => {
      const id = Q.insert.run(code, game, user.id, name || type.name, JSON.stringify(config), now).lastInsertRowid;
      const role = HOST_ROLE[game];
      const pid = Q.addPlayer.run(id, user.id, user.display_name, role, now).lastInsertRowid;
      this.log(id, 'create', pid, null, { game });
      return Q.byId.get(id);
    })();
    return session;
  }

  join(user, code) {
    const s = this.session(code);
    const existing = Q.player.get(s.id, user.id);
    if (existing) return s;                              // déjà dedans : simple retour (reconnexion)
    if (s.status !== 'lobby') throw new EngineError(LIVE.includes(s.status)
      ? 'La partie a déjà commencé : on ne peut plus la rejoindre.' : 'Cette partie est terminée.', 409, 'closed');
    if (Q.kicked.get(s.id, user.id)) throw new EngineError('L’hôte t’a retiré de cette partie.', 403, 'kicked');
    const config = parse(s.config_json);
    if (Q.countPlayers.get(s.id).n >= config.maxPlayers) throw new EngineError('La partie est complète (' + config.maxPlayers + ' joueurs).', 409, 'full');
    const pid = Q.addPlayer.run(s.id, user.id, user.display_name, 'player', Date.now()).lastInsertRowid;
    this.log(s.id, 'join', pid);
    this.changed(s.id);
    return s;
  }

  leave(user, code) {
    const s = this.session(code);
    const p = Q.player.get(s.id, user.id);
    if (!p) throw new EngineError('Tu ne fais pas partie de cette partie.', 403, 'notmember');
    if (s.host_user_id === user.id && LIVE.includes(s.status)) {
      throw new EngineError('Tu es l’hôte : annule la partie plutôt que de la quitter.', 400);
    }
    if (s.status === 'lobby') {
      db.transaction(() => { this.log(s.id, 'leave', null, null, { name: p.display_name }); Q.delPlayer.run(p.id); })();
    } else if (LIVE.includes(s.status)) {
      this.tx(() => {
        Q.setPlayerStatus.run('left', p.id);
        this.log(s.id, 'leave', p.id);
        const mod = modules[s.game_code];
        if (mod && mod.onLeave && s.status !== 'lobby') mod.onLeave(this.ctx(Q.byId.get(s.id)), { ...p, status: 'left' });
      });
    }
    this.changed(s.id);
  }

  kick(user, code, playerId) {
    const s = this.hosted(user, code);
    if (s.status !== 'lobby') throw new EngineError('On ne retire un joueur que dans le salon.', 409);
    const p = Q.playerById.get(Number(playerId), s.id);
    if (!p) throw new EngineError('Joueur introuvable.', 404);
    if (p.user_id === user.id) throw new EngineError('Tu ne peux pas te retirer toi-même.', 400);
    db.transaction(() => {
      this.log(s.id, 'kick', null, null, { userId: p.user_id, name: p.display_name });
      Q.delPlayer.run(p.id);
    })();
    if (p.user_id) this.notify(p.user_id, s.id, { kind: 'system', title: 'Retiré de la partie', body: 'L’hôte t’a retiré de « ' + s.title + ' ».' });
    this.changed(s.id);
  }

  start(user, code) {
    const s = this.hosted(user, code);
    if (s.status !== 'lobby') throw new EngineError('La partie a déjà été lancée.', 409);
    const mod = modules[s.game_code];
    if (!mod) throw new EngineError('Ce jeu arrive bientôt : le salon fonctionne, le lancement viendra avec son module.', 409, 'nomodule');
    const ctx = this.ctx(s);
    const count = ctx.players.filter(p => p.role === 'player').length;
    if (count < ctx.config.minPlayers) throw new EngineError('Il faut au moins ' + ctx.config.minPlayers + ' joueurs (vous êtes ' + count + ').', 409, 'notenough');
    const problem = mod.validateStart ? mod.validateStart(ctx) : null;
    if (problem) throw new EngineError(problem, 409);
    const now = Date.now();
    const plannedEnd = ctx.config.durationMin ? now + ctx.config.durationMin * 60_000 : null;
    this.tx(() => {
      if (!Q.start.run(now, plannedEnd, s.id).changes) throw new EngineError('La partie a déjà été lancée.', 409);
      this.log(s.id, 'start', null, null, { players: count });
      mod.start(this.ctx(Q.byId.get(s.id)));
    });
    for (const uid of this.memberUserIds(s.id)) {
      this.notify(uid, s.id, { kind: 'system', title: 'L’opération commence', body: '« ' + s.title + ' » est lancée. Ouvre ton dossier.', data: { url: '/partie/' + s.code } });
    }
    this.changed(s.id);
  }

  /** Annulation par l'hôte, un admin (by = 'admin') ou le système (compte suspendu). */
  cancel(code, { user = null, by = 'host' } = {}) {
    const s = by === 'host' ? this.hosted(user, code) : this.session(code);
    if (!Q.end.run('cancelled', Date.now(), s.id).changes) throw new EngineError('Cette partie est déjà terminée.', 409);
    this.log(s.id, 'cancel', null, null, { by });
    for (const uid of this.memberUserIds(s.id)) {
      if (user && uid === user.id) continue;
      this.notify(uid, s.id, { kind: 'system', title: 'Opération annulée', body: '« ' + s.title + ' » a été annulée.' });
    }
    this.changed(s.id);
  }

  /** Fin normale, appelée par un module : rangs et scores déjà écrits par lui. */
  finish(sessionId, summary = {}) {
    if (!Q.end.run('finished', Date.now(), sessionId).changes) return;
    const s = Q.byId.get(sessionId);
    this.log(sessionId, 'finish', null, null, summary);
    for (const uid of this.memberUserIds(sessionId)) {
      this.notify(uid, sessionId, { kind: 'system', title: 'Mission terminée', body: '« ' + s.title + ' » est terminée : découvre le classement.', data: { url: '/partie/' + s.code } });
    }
    this.changed(sessionId);
  }

  /** Action propre à un jeu (ex. « valider une élimination »). */
  action(user, code, name, data) {
    const s = this.session(code);
    const mod = modules[s.game_code];
    const def = mod && mod.actions && Object.prototype.hasOwnProperty.call(mod.actions, name) ? mod.actions[name] : null;
    if (!def) throw new EngineError('Action inconnue.', 400);
    const run = typeof def === 'function' ? def : def.run;
    const when = typeof def === 'function' ? ['running'] : (def.when || ['running']);
    if (!when.includes(s.status)) {
      throw new EngineError(s.status === 'lobby' ? 'La partie n’a pas encore commencé.' : 'La partie n’est pas en cours.', 409);
    }
    const me = Q.player.get(s.id, user.id);
    if (!me) throw new EngineError('Tu ne fais pas partie de cette partie.', 403, 'notmember');
    const input = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    const result = this.tx(() => {
      const ctx = this.ctx(Q.byId.get(s.id));             // relu dans la transaction
      return run(ctx, ctx.players.find(p => p.id === me.id), input);
    });
    this.changed(s.id);
    return result === undefined ? { ok: true } : result;
  }

  hosted(user, code) {
    const s = this.session(code);
    if (!user || s.host_user_id !== user.id) throw new EngineError('Seul l’hôte de la partie peut faire ça.', 403, 'nothost');
    return s;
  }

  /** Compte suspendu ou supprimé : ses parties ouvertes sont annulées. */
  cancelHostedBy(userId) {
    for (const s of Q.hostedLive.all(userId)) {
      try { this.cancel(s.code, { by: 'system' }); } catch (_) { /* déjà terminée */ }
    }
  }

  // ── Journal, notifications, signaux ──────────────────────────────
  log(sessionId, type, actorId = null, targetId = null, payload = {}) {
    Q.event.run(sessionId, Date.now(), type, actorId, targetId, JSON.stringify(payload));
  }

  /**
   * Notification à un compte. fake = faux indice : la ligne le sait, le joueur jamais
   * (le drapeau n'est jamais envoyé au client). La couche notifications s'occupe de la
   * livraison (socket si l'app est ouverte, Web Push sinon).
   */
  notify(userId, sessionId, { kind = 'system', title, body = '', data = {}, fake = false }) {
    if (!userId) return;
    const n = { userId, sessionId, kind, title: String(title).slice(0, 120), body: String(body).slice(0, 500), data, fake: !!fake };
    if (this.queue) this.queue.push(n); else this.emit('notify', n);
  }

  /**
   * Classe les survivants selon le nombre d'éliminations (décroissant),
   * puis en cas d'égalité par rapidité moyenne dans le temps (dernier kill atteint le plus tôt).
   */
  rankSurvivors(survivors) {
    const kills = p => (p.state && p.state.kills) || 0;
    const speed = p => (kills(p) > 0 && p.state && p.state.lastKillAt) ? p.state.lastKillAt : Infinity;
    const sorted = [...survivors].sort((a, b) => (kills(b) - kills(a)) || (speed(a) - speed(b)));
    let rank = 0;
    return sorted.map((p, i) => {
      const prev = sorted[i - 1];
      const same = prev && kills(prev) === kills(p) && (kills(p) === 0 || speed(prev) === speed(p));
      if (!same) rank = i + 1;
      return { player: p, rank, kills: kills(p) };
    });
  }

  changed(sessionId) { this.emit('changed', sessionId); }

  // ── Horloge des modules ──────────────────────────────────────────
  startTicker() {
    if (this.ticker) return;
    this.ticker = setInterval(() => {
      for (const s of Q.running.all()) {
        const mod = modules[s.game_code];
        if (!mod || !mod.tick) continue;
        try { if (this.tx(() => mod.tick(this.ctx(s), Date.now()))) this.changed(s.id); }
        catch (err) { console.error('  ⚠️  tick ' + s.code + ' :', err.message); }
      }
    }, 5000);
    this.ticker.unref();
  }

  /** Un passage d'horloge immédiat (tests). */
  tickNow(now = Date.now()) {
    for (const s of Q.running.all()) {
      const mod = modules[s.game_code];
      if (mod && mod.tick && this.tx(() => mod.tick(this.ctx(s), now))) this.changed(s.id);
    }
  }
}

const engine = new Engine();

module.exports = { engine, EngineError, normalizeCode, CODE_ALPHABET, LIVE, MULTI_GAMES };
