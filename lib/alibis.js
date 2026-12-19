/**
 * lib/alibis.js — bibliothèque d'alibis : lecture, validation, enregistrement, génération par l'IA.
 *
 * Un alibi « full » a un texte et des questions préparées (réponse dans le texte) ou imprévues ;
 * un alibi « blind » (duel à l'aveugle, phase 3) a un pitch de deux lignes et des questions imprévues.
 * Visibilité : un alibi privé ne sert qu'à son auteur ; public et « system » servent à tous.
 * Le choix dans le salon ne montre que le titre et le thème : jamais le texte (aucun spoil).
 */
'use strict';

const { db } = require('../db/connection');

const LIMITS = {
  title: [3, 80], theme: [2, 40], fullStory: [50, 3000], blindStory: [10, 400], question: [3, 200], answer: [0, 300], questions: [4, 20],
};

const Q = {
  byId: db.prepare('SELECT * FROM alibis WHERE id = ?'),
  questions: db.prepare('SELECT id, position, kind, question, expected_answer FROM alibi_questions WHERE alibi_id = ? ORDER BY position'),
  mine: db.prepare(`SELECT a.id, a.kind, a.title, a.theme, a.source, a.visibility, a.updated_at,
      (SELECT COUNT(*) FROM alibi_questions q WHERE q.alibi_id = a.id) AS questions
    FROM alibis a WHERE a.author_user_id = ? ORDER BY a.updated_at DESC`),
  usable: db.prepare(`SELECT a.id, a.kind, a.title, a.theme, a.source, a.author_user_id,
      (SELECT COUNT(*) FROM alibi_votes v WHERE v.alibi_id = a.id) AS votes
    FROM alibis a WHERE a.visibility = 'public' OR a.source = 'system' OR a.author_user_id = ?
    ORDER BY votes DESC, a.id`),
  insert: db.prepare(`INSERT INTO alibis (author_user_id, kind, title, theme, story, source, visibility, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  update: db.prepare('UPDATE alibis SET kind = ?, title = ?, theme = ?, story = ?, visibility = ?, updated_at = ? WHERE id = ?'),
  clearQuestions: db.prepare('DELETE FROM alibi_questions WHERE alibi_id = ?'),
  addQuestion: db.prepare('INSERT INTO alibi_questions (alibi_id, position, kind, question, expected_answer) VALUES (?, ?, ?, ?, ?)'),
  remove: db.prepare('DELETE FROM alibis WHERE id = ? AND author_user_id = ?'),
  community: db.prepare(`SELECT a.id, a.kind, a.title, a.theme, a.source,
      COALESCE(u.display_name, 'Agence') AS author,
      (SELECT COUNT(*) FROM alibi_votes v WHERE v.alibi_id = a.id) AS votes,
      EXISTS(SELECT 1 FROM alibi_votes v WHERE v.alibi_id = a.id AND v.user_id = ?) AS voted
    FROM alibis a
    LEFT JOIN users u ON u.id = a.author_user_id
    WHERE a.visibility = 'public'
    ORDER BY votes DESC, a.updated_at DESC LIMIT 50`),
  hasVote: db.prepare('SELECT 1 FROM alibi_votes WHERE alibi_id = ? AND user_id = ?'),
  addVote: db.prepare('INSERT OR IGNORE INTO alibi_votes (alibi_id, user_id, created_at) VALUES (?, ?, ?)'),
  delVote: db.prepare('DELETE FROM alibi_votes WHERE alibi_id = ? AND user_id = ?'),
  voteCount: db.prepare('SELECT COUNT(*) AS n FROM alibi_votes WHERE alibi_id = ?'),
};

class AlibiError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

const clean = s => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
const cleanText = s => String(s == null ? '' : s).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').replace(/\n{3,}/g, '\n\n').trim();

function within(value, [min, max], label) {
  if (value.length < min) throw new AlibiError(label + ' : au moins ' + min + ' caractères.');
  if (value.length > max) throw new AlibiError(label + ' : au plus ' + max + ' caractères.');
  return value;
}

/** Valide et normalise une saisie (formulaire ou IA). Renvoie { kind, title, theme, story, visibility, questions }. */
function validate(input) {
  const kind = input.kind === 'blind' ? 'blind' : 'full';
  const title = within(clean(input.title), LIMITS.title, 'Titre');
  const theme = within(clean(input.theme), LIMITS.theme, 'Thème');
  const story = within(cleanText(input.story), kind === 'blind' ? LIMITS.blindStory : LIMITS.fullStory, kind === 'blind' ? 'Pitch' : 'Texte de l’alibi');
  const visibility = input.visibility === 'public' ? 'public' : 'private';
  if (!Array.isArray(input.questions)) throw new AlibiError('Ajoute des questions.');
  const questions = input.questions.map((q, i) => {
    const question = within(clean(q && q.question), LIMITS.question, 'Question ' + (i + 1));
    const qkind = kind === 'blind' ? 'improvised' : (q && q.kind === 'improvised' ? 'improvised' : 'prepared');
    const answer = within(clean(q && q.answer), LIMITS.answer, 'Réponse ' + (i + 1));
    if (qkind === 'prepared' && !answer) throw new AlibiError('Question ' + (i + 1) + ' : une question préparée a sa réponse dans le texte, indique-la.');
    return { kind: qkind, question, answer };
  });
  if (questions.length < LIMITS.questions[0] || questions.length > LIMITS.questions[1]) {
    throw new AlibiError('Entre ' + LIMITS.questions[0] + ' et ' + LIMITS.questions[1] + ' questions.');
  }
  if (/[<>]/.test(title + theme)) throw new AlibiError('Les caractères < et > ne sont pas acceptés dans le titre et le thème.');
  return { kind, title, theme, story, visibility, questions };
}

function save(authorId, data, { source = 'user', id = null } = {}) {
  const now = Date.now();
  return db.transaction(() => {
    let alibiId = id;
    if (id) Q.update.run(data.kind, data.title, data.theme, data.story, data.visibility, now, id);
    else alibiId = Q.insert.run(authorId, data.kind, data.title, data.theme, data.story, source, data.visibility, now, now).lastInsertRowid;
    Q.clearQuestions.run(alibiId);
    data.questions.forEach((q, i) => Q.addQuestion.run(alibiId, i + 1, q.kind, q.question, q.answer));
    return Number(alibiId);
  })();
}

/** Alibi complet pour son auteur (édition). */
function full(id) {
  const a = Q.byId.get(Number(id));
  if (!a) return null;
  return { ...a, questions: Q.questions.all(a.id).map(q => ({ id: q.id, kind: q.kind, question: q.question, answer: q.expected_answer })) };
}

/**
 * Alibis utilisables par un hôte, avec « Déjà joué » si l'un des membres du salon l'a déjà joué.
 * Seulement titre, thème, type, origine : jamais le texte.
 */
function usableFor(hostUserId, memberUserIds) {
  const ids = memberUserIds.filter(Boolean);
  const played = new Set(ids.length ? db.prepare(`SELECT DISTINCT alibi_id FROM alibi_plays WHERE user_id IN (${ids.map(() => '?').join(',')})`)
    .all(...ids).map(r => r.alibi_id) : []);
  return Q.usable.all(hostUserId).map(a => ({ id: a.id, kind: a.kind, title: a.title, theme: a.theme,
    source: a.source, mine: a.author_user_id === hostUserId, played: played.has(a.id), votes: a.votes || 0 }));
}

function markPlayed(userIds, alibiIds, sessionId) {
  const ins = db.prepare('INSERT OR IGNORE INTO alibi_plays (user_id, alibi_id, session_id, played_at) VALUES (?, ?, ?, ?)');
  const now = Date.now();
  for (const u of userIds) for (const a of alibiIds) if (u && a) ins.run(u, a, sessionId, now);
}

/** Transforme la réponse JSON de l'IA en saisie validable. */
function fromAi(kind, json) {
  if (!json || typeof json !== 'object') throw new AlibiError('Réponse de l’IA inattendue.', 502);
  if (kind === 'blind') {
    return validate({ kind: 'blind', title: json.title, theme: json.theme, story: json.pitch || json.story, visibility: 'private',
      questions: (Array.isArray(json.questions) ? json.questions : []).slice(0, 20).map(q => ({ question: typeof q === 'string' ? q : q && q.question })) });
  }
  return validate({ kind: 'full', title: json.title, theme: json.theme, story: json.story, visibility: 'private',
    questions: (Array.isArray(json.questions) ? json.questions : []).slice(0, 20).map(q => ({
      kind: /pr[ée]par/i.test(String(q && (q.type || q.kind))) ? 'prepared' : 'improvised',
      question: q && q.question, answer: q && q.answer,
    })).map(q => (q.kind === 'prepared' && !clean(q.answer) ? { ...q, kind: 'improvised' } : q)) });
}

function toggleVote(alibiId, userId) {
  const a = Q.byId.get(Number(alibiId));
  if (!a || a.visibility !== 'public') throw new AlibiError('Alibi introuvable ou privé.', 404);
  const exists = !!Q.hasVote.get(a.id, userId);
  if (exists) Q.delVote.run(a.id, userId);
  else Q.addVote.run(a.id, userId, Date.now());
  return { voted: !exists, votes: Q.voteCount.get(a.id).n };
}

module.exports = {
  AlibiError, LIMITS, validate, save, full, usableFor, markPlayed, fromAi, toggleVote,
  community: userId => Q.community.all(userId).map(a => ({ ...a, voted: !!a.voted })),
  mine: userId => Q.mine.all(userId),
  questions: id => Q.questions.all(id),
  get: id => Q.byId.get(Number(id)),
  remove: (id, userId) => Q.remove.run(Number(id), userId).changes > 0,
};
