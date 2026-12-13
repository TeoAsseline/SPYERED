/**
 * lib/email.js — validation d'une adresse e-mail réelle.
 *
 * Trois filtres successifs :
 *   1. syntaxe,
 *   2. domaines jetables connus,
 *   3. enregistrement MX du domaine (le domaine sait-il recevoir du courrier ?).
 */
'use strict';

const dns = require('dns').promises;

// Syntaxe volontairement stricte : un seul @, un TLD d'au moins 2 lettres, pas d'espace.
const EMAIL_RE = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

// Boîtes jetables les plus répandues — inutile de viser l'exhaustivité, le test MX fait le reste.
const DISPOSABLE = new Set([
  'yopmail.com', 'yopmail.fr', 'mailinator.com', 'guerrillamail.com', 'guerrillamail.net',
  '10minutemail.com', 'tempmail.com', 'temp-mail.org', 'trashmail.com', 'jetable.org',
  'sharklasers.com', 'getnada.com', 'maildrop.cc', 'throwawaymail.com', 'fakeinbox.com',
  'mohmal.com', 'dispostable.com', 'tempr.email', 'discard.email', 'spam4.me',
  'emailondeck.com', 'mailnesia.com', 'mytemp.email', 'burnermail.io', 'moakt.com',
]);

// Un domaine n'a pas besoin d'être réinterrogé à chaque inscription.
const mxCache = new Map();
const MX_TTL = 6 * 60 * 60 * 1000;
const MX_CACHE_MAX = 5000;
// Purge des entrées expirées : sans elle, la Map grossit à chaque domaine inconnu.
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of mxCache) if (now >= v.until) mxCache.delete(k);
}, 60 * 60 * 1000).unref();

/** Le domaine déclare-t-il un serveur de courrier ? */
async function hasMailServer(domain) {
  const cached = mxCache.get(domain);
  if (cached && Date.now() < cached.until) return cached.ok;

  let ok = true;
  try {
    const records = await Promise.race([
      dns.resolveMx(domain),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000)),
    ]);
    ok = Array.isArray(records) && records.some(r => r.exchange);

    // Certains domaines reçoivent le courrier sur leur enregistrement A, sans MX.
    if (!ok) {
      const a = await dns.resolve4(domain).catch(() => []);
      ok = a.length > 0;
    }
  } catch (err) {
    // NXDOMAIN / ENOTFOUND = le domaine n'existe pas → refus.
    // Panne DNS ou délai dépassé → on laisse passer plutôt que de bloquer une vraie inscription.
    ok = !['ENOTFOUND', 'NXDOMAIN', 'ENODATA'].includes(err.code);
  }

  if (mxCache.size >= MX_CACHE_MAX) mxCache.delete(mxCache.keys().next().value);
  mxCache.set(domain, { ok, until: Date.now() + MX_TTL });
  return ok;
}

/**
 * Valide une adresse.
 * @param {string} raw
 * @returns {Promise<{ok: boolean, email?: string, error?: string}>}
 */
async function validateEmail(raw) {
  const email = String(raw || '').trim().toLowerCase();

  if (!email || email.length > 254)  return { ok: false, error: 'Adresse e-mail invalide.' };
  if (!EMAIL_RE.test(email))         return { ok: false, error: 'Adresse e-mail invalide.' };

  const domain = email.split('@')[1];
  if (DISPOSABLE.has(domain)) {
    return { ok: false, error: 'Les adresses e-mail jetables ne sont pas acceptées.' };
  }

  // EMAIL_DNS_CHECK=false coupe le test MX (tests automatiques hors ligne).
  if (process.env.EMAIL_DNS_CHECK !== 'false' && !await hasMailServer(domain)) {
    return { ok: false, error: 'Ce domaine e-mail n’existe pas ou ne reçoit pas de courrier.' };
  }

  return { ok: true, email };
}

module.exports = { validateEmail, hasMailServer, EMAIL_RE, DISPOSABLE };
