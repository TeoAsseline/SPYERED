/**
 * lib/security-headers.js — en-têtes de sécurité posés sur toutes les réponses.
 *
 * CSP stricte : aucun script ni style en ligne, aucun CDN. Tout est servi par l'app.
 * Conséquence pour le front : pas d'attribut style="…" ni de onclick="…" dans le HTML ;
 * les styles passent par des classes, les événements par addEventListener.
 */
'use strict';

/** @param {string} [extraScriptSrc] seul tiers autorisé : Cloudflare Turnstile, s'il est configuré. */
function buildCsp(extraScriptSrc = '') {
  const extra = extraScriptSrc ? ' ' + extraScriptSrc : '';
  return [
    "default-src 'self'",
    "script-src 'self'" + extra,
    "frame-src 'self'" + extra,          // Turnstile s'affiche dans une iframe
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "connect-src 'self'",                // couvre aussi ws:/wss: vers la même origine (CSP niveau 3)
    "worker-src 'self'",                 // service worker
    "manifest-src 'self'",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

const CSP = buildCsp();

function securityHeaders({ prod, extraScriptSrc = '' }) {
  const csp = buildCsp(extraScriptSrc);
  return (req, res, next) => {
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    // camera=(self) : les quêtes photo du Dossier Croisé utilisent l'appareil photo.
    res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), payment=(), camera=(self)');
    if (prod) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  };
}

module.exports = { securityHeaders, buildCsp, CSP };
