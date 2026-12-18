/**
 * routes/solo.js — Dossier Croisé en solo (/api/solo), tout exige d'être connecté.
 *
 *   GET  /              règles, enquêtes disponibles (« déjà jouée », meilleur score), partie en cours
 *   POST /generate      { theme }   nouvelle enquête par l'IA (adresse confirmée)
 *   POST /runs          { caseId }  nouvelle partie (la précédente en cours est abandonnée)
 *   GET  /runs/:id                  vue d'une partie (la sienne), pour l'écran de fin
 *   POST /action        { action, data }  action sur la partie en cours
 */
'use strict';

const express = require('express');
const { requireLogin, requireVerified } = require('../middleware/auth');
const { rateLimit } = require('../lib/rate-limit');
const gemini = require('../lib/gemini');
const solo = require('../game/solo/engine');
const soloCase = require('../game/solo/case');

const router = express.Router();
router.use(requireLogin);

function fail(res, err, next) {
  if (err instanceof solo.SoloError || err instanceof soloCase.CaseError || err instanceof gemini.AiError) {
    return res.status(err.status || 400).json({ error: err.message });
  }
  next(err);
}

router.get('/', (req, res, next) => {
  try {
    const r = solo.rules();
    res.json({ rules: { enabled: r.enabled, timerMin: r.timerMin, maxErrors: r.maxErrors, actions: r.actions, challenges: !!r.challenges,
      duelReplies: r.duelReplies, replySec: r.replySec, verified: !!req.user.email_verified },
    cases: solo.listCases(req.user.id), current: solo.current(req.user.id),
    streak: solo.streak(req.user.id), dailyTop: solo.dailyLeaderboard() });
  } catch (err) { fail(res, err, next); }
});

const aiLimiter = rateLimit({ windowMs: 60_000, max: 5, key: req => 'solo-ai:' + req.user.id });
router.post('/generate', requireVerified, aiLimiter, async (req, res, next) => {
  try {
    if (!solo.rules().enabled) return res.status(403).json({ error: 'Le mode solo est fermé pour le moment.' });
    const theme = String((req.body && req.body.theme) || '').replace(/[<>{}]/g, '').trim().slice(0, 60);
    const input = (theme ? 'Thème souhaité : ' + theme + '. ' : 'Thème libre, original. ') + 'Langue : français.';
    const { json } = await gemini.generate('solo_case', input, { userId: req.user.id });
    let data;
    try { data = soloCase.fromAi(json); } catch (err) { return res.status(502).json({ error: 'L’IA a proposé une enquête incohérente (' + err.message + ') Réessaie.' }); }
    const id = solo.saveCase(data, { source: 'ai', userId: req.user.id });
    res.status(201).json({ id, title: data.title, theme: data.theme });
  } catch (err) { fail(res, err, next); }
});

const playLimiter = rateLimit({ windowMs: 10_000, max: 40, key: req => 'solo:' + req.user.id });

router.post('/runs', playLimiter, (req, res, next) => {
  try {
    solo.start(req.user.id, req.body && req.body.caseId, Date.now(), req.body && req.body.difficulty);
    res.status(201).json({ run: solo.current(req.user.id) });
  } catch (err) { fail(res, err, next); }
});

router.get('/runs/:id', (req, res, next) => {
  try {
    const v = solo.view(req.user.id, req.params.id);
    if (!v) return res.status(404).json({ error: 'Partie introuvable.' });
    res.json({ run: v });
  } catch (err) { fail(res, err, next); }
});

router.post('/action', playLimiter, (req, res, next) => {
  try {
    const { action, data } = req.body || {};
    const out = solo.act(req.user.id, String(action || ''), data);
    res.json({ result: out.result, run: out.view });
  } catch (err) { fail(res, err, next); }
});

module.exports = router;
