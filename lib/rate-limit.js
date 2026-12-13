/**
 * lib/rate-limit.js — limiteur de débit en mémoire, par fenêtre fixe.
 *
 * Pour les rafales (inscriptions, envois de liens, API) : rien de secret en jeu, un
 * redémarrage peut remettre les compteurs à zéro. La force brute sur les mots de passe
 * et les codes passe, elle, par lib/throttle.js (persisté).
 *
 * Par défaut la clé est l'IP (IPv6 regroupée par /64) ; `key(req)` permet de compter
 * autrement. Une clé vide laisse passer la requête sans la compter.
 */
'use strict';

const { ipKey } = require('./throttle');

const MAX_KEYS = 50_000;

function rateLimit({ windowMs = 60_000, max = 60, message = 'Trop de requêtes, réessaie dans un instant.', key } = {}) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (now > v.reset) hits.delete(k);
  }, windowMs).unref();

  return (req, res, next) => {
    const k = key ? key(req) : ipKey(req.ip || req.socket.remoteAddress);
    if (!k) return next();
    const now = Date.now();
    const entry = hits.get(k);
    if (!entry || now > entry.reset) {
      // Taille bornée : une rafale de clés différentes ne fait pas grossir la mémoire sans fin.
      if (hits.size >= MAX_KEYS) hits.delete(hits.keys().next().value);
      hits.set(k, { count: 1, reset: now + windowMs });
      return next();
    }
    if (entry.count >= max) {
      res.setHeader('Retry-After', Math.ceil((entry.reset - now) / 1000));
      return res.status(429).json({ error: message });
    }
    entry.count++;
    next();
  };
}

module.exports = { rateLimit };
