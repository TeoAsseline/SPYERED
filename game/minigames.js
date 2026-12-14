/**
 * game/minigames.js — mini-jeux joués côté serveur (le client n'envoie que ses coups) :
 * morpion contre le bot Spy et décryptage (code à chiffres, bien / mal placés).
 * Utilisés par les quêtes flash de Dossier Croisé et, à l'étape 8, par le solo.
 *
 * Chaque mini-jeu est un état JSON sérialisable : { …, over: null | 'won' | 'lost' | 'draw' }.
 * publicState() retire ce que le joueur ne doit pas voir (le code à trouver).
 */
'use strict';

const crypto = require('crypto');

// ── Morpion ────────────────────────────────────────────────────────
const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];

function winner(board) {
  for (const [a, b, c] of LINES) if (board[a] && board[a] === board[b] && board[a] === board[c]) return board[a];
  return board.every(Boolean) ? 'draw' : null;
}

/** Minimax : score du point de vue de Spy ('O'). */
function minimax(board, turn) {
  const w = winner(board);
  if (w === 'O') return { score: 10 };
  if (w === 'X') return { score: -10 };
  if (w === 'draw') return { score: 0 };
  let best = null;
  for (let i = 0; i < 9; i++) {
    if (board[i]) continue;
    board[i] = turn;
    const { score } = minimax(board, turn === 'O' ? 'X' : 'O');
    board[i] = '';
    const s = score - Math.sign(score);                 // préfère gagner vite et perdre tard
    if (!best || (turn === 'O' ? s > best.score : s < best.score)) best = { score: s, move: i };
  }
  return best;
}

function botMove(board, difficulty) {
  const free = board.map((v, i) => v ? null : i).filter(i => i !== null);
  const random = () => free[crypto.randomInt(free.length)];
  const finishing = mark => {
    for (const i of free) { const b = board.slice(); b[i] = mark; if (winner(b) === mark) return i; }
    return null;
  };
  if (difficulty === 'easy') return crypto.randomInt(3) === 0 ? (finishing('O') ?? random()) : random();
  if (difficulty === 'hard') return crypto.randomInt(10) === 0 ? random() : minimax(board.slice(), 'O').move;
  // Rusé : gagne si possible, bloque sinon, prend le centre, puis au hasard.
  const win = finishing('O');
  if (win !== null) return win;
  const block = finishing('X');
  if (block !== null) return block;
  if (!board[4]) return 4;
  return random();
}

const tictactoe = {
  create(params = {}) {
    return { board: Array(9).fill(''), difficulty: ['easy', 'normal', 'hard'].includes(params.difficulty) ? params.difficulty : 'normal', over: null, round: 1 };
  },
  /** Coup du joueur (X), puis réponse de Spy (O). Un match nul relance une partie. */
  play(state, cell) {
    const i = Number(cell);
    if (state.over) throw new Error('La partie est finie.');
    if (!Number.isInteger(i) || i < 0 || i > 8 || state.board[i]) throw new Error('Case invalide.');
    state.board[i] = 'X';
    let w = winner(state.board);
    if (!w) { state.board[botMove(state.board, state.difficulty)] = 'O'; w = winner(state.board); }
    if (w === 'X') state.over = 'won';
    else if (w === 'O') state.over = 'lost';
    else if (w === 'draw') { state.board = Array(9).fill(''); state.round += 1; state.lastDraw = true; return state; }
    state.lastDraw = false;
    return state;
  },
  publicState: s => ({ board: s.board, over: s.over, round: s.round, lastDraw: !!s.lastDraw, difficulty: s.difficulty }),
};

// ── Décryptage ─────────────────────────────────────────────────────
const decrypt = {
  create(params = {}) {
    const length = Math.min(6, Math.max(3, Number(params.length) || 4));
    const attempts = Math.min(15, Math.max(3, Number(params.attempts) || 8));
    let code = '';
    for (let i = 0; i < length; i++) code += crypto.randomInt(10);
    return { code, length, attempts, tries: [], over: null };
  },
  /** Un essai : chiffres bien placés et mal placés (comme au Mastermind). */
  play(state, guess) {
    const g = String(guess || '').trim();
    if (state.over) throw new Error('Le décryptage est fini.');
    if (!new RegExp('^\\d{' + state.length + '}$').test(g)) throw new Error('Entre ' + state.length + ' chiffres.');
    let good = 0;
    const restCode = [], restGuess = [];
    for (let i = 0; i < state.length; i++) {
      if (g[i] === state.code[i]) good++;
      else { restCode.push(state.code[i]); restGuess.push(g[i]); }
    }
    let misplaced = 0;
    for (const d of restGuess) {
      const k = restCode.indexOf(d);
      if (k >= 0) { misplaced++; restCode.splice(k, 1); }
    }
    state.tries.push({ guess: g, good, misplaced });
    if (good === state.length) state.over = 'won';
    else if (state.tries.length >= state.attempts) state.over = 'lost';
    return state;
  },
  publicState: s => ({ length: s.length, attempts: s.attempts, tries: s.tries, over: s.over, code: s.over ? s.code : undefined }),
};

module.exports = { tictactoe, decrypt, _winner: winner, _botMove: botMove };
