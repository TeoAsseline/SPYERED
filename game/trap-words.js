/**
 * game/trap-words.js — tirage des mots pièges (Foulard Rouge, Dossier Croisé).
 * Un mot n'est pas servi deux fois dans la même partie tant qu'il en reste d'autres.
 */
'use strict';

const crypto = require('crypto');
const { db } = require('../db/connection');

// Mots de secours si l'Agence n'a aucun mot piège actif.
const FALLBACK_WORDS = ['parapluie', 'kangourou', 'trampoline', 'moustache', 'saxophone', 'boussole', 'pistache', 'igloo'];
const Q = { words: db.prepare('SELECT word FROM trap_words WHERE enabled = 1') };

/** Tire un mot et le note dans state.usedWords (l'état de la partie). */
function drawWord(state) {
  const all = Q.words.all().map(r => r.word);
  const pool = all.length ? all : FALLBACK_WORDS;
  const used = new Set(state.usedWords || []);
  const fresh = pool.filter(w => !used.has(w));
  const list = fresh.length ? fresh : pool;
  const word = list[crypto.randomInt(list.length)];
  state.usedWords = [...used, word].slice(-500);
  return word;
}

module.exports = { drawWord, FALLBACK_WORDS };
