/**
 * lib/packs.js — packs de personnages d'Opération Dossier Croisé.
 *
 * - Un pack = un titre, un thème et des fiches fictives à 5 critères (TRAITS).
 * - Visibles par un hôte : les packs de l'Agence et ceux qu'il a générés. Il n'en voit que le titre,
 *   le thème, le nombre de fiches et un badge « Déjà joué » (un membre de sa partie l'a déjà joué).
 * - L'IA peut créer un pack ou compléter un pack trop petit (fiches marquées generated_extra).
 */
'use strict';

const { db } = require('../db/connection');

const TRAITS = ['cover', 'outfit', 'physical', 'personality', 'habits'];
const TRAIT_LABELS = { cover: 'Couverture', outfit: 'Tenue du soir', physical: 'Physique', personality: 'Personnalité', habits: 'Habitudes' };
const LIMITS = { title: [3, 60], theme: [2, 40], codeName: [2, 40], trait: [2, 80], characters: [4, 12] };

class PackError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const Q = {
  pack: db.prepare('SELECT * FROM character_packs WHERE id = ?'),
  characters: db.prepare('SELECT * FROM characters WHERE pack_id = ? ORDER BY position, id'),
  count: db.prepare('SELECT COUNT(*) AS n FROM characters WHERE pack_id = ?'),
  insertPack: db.prepare('INSERT INTO character_packs (title, theme, author_user_id, source, created_at) VALUES (?, ?, ?, ?, ?)'),
  insertChar: db.prepare(`INSERT INTO characters (pack_id, position, code_name, cover, outfit, physical, personality, habits, generated_extra, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  maxPos: db.prepare('SELECT COALESCE(MAX(position), 0) AS m FROM characters WHERE pack_id = ?'),
  usable: db.prepare(`SELECT p.id, p.title, p.theme, p.source, p.author_user_id,
      (SELECT COUNT(*) FROM characters c WHERE c.pack_id = p.id) AS count
    FROM character_packs p WHERE p.source = 'system' OR p.author_user_id = ? ORDER BY p.source = 'system' DESC, p.id DESC LIMIT 100`),
  playedBy: db.prepare(`SELECT DISTINCT s.pack_id FROM game_sessions s JOIN session_players sp ON sp.session_id = s.id
    WHERE s.pack_id IS NOT NULL AND s.started_at IS NOT NULL AND sp.user_id = ?`),
  setSessionPack: db.prepare('UPDATE game_sessions SET pack_id = ? WHERE id = ?'),
};

const clean = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();

function text(value, [min, max], label) {
  const v = clean(value);
  if (v.length < min || v.length > max) throw new PackError(label + ' : entre ' + min + ' et ' + max + ' caractères.');
  if (/[<>]/.test(v)) throw new PackError(label + ' : les caractères < et > ne sont pas acceptés.');
  return v;
}

function validateCharacter(c, i) {
  if (!c || typeof c !== 'object') throw new PackError('Fiche ' + (i + 1) + ' invalide.');
  const out = { code_name: text(c.code_name, LIMITS.codeName, 'Fiche ' + (i + 1) + ', nom de code') };
  for (const t of TRAITS) out[t] = text(c[t], LIMITS.trait, 'Fiche ' + (i + 1) + ', ' + TRAIT_LABELS[t].toLowerCase());
  return out;
}

/** Fiches proposées par l'IA : on garde les valides, sans doublon de nom de code. */
function charactersFromAi(list, existing = []) {
  if (!Array.isArray(list)) throw new PackError('L’IA n’a pas renvoyé de fiches.');
  const names = new Set(existing.map(c => c.code_name.toLowerCase()));
  const out = [];
  for (const [i, c] of list.entries()) {
    try {
      const v = validateCharacter(c, i);
      if (names.has(v.code_name.toLowerCase())) continue;
      names.add(v.code_name.toLowerCase());
      out.push(v);
    } catch (_) { /* fiche incomplète : ignorée */ }
  }
  return out;
}

function fromAi(json) {
  const title = text(json && json.title, LIMITS.title, 'Titre');
  const theme = text(json && json.theme, LIMITS.theme, 'Thème');
  const characters = charactersFromAi(json && json.characters);
  if (characters.length < LIMITS.characters[0]) throw new PackError('Il faut au moins ' + LIMITS.characters[0] + ' fiches complètes.');
  return { title, theme, characters: characters.slice(0, LIMITS.characters[1]) };
}

function save(authorId, data, source = 'ai') {
  return db.transaction(() => {
    const id = Q.insertPack.run(data.title, data.theme, authorId, source, Date.now()).lastInsertRowid;
    addCharacters(id, data.characters, false);
    return id;
  })();
}

function addCharacters(packId, list, extra = true) {
  let pos = Q.maxPos.get(packId).m;
  const now = Date.now();
  for (const c of list) Q.insertChar.run(packId, ++pos, c.code_name, c.cover, c.outfit, c.physical, c.personality, c.habits, extra ? 1 : 0, now);
}

/** Packs qu'un hôte peut choisir, avec « déjà joué » pour les membres de sa partie. */
function usableFor(hostUserId, memberUserIds = []) {
  const played = new Set();
  for (const uid of memberUserIds) for (const r of Q.playedBy.all(uid)) played.add(r.pack_id);
  return Q.usable.all(hostUserId || 0).map(p => ({ id: p.id, title: p.title, theme: p.theme, count: p.count,
    source: p.source, mine: p.author_user_id === hostUserId, played: played.has(p.id) }));
}

const get = id => Q.pack.get(Number(id)) || null;
const characters = id => Q.characters.all(Number(id));
const count = id => Q.count.get(Number(id)).n;
const setSessionPack = (sessionId, packId) => Q.setSessionPack.run(packId, sessionId);

module.exports = { TRAITS, TRAIT_LABELS, LIMITS, PackError, fromAi, charactersFromAi, save, addCharacters, usableFor, get, characters, count, setSessionPack };
