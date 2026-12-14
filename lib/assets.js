/**
 * lib/assets.js — version des fichiers front et rendu des pages HTML.
 *
 * Chaque <script src="/js/…"> et <link href="/css/…"> local reçoit ?v=<version> :
 * un déploiement change l'URL, donc aucun téléphone ne garde un ancien script en cache.
 * {{BASE_URL}} est remplacé par l'URL publique (balises canoniques, Open Graph).
 */
'use strict';

const fs   = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

/** Commit déployé (lu dans .git, sans lancer git) : sert à la version des assets et à l'admin. */
function readCommit() {
  try {
    const head = fs.readFileSync(path.join(ROOT, '.git', 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref: ')) return head.slice(0, 8);
    const ref = head.slice(5);
    const loose = path.join(ROOT, '.git', ref);
    if (fs.existsSync(loose)) return fs.readFileSync(loose, 'utf8').trim().slice(0, 8);
    const packed = fs.readFileSync(path.join(ROOT, '.git', 'packed-refs'), 'utf8');
    const line = packed.split('\n').find(l => l.endsWith(' ' + ref));
    return line ? line.slice(0, 8) : 'inconnu';
  } catch (_) {
    return 'inconnu';
  }
}

const COMMIT = readCommit();
// En production : une version par commit. En développement, on ajoute l'heure de démarrage : sinon le
// service worker et le cache du navigateur gardent l'ancien CSS tant que rien n'est commité.
const ASSET_VERSION = require('../package.json').version + '-' + (COMMIT === 'inconnu' ? Date.now().toString(36) : COMMIT)
  + (process.env.NODE_ENV === 'production' ? '' : '-' + Date.now().toString(36));

/** vars : autres marqueurs {{NOM}} → HTML déjà sûr (ex. APK_DOWNLOAD, voir lib/android.js). */
function createRenderer({ publicDir, baseUrl, prod, vars = {} }) {
  const cache = new Map();
  return function renderPage(file) {
    if (prod && cache.has(file)) return cache.get(file);
    const html = fs.readFileSync(path.join(publicDir, file), 'utf8')
      .replaceAll('{{BASE_URL}}', baseUrl)
      .replace(/\{\{([A-Z_]+)\}\}/g, (m, key) => (Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : m))
      .replace(/(<(?:script[^>]*\ssrc|link[^>]*\shref)=")(\/(?:js|css)\/[^"?]+\.(?:js|css))"/g,
        (m, head, url) => head + url + '?v=' + ASSET_VERSION + '"');
    if (prod) cache.set(file, html);
    return html;
  };
}

module.exports = { ASSET_VERSION, COMMIT, createRenderer };
