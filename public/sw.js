/* sw.js — service worker de SPYERED.
 *
 * Objectif modeste : rendre l'app installable, instantanée au lancement et polie hors ligne.
 * Une partie est du temps réel : ni l'API, ni socket.io, ni les pages HTML ne sont servies
 * depuis le cache quand le réseau répond. Hors ligne, une page « liaison perdue » s'affiche.
 */
'use strict';

// Remplacé par le serveur à chaque déploiement : un déploiement = un nouveau cache.
const VERSION = 'spyered-{{ASSET_VERSION}}';
const OFFLINE = '/hors-ligne';
// En développement, la version ne change pas à chaque modification : pas de cache des ressources.
const DEV = '{{DEV}}' === 'true';

const SHELL = [
  OFFLINE,
  '/css/spyered.css?v={{ASSET_VERSION}}',
  '/js/common.js?v={{ASSET_VERSION}}',
  '/js/sound.js?v={{ASSET_VERSION}}',
  '/img/logo.svg',
  '/img/logo-mark.svg',
  '/favicon.svg',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(VERSION)
      .then(cache => cache.addAll(SHELL))
      .catch(() => { /* une ressource manquante ne bloque pas l'installation */ })
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket.io/') || url.pathname.startsWith('/lien/')) return;

  // Pages : toujours le réseau ; hors ligne, la page de secours.
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).catch(() => caches.match(OFFLINE)));
    return;
  }

  if (DEV) return;

  // Ressources versionnées et images : le cache d'abord, puis le réseau (et on garde la copie).
  if (/\.(css|js|svg|png|webp|woff2)$/.test(url.pathname)) {
    event.respondWith(
      caches.match(req).then(hit => hit || fetch(req).then(res => {
        if (res.ok && (url.search.includes('v=') || !/\.(css|js)$/.test(url.pathname))) {
          const copy = res.clone();
          caches.open(VERSION).then(c => c.put(req, copy));
        }
        return res;
      })),
    );
  }
});
