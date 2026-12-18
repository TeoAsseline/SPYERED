/**
 * routes/alibis.js — l'atelier d'alibis (/api/alibis) : mes alibis, créer, modifier, supprimer,
 * générer avec l'IA. Tout compte connecté peut créer ; générer exige une adresse confirmée.
 */
'use strict';

const express = require('express');
const { requireLogin, requireVerified } = require('../middleware/auth');
const { rateLimit } = require('../lib/rate-limit');
const alibis = require('../lib/alibis');
const gemini = require('../lib/gemini');
const { db } = require('../db/connection');

const router = express.Router();
router.use(requireLogin);

const MAX_PER_USER = 200;

const fail = (res, err, next) => {
  if (err instanceof alibis.AlibiError || err instanceof gemini.AiError) return res.status(err.status).json({ error: err.message });
  next(err);
};

router.get('/', (req, res) => {
  res.json({ alibis: alibis.mine(req.user.id), limits: alibis.LIMITS });
});

router.get('/public', (req, res) => {
  res.json({ alibis: alibis.community(req.user.id) });
});

router.post('/:id/vote', (req, res, next) => {
  try {
    res.json(alibis.toggleVote(req.params.id, req.user.id));
  } catch (err) { fail(res, err, next); }
});

router.get('/:id', (req, res) => {
  const a = alibis.full(req.params.id);
  // Seul l'auteur relit le texte complet d'un alibi (les autres ne voient jamais le texte hors partie).
  if (!a || a.author_user_id !== req.user.id) return res.status(404).json({ error: 'Alibi introuvable.' });
  res.json({ alibi: a });
});

const writeLimiter = rateLimit({ windowMs: 60_000, max: 20, key: req => 'alibi:' + req.user.id });

router.post('/', writeLimiter, (req, res, next) => {
  try {
    if (alibis.mine(req.user.id).length >= MAX_PER_USER) return res.status(409).json({ error: 'Tu as atteint ' + MAX_PER_USER + ' alibis.' });
    const id = alibis.save(req.user.id, alibis.validate(req.body || {}));
    res.status(201).json({ id });
  } catch (err) { fail(res, err, next); }
});

router.put('/:id', writeLimiter, (req, res, next) => {
  try {
    const a = alibis.get(req.params.id);
    if (!a || a.author_user_id !== req.user.id) return res.status(404).json({ error: 'Alibi introuvable.' });
    alibis.save(req.user.id, alibis.validate(req.body || {}), { id: a.id });
    res.json({ ok: true });
  } catch (err) { fail(res, err, next); }
});

router.delete('/:id', (req, res, next) => {
  try {
    const a = alibis.get(req.params.id);
    if (!a || a.author_user_id !== req.user.id) return res.status(404).json({ error: 'Alibi introuvable.' });
    // Un alibi déjà joué reste en base (historique des parties) : on le rend seulement privé et invisible.
    const played = db.prepare('SELECT 1 FROM alibi_plays WHERE alibi_id = ? LIMIT 1').get(a.id);
    if (played) {
      db.prepare("UPDATE alibis SET visibility = 'private', author_user_id = NULL, updated_at = ? WHERE id = ?").run(Date.now(), a.id);
    } else {
      alibis.remove(a.id, req.user.id);
    }
    res.json({ ok: true });
  } catch (err) { fail(res, err, next); }
});

const aiLimiter = rateLimit({ windowMs: 60_000, max: 5, key: req => 'alibi-ai:' + req.user.id });

/** Génère un alibi avec l'IA et l'enregistre (privé, à l'auteur) ; renvoie son titre et son thème seulement. */
router.post('/generate', requireVerified, aiLimiter, async (req, res, next) => {
  try {
    const cfg = JSON.parse(db.prepare("SELECT config_json FROM game_types WHERE code = 'alibi'").get().config_json || '{}');
    if (cfg.aiAlibis === false) return res.status(403).json({ error: 'La génération d’alibis par l’IA est désactivée par l’Agence.' });
    const kind = req.body && req.body.kind === 'blind' ? 'blind' : 'full';
    const theme = String((req.body && req.body.theme) || '').replace(/[<>{}]/g, '').trim().slice(0, 60);
    const input = (theme ? 'Thème souhaité : ' + theme + '. ' : 'Thème libre, original. ') + 'Langue : français.';
    const { json } = await gemini.generate(kind === 'blind' ? 'alibi_blind' : 'alibi', input, { userId: req.user.id });
    const data = alibis.fromAi(kind, json);
    const id = alibis.save(req.user.id, data, { source: 'ai' });
    res.status(201).json({ id, title: data.title, theme: data.theme, kind });
  } catch (err) {
    if (err instanceof alibis.AlibiError) return res.status(502).json({ error: 'L’IA a proposé un alibi incomplet (' + err.message + ') Réessaie.' });
    fail(res, err, next);
  }
});

module.exports = router;
