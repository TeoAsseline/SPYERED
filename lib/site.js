/**
 * lib/site.js — pages publiques du site vitrine (indexées par les moteurs de recherche).
 *
 * Une seule liste sert aux routes (server.js) et au sitemap.xml : ajouter une page ici suffit pour qu'elle
 * soit servie et déclarée à Google. Tout le reste (/app, /partie, /compte…) est l'application, en noindex.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const PAGES = [
  { path: '/', file: 'index.html', priority: '1.0', changefreq: 'weekly' },
  { path: '/jeux/protocole-foulard-rouge', file: 'jeux/foulard-rouge.html', priority: '0.9', changefreq: 'monthly' },
  { path: '/jeux/alibi', file: 'jeux/alibi.html', priority: '0.9', changefreq: 'monthly' },
  { path: '/jeux/operation-dossier-croise', file: 'jeux/dossier-croise.html', priority: '0.9', changefreq: 'monthly' },
  { path: '/jeux/enquete-solo', file: 'jeux/solo.html', priority: '0.8', changefreq: 'monthly' },
  { path: '/faq', file: 'faq.html', priority: '0.7', changefreq: 'monthly' },
];

/** sitemap.xml : date de dernière modification = celle du fichier de la page. */
function sitemap(baseUrl, publicDir) {
  const urls = PAGES.map(p => {
    let lastmod = '';
    try { lastmod = fs.statSync(path.join(publicDir, p.file)).mtime.toISOString().slice(0, 10); } catch (_) { /* absent : sans date */ }
    return '  <url><loc>' + baseUrl + p.path + '</loc>' + (lastmod ? '<lastmod>' + lastmod + '</lastmod>' : '')
      + '<changefreq>' + p.changefreq + '</changefreq><priority>' + p.priority + '</priority></url>';
  });
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    + urls.join('\n') + '\n</urlset>\n';
}

module.exports = { PAGES, sitemap };
