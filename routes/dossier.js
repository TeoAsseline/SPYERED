/**
 * routes/dossier.js — ce qu'Opération Dossier Croisé ne peut pas faire par les actions du moteur
 * (corps binaire ou appel lent à l'IA). Monté sur /api/dossier, tout exige d'être connecté.
 *
 *   POST /packs/generate          { theme, count }  nouveau pack par l'IA (adresse confirmée)
 *   POST /packs/extend            { code }          l'hôte complète le pack choisi pour sa partie
 *   POST /:code/photo             image brute       photo de sa quête flash en cours
 *   GET  /:code/photo/:questId                      photo, pour son auteur et son validateur seulement
 */
'use strict';

const express = require('express');
const { db } = require('../db/connection');
const { requireLogin, requireVerified } = require('../middleware/auth');
const { rateLimit } = require('../lib/rate-limit');
const { engine, EngineError } = require('../game/engine');
const dossier = require('../game/modules/dossier');
const packs = require('../lib/packs');
const photos = require('../lib/quest-photos');
const gemini = require('../lib/gemini');

const router = express.Router();
router.use(requireLogin);

function fail(res, err, next) {
  if (err instanceof EngineError || err instanceof packs.PackError || err instanceof gemini.AiError) {
    return res.status(err.status || 400).json({ error: err.message });
  }
  next(err);
}

const aiAllowed = () => {
  const cfg = JSON.parse(db.prepare("SELECT config_json FROM game_types WHERE code = 'dossier'").get().config_json || '{}');
  return cfg.aiPacks !== false;
};
const aiLimiter = rateLimit({ windowMs: 60_000, max: 5, key: req => 'pack-ai:' + req.user.id });
const PACK_FIELDS = 'code_name, cover (couverture), outfit (tenue du soir), physical (physique), personality (personnalité), habits (habitudes)';

/** Nouveau pack (titre, thème et nombre de fiches renvoyés, jamais les fiches). */
router.post('/packs/generate', requireVerified, aiLimiter, async (req, res, next) => {
  try {
    if (!aiAllowed()) return res.status(403).json({ error: 'La génération de packs par l’IA est désactivée par l’Agence.' });
    const theme = String((req.body && req.body.theme) || '').replace(/[<>{}]/g, '').trim().slice(0, 60);
    const count = Math.min(packs.LIMITS.characters[1], Math.max(4, Number(req.body && req.body.count) || 8));
    const input = (theme ? 'Thème souhaité : ' + theme + '. ' : 'Thème libre, original. ') + count + ' personnages. Langue : français.';
    const { json } = await gemini.generate('character_pack', input, { userId: req.user.id });
    let data;
    try { data = packs.fromAi(json); } catch (err) { return res.status(502).json({ error: 'L’IA a proposé un pack incomplet (' + err.message + ') Réessaie.' }); }
    const id = packs.save(req.user.id, data, 'ai');
    res.status(201).json({ id, title: data.title, theme: data.theme, count: data.characters.length });
  } catch (err) { fail(res, err, next); }
});

/** L'hôte complète le pack de sa partie pour qu'il y ait une fiche par joueur. */
router.post('/packs/extend', requireVerified, aiLimiter, async (req, res, next) => {
  try {
    if (!aiAllowed()) return res.status(403).json({ error: 'La génération de packs par l’IA est désactivée par l’Agence.' });
    const s = engine.hosted(req.user, req.body && req.body.code);
    if (s.game_code !== 'dossier' || s.status !== 'lobby') return res.status(409).json({ error: 'Seulement dans le salon d’une partie Dossier Croisé.' });
    const state = JSON.parse(s.state_json || '{}');
    if (!state.packId) return res.status(409).json({ error: 'Choisis d’abord un pack.' });
    const players = db.prepare("SELECT COUNT(*) AS n FROM session_players WHERE session_id = ? AND role = 'player'").get(s.id).n;
    const existing = packs.characters(state.packId);
    const missing = players - existing.length;
    if (missing <= 0) return res.json({ added: 0, count: existing.length });
    const pack = packs.get(state.packId);
    const sample = existing.map(c => ({ code_name: c.code_name, cover: c.cover, outfit: c.outfit, physical: c.physical, personality: c.personality, habits: c.habits }));
    const input = 'Pack « ' + pack.title + ' » (thème : ' + pack.theme + '). Fiches existantes : ' + JSON.stringify(sample)
      + '. Ajoute ' + missing + ' fiche(s) au même format (' + PACK_FIELDS + '), en reprenant certains critères existants pour garder des recoupements. Langue : français.';
    const { json } = await gemini.generate('extra_characters', input, { userId: req.user.id });
    const added = packs.charactersFromAi(json && json.characters, existing).slice(0, missing);
    if (added.length < missing) return res.status(502).json({ error: 'L’IA n’a pas proposé assez de fiches complètes. Réessaie.' });
    packs.addCharacters(state.packId, added, true);
    engine.changed(s.id);
    res.json({ added: added.length, count: existing.length + added.length });
  } catch (err) { fail(res, err, next); }
});

// ── Photos des quêtes ────────────────────────────────────────────
const photoLimiter = rateLimit({ windowMs: 60_000, max: 6, key: req => 'quest-photo:' + req.user.id });

function memberCtx(user, code) {
  const s = engine.session(code);
  const ctx = engine.ctx(s);
  const me = ctx.players.find(p => p.user_id === user.id);
  if (!me) throw new EngineError('Tu ne fais pas partie de cette partie.', 403);
  if (s.game_code !== 'dossier' || s.status !== 'running') throw new EngineError('La partie n’est pas en cours.', 409);
  return { s, ctx, me };
}

router.post('/:code/photo', photoLimiter, express.raw({ type: 'image/*', limit: photos.MAX_BYTES }), async (req, res, next) => {
  try {
    const { s, ctx, me } = memberCtx(req.user, req.params.code);
    const questId = dossier.photoTarget(ctx, me);
    if (!questId) return res.status(409).json({ error: 'Aucune quête photo en cours.' });
    try { await photos.save(s.id, questId, req.body); } catch (err) { return res.status(400).json({ error: err.message }); }
    res.json(engine.action(req.user, s.code, 'questDone', {}));
  } catch (err) { fail(res, err, next); }
});

router.get('/:code/photo/:questId', (req, res, next) => {
  try {
    const { ctx, me } = memberCtx(req.user, req.params.code);
    const file = dossier.photoAccess(ctx, me, req.params.questId);
    if (!file) return res.status(404).json({ error: 'Photo introuvable.' });
    res.set('Cache-Control', 'no-store');
    res.type('image/jpeg').sendFile(file);
  } catch (err) { fail(res, err, next); }
});

module.exports = router;
