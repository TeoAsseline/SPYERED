/**
 * lib/turnstile.js — Cloudflare Turnstile, facultatif, à l'inscription.
 * Actif seulement si TURNSTILE_SITE_KEY et TURNSTILE_SECRET sont dans le .env.
 */
'use strict';

const SITE_KEY = process.env.TURNSTILE_SITE_KEY || '';
const SECRET   = process.env.TURNSTILE_SECRET || '';
const ENABLED  = !!(SITE_KEY && SECRET);

async function verifyTurnstile(token, ip) {
  if (!ENABLED) return true;
  if (!token) return false;
  try {
    const body = new URLSearchParams({ secret: SECRET, response: String(token).slice(0, 2048), remoteip: ip || '' });
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', body, signal: AbortSignal.timeout(5000),
    });
    return !!(await res.json()).success;
  } catch (_) {
    return false;   // Turnstile activé mais injoignable : on refuse (le robot gagnerait sinon)
  }
}

module.exports = { verifyTurnstile, TURNSTILE_SITE_KEY: ENABLED ? SITE_KEY : '', TURNSTILE_ENABLED: ENABLED };
