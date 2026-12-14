/**
 * game/solo/case.js — format d'une enquête solo (schema_version 1), validation et lecture de l'IA.
 *
 * Une enquête :
 *   { suspects: [6 × { code_name, cover, outfit, physical, personality, habits }],
 *     culprit: index du coupable, trap_word: mot piège,
 *     duel: [{ prompt: réplique du suspect, replies: [{ text: réponse possible de l'agent, good: bool }] }],
 *     slip: phrase où le suspect lâche le mot piège (facultatif) }
 * Le dossier recherché = les 5 critères du coupable. Aucun autre suspect ne les partage tous.
 *
 * V2 : une nouvelle version du format = un nouveau schema_version, lu ici sans toucher au moteur.
 */
'use strict';

const { TRAITS, TRAIT_LABELS } = require('../../lib/packs');

const SCHEMA_VERSION = 1;
const SUSPECTS = 6;

class CaseError extends Error {
  constructor(message) { super(message); this.status = 400; }
}

const clean = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
function text(v, min, max, label) {
  const s = clean(v);
  if (s.length < min || s.length > max) throw new CaseError(label + ' : entre ' + min + ' et ' + max + ' caractères.');
  if (/[<>]/.test(s)) throw new CaseError(label + ' : les caractères < et > ne sont pas acceptés.');
  return s;
}
const sig = s => TRAITS.map(t => s[t].toLowerCase()).join('|');

/** Valide et normalise une enquête ; lève CaseError. */
function validate(input) {
  const c = input || {};
  const title = text(c.title, 3, 60, 'Titre');
  const theme = text(c.theme, 2, 40, 'Thème');
  if (!Array.isArray(c.suspects) || c.suspects.length !== SUSPECTS) throw new CaseError('Il faut exactement ' + SUSPECTS + ' suspects.');
  const suspects = c.suspects.map((s, i) => {
    const out = { code_name: text(s && s.code_name, 2, 40, 'Suspect ' + (i + 1) + ', nom de code') };
    for (const t of TRAITS) out[t] = text(s && s[t], 2, 80, 'Suspect ' + (i + 1) + ', ' + TRAIT_LABELS[t].toLowerCase());
    return out;
  });
  const culprit = Number(c.culprit);
  if (!Number.isInteger(culprit) || culprit < 0 || culprit >= SUSPECTS) throw new CaseError('Coupable invalide.');
  const wanted = sig(suspects[culprit]);
  if (suspects.some((s, i) => i !== culprit && sig(s) === wanted)) throw new CaseError('Un autre suspect partage les 5 critères du coupable.');
  const trap = text(c.trap_word, 2, 30, 'Mot piège');
  if (!Array.isArray(c.duel) || c.duel.length < 1 || c.duel.length > 6) throw new CaseError('Le duel compte de 1 à 6 échanges.');
  const duel = c.duel.map((d, i) => {
    const prompt = text(d && d.prompt, 5, 300, 'Duel ' + (i + 1) + ', réplique du suspect');
    if (!Array.isArray(d.replies) || d.replies.length < 2 || d.replies.length > 4) throw new CaseError('Duel ' + (i + 1) + ' : 2 à 4 réponses.');
    const replies = d.replies.map((r, k) => ({ text: text(r && r.text, 2, 200, 'Duel ' + (i + 1) + ', réponse ' + (k + 1)), good: !!(r && r.good === true) }));
    if (!replies.some(r => r.good)) throw new CaseError('Duel ' + (i + 1) + ' : il faut au moins une bonne réponse.');
    if (replies.every(r => r.good)) throw new CaseError('Duel ' + (i + 1) + ' : il faut au moins une mauvaise réponse.');
    return { prompt, replies };
  });
  const slip = c.slip ? text(c.slip, 5, 300, 'Aveu') : null;
  return { title, theme, suspects, culprit, trap_word: trap, duel, slip };
}

/** Réponse de l'IA → enquête validée (on tolère « good » en texte). */
function fromAi(json) {
  const j = json || {};
  const duel = Array.isArray(j.duel) ? j.duel.map(d => ({ prompt: d && d.prompt,
    replies: Array.isArray(d && d.replies) ? d.replies.map(r => ({ text: r && r.text, good: r && (r.good === true || r.good === 'true') })) : [] })) : [];
  return validate({ ...j, duel });
}

module.exports = { validate, fromAi, CaseError, SCHEMA_VERSION, SUSPECTS };
