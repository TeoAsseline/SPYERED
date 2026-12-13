/**
 * server.js — SPYERED
 *
 *   npm start  →  http://localhost:7800
 *
 * Express + SQLite (better-sqlite3). Aucune étape de build : le front est du HTML/CSS/JS
 * vanilla servi tel quel depuis public/.
 */
'use strict';

require('dotenv').config();

const path        = require('path');
const http        = require('http');
const express     = require('express');
const compression = require('compression');

const database = require('./db/database');
const { securityHeaders } = require('./lib/security-headers');
const { ASSET_VERSION, COMMIT, createRenderer } = require('./lib/assets');

const PROD     = process.env.NODE_ENV === 'production';
const PORT     = parseInt(process.env.PORT || '7800', 10);
// En production, l'app n'écoute que derrière le reverse proxy : exposée directement,
// n'importe qui pourrait forger X-Forwarded-For (trust proxy) et contourner les limiteurs.
const HOST     = process.env.HOST || (PROD ? '127.0.0.1' : '0.0.0.0');
const BASE_URL = (process.env.BASE_URL || 'http://localhost:' + PORT).replace(/\/+$/, '');
const PUBLIC   = path.join(__dirname, 'public');

// ── Garde-fous de démarrage ──────────────────────────────────────
function refuse(message) {
  console.error('\n  ❌ ' + message + ' — refus de démarrer en production.\n');
  process.exit(1);
}
if (PROD && !/^https:\/\//.test(BASE_URL)) refuse('BASE_URL manquant ou pas en https:// dans .env');
if (PROD && (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32
  || process.env.SESSION_SECRET.includes('change-moi'))) {
  refuse('SESSION_SECRET manquant, trop court ou laissé par défaut dans .env');
}

// ── Base de données ──────────────────────────────────────────────
const { db, applied } = database.open();
if (applied.length) console.log('  🗄️   Migrations appliquées : ' + applied.join(', '));

// ── Application ──────────────────────────────────────────────────
const app = express();
app.set('trust proxy', 1);           // derrière le reverse proxy Apache du VPS
app.disable('x-powered-by');

app.use(securityHeaders({ prod: PROD }));

// Compression des réponses texte. COMPRESSION=false si Apache compresse déjà (mod_deflate).
if (process.env.COMPRESSION !== 'false') app.use(compression());

app.use(express.json({ limit: '100kb' }));

const renderPage = createRenderer({ publicDir: PUBLIC, baseUrl: BASE_URL, prod: PROD });
const page = file => (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');      // ETag posé par Express : revalidation rapide
  res.type('html').send(renderPage(file));
};

// Une page servie à deux adresses se concurrence elle-même.
app.get('/index.html', (req, res) => res.redirect(301, '/'));

// ── Santé ────────────────────────────────────────────────────────
// Public : juste « ça répond ». Le détail reste réservé à la machine elle-même (deploy.sh, hub).
app.get(['/health', '/api/health'], (req, res) => {
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
    && !req.headers['x-forwarded-for'];
  res.setHeader('Cache-Control', 'no-store');
  if (!local) return res.json({ ok: true });
  res.json({ ok: true, uptime: Math.round(process.uptime()), commit: COMMIT, activeSessions: 0 });
});

// ── Pages ────────────────────────────────────────────────────────
app.get('/', page('index.html'));

// ── Fichiers statiques ───────────────────────────────────────────
// JS/CSS appelés avec ?v=<version> → immuables un an ; le reste → une heure + ETag ; HTML → no-cache.
app.use(express.static(PUBLIC, {
  index: false,
  setHeaders: (res, file) => {
    const req = res.req;
    if (/\.html$/.test(file)) res.setHeader('Cache-Control', 'no-cache');
    else if (PROD && /\.(js|css)$/.test(file) && req.query && req.query.v === ASSET_VERSION) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    } else res.setHeader('Cache-Control', PROD ? 'public, max-age=3600' : 'no-cache');
  },
}));

// ── 404 / erreurs ────────────────────────────────────────────────
app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Route inconnue.' });
  res.status(404).type('html').send(renderPage('404.html'));
});

app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err instanceof SyntaxError && 'body' in err) return res.status(400).json({ error: 'JSON invalide.' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Requête trop volumineuse.' });
  console.error(err);
  res.status(500).json({ error: 'Erreur interne.' });
});

// ── Démarrage ────────────────────────────────────────────────────
const server = http.createServer(app);
server.listen(PORT, HOST, () => {
  console.log('\n  🐈‍⬛  SPYERED en écoute sur http://' + HOST + ':' + PORT + '  (' + (PROD ? 'production' : 'développement') + ')');
  console.log('      URL publique : ' + BASE_URL + '  ·  version ' + ASSET_VERSION + '\n');
});

// ── Arrêt propre ─────────────────────────────────────────────────
let stopping = false;
function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log('\n  ⏹️   ' + signal + ' reçu : arrêt propre…');
  const force = setTimeout(() => process.exit(1), 10_000);
  force.unref();
  server.close(() => {
    try { db.close(); } catch (_) { /* déjà fermée */ }
    process.exit(0);
  });
  server.closeAllConnections?.();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
