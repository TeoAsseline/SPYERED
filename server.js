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

const fs          = require('fs');
const path        = require('path');
const http        = require('http');
const express     = require('express');
const compression = require('compression');
const session     = require('express-session');
const SqliteStore = require('better-sqlite3-session-store')(session);

const PROD     = process.env.NODE_ENV === 'production';
const PORT     = parseInt(process.env.PORT || '7800', 10);
// En production, l'app n'écoute que derrière le reverse proxy : exposée directement,
// n'importe qui pourrait forger X-Forwarded-For (trust proxy) et contourner les limiteurs.
const HOST     = process.env.HOST || (PROD ? '127.0.0.1' : '0.0.0.0');
const PUBLIC   = path.join(__dirname, 'public');

// ── Garde-fous de démarrage ──────────────────────────────────────
function refuse(message) {
  console.error('\n  ❌ ' + message + ' — refus de démarrer en production.\n');
  process.exit(1);
}
if (PROD && !/^https:\/\//.test(process.env.BASE_URL || '')) refuse('BASE_URL manquant ou pas en https:// dans .env');
if (PROD && (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32
  || process.env.SESSION_SECRET.includes('change-moi'))) {
  refuse('SESSION_SECRET manquant, trop court ou laissé par défaut dans .env');
}
if (PROD && Buffer.from(process.env.TOTP_ENC_KEY || '', 'base64').length !== 32) {
  refuse('TOTP_ENC_KEY manquante ou invalide dans .env (32 octets en base64 ; la 2FA des admins en dépend)');
}

// ── Base de données ──────────────────────────────────────────────
const { db, applied } = require('./db/connection');
if (applied.length) console.log('  🗄️   Migrations appliquées : ' + applied.join(', '));

const { BASE_URL } = require('./lib/url');
const { securityHeaders } = require('./lib/security-headers');
const { ASSET_VERSION, COMMIT, createRenderer } = require('./lib/assets');
const android = require('./lib/android');
const site = require('./lib/site');
const { TURNSTILE_ENABLED } = require('./lib/turnstile');
const { rateLimit } = require('./lib/rate-limit');
const { loadUser, requireLogin, sameOrigin } = require('./middleware/auth');
const users = require('./db/users');
const questPhotos = require('./lib/quest-photos');
const authRouter = require('./routes/auth');
const stats = require('./lib/stats');
const security = require('./lib/security-check');
const realtime = require('./game/realtime');
const { engine } = require('./game/engine');
const sessionRoutes = require('./routes/sessions');

// ── Application ──────────────────────────────────────────────────
const app = express();
app.set('trust proxy', 1);           // derrière le reverse proxy Apache du VPS
app.disable('x-powered-by');

app.use(securityHeaders({ prod: PROD, extraScriptSrc: TURNSTILE_ENABLED ? 'https://challenges.cloudflare.com' : '' }));

// Mesure du trafic (compteurs en mémoire, sans cookie) : avant tout le reste pour tout compter.
app.use(stats.middleware);

// Compression des réponses texte. COMPRESSION=false si Apache compresse déjà (mod_deflate).
if (process.env.COMPRESSION !== 'false') app.use(compression());

const partial = name => fs.readFileSync(path.join(PUBLIC, 'partials', name + '.html'), 'utf8').trim();
const ANDROID = android.config();      // lève une erreur au démarrage si une variable Android est invalide
const renderPage = createRenderer({ publicDir: PUBLIC, baseUrl: BASE_URL, prod: PROD,
  vars: { APK_DOWNLOAD: android.downloadBlock(ANDROID),
    APP_NAV: partial('app-nav'), SITE_HEADER: partial('site-header'), SITE_FOOTER: partial('site-footer') } });
const page = file => (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');      // ETag posé par Express : revalidation rapide
  res.type('html').send(renderPage(file));
};

// Application Android (TWA) : preuve de lien entre le site et l'APK signé.
app.get('/.well-known/assetlinks.json', (req, res) => {
  const links = android.assetLinks(ANDROID);
  if (!links) return res.status(404).json({ error: 'Application Android non configurée.' });
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.json(links);
});

// Une page servie à deux adresses se concurrence elle-même : les pages n'existent que sans « .html ».
app.get('/index.html', (req, res) => res.redirect(301, '/'));
app.get(/\.html$/, (req, res) => res.status(404).type('html').send(renderPage('404.html')));

// ── Fichiers à gabarit : référencement et service worker ─────────
const sendTemplate = (file, type, cache) => (req, res) => {
  res.setHeader('Cache-Control', cache);
  res.type(type).send(require('fs').readFileSync(path.join(PUBLIC, file), 'utf8')
    .replaceAll('{{BASE_URL}}', BASE_URL).replaceAll('{{ASSET_VERSION}}', ASSET_VERSION)
    .replaceAll('{{DEV}}', String(!PROD)));
};
app.get('/robots.txt', sendTemplate('robots.txt', 'text/plain', 'public, max-age=3600'));
// Le service worker doit être revérifié à chaque visite pour que les mises à jour arrivent vite.
app.get('/sw.js', sendTemplate('sw.js', 'application/javascript', 'no-cache'));
app.get('/sitemap.xml', (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.type('application/xml').send(site.sitemap(BASE_URL, PUBLIC));
});
app.get('/manifest.webmanifest', (req, res, next) => { res.type('application/manifest+json'); next(); });

// ── Santé ────────────────────────────────────────────────────────
// Public : juste « ça répond ». Le détail reste réservé à la machine elle-même (deploy.sh, hub).
app.get(['/health', '/api/health'], (req, res) => {
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
    && !req.headers['x-forwarded-for'];
  res.setHeader('Cache-Control', 'no-store');
  if (!local) return res.json({ ok: true });
  const live = db.prepare("SELECT COUNT(*) AS n FROM game_sessions WHERE status IN ('lobby', 'running', 'paused')").get().n;
  // runningSessions : parties lancées (deploy.sh attend qu'elles soient finies, ou que plus personne ne soit connecté).
  const running = db.prepare("SELECT COUNT(*) AS n FROM game_sessions WHERE status = 'running'").get().n;
  res.json({ ok: true, uptime: Math.round(process.uptime()), commit: COMMIT, activeSessions: live, runningSessions: running,
    ...realtime.liveStats() });
});

// ── Fichiers statiques (avant les sessions : un fichier n'a pas besoin de session) ──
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

// ── Sessions ─────────────────────────────────────────────────────
const sessionMiddleware = session({
  name: 'spyered.sid',
  secret: process.env.SESSION_SECRET || 'dev-secret-non-securise',
  resave: false,
  saveUninitialized: false,
  rolling: true,                     // 30 jours d'inactivité ; 90 jours au plus (middleware/auth.js)
  store: new SqliteStore({ client: db, expired: { clear: true, intervalMs: 15 * 60_000 } }),
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: PROD,                    // HTTPS obligatoire en production
    maxAge: 30 * 24 * 60 * 60_000,
  },
});
app.use(sessionMiddleware);
app.use(loadUser);                   // session validée (session_version, compte suspendu, 90 jours)

/**
 * Garde-fou : derrière un reverse proxy qui ne transmet pas X-Forwarded-Proto, Express croit
 * la requête en clair et refuse de poser le cookie `secure` : toute connexion échoue en boucle,
 * sans message. On nomme le problème une fois dans les journaux.
 */
let proxyWarned = false;
app.use((req, res, next) => {
  if (PROD && !proxyWarned && !req.secure) {
    proxyWarned = true;
    console.error('\n  ⚠️  Le proxy ne transmet pas X-Forwarded-Proto : les connexions échoueront en boucle.');
    console.error('      Apache : RequestHeader set X-Forwarded-Proto expr=%{REQUEST_SCHEME}\n');
  }
  next();
});

app.use(express.json({ limit: '100kb' }));
app.use(sameOrigin([new URL(BASE_URL).origin], { prod: PROD }));   // CSRF : Origin/Referer sur tout POST/PUT/PATCH/DELETE

// Limiteur global : 40 téléphones d'une même soirée partagent souvent une seule IP (box, 4G).
app.use(rateLimit({ windowMs: 60_000, max: 600 }));

// ── API ──────────────────────────────────────────────────────────
app.use('/api/auth', authRouter);
app.use('/api/account', require('./routes/account'));
app.use('/api/sessions', sessionRoutes.sessions);
app.use('/api/notifications', sessionRoutes.notifications);
app.use('/api/push', sessionRoutes.push);
app.use('/api/games', sessionRoutes.games);
app.use('/api/alibis', require('./routes/alibis'));
app.use('/api/dossier', require('./routes/dossier'));
app.use('/api/solo', require('./routes/solo'));

// ── Directeur de l'Agence (admin) ────────────────────────────────
app.use('/admin', require('./routes/admin').createAdminRouter({
  renderPage, port: PORT, host: HOST, trustProxy: app.get('trust proxy'),
}));

// ── Liens reçus par e-mail ───────────────────────────────────────
// Le GET n'affiche qu'une page (bouton « Continuer » ou nouveau mot de passe) ; seul le POST consomme.
const linkLimiter = rateLimit({ windowMs: 10 * 60_000, max: 30 });
app.get('/lien/:token', linkLimiter, authRouter.showLink(renderPage));
app.post('/lien/:token', linkLimiter, authRouter.consumeLink);

// ── Pages ────────────────────────────────────────────────────────
// Site vitrine : accueil, une page par jeu, FAQ (liste unique dans lib/site.js, reprise par le sitemap).
for (const p of site.PAGES) app.get(p.path, page(p.file));
app.get('/connexion', page('connexion.html'));
app.get('/compte', requireLogin, page('compte.html'));
app.get('/app', requireLogin, page('app.html'));
app.get('/partie/:code', requireLogin, page('partie.html'));
app.get('/alibis', requireLogin, page('alibis.html'));
app.get('/solo', requireLogin, page('solo.html'));
app.get('/hors-ligne', page('hors-ligne.html'));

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

// ── Tâches de fond ───────────────────────────────────────────────
function purge() {
  const n = users.purge();
  if (n) console.log('  🧹  ' + n + ' compte(s) jamais confirmé(s) supprimé(s) après 7 jours.');
  try { questPhotos.purgeEnded(); } catch (err) { console.error('  ⚠️  purge des photos :', err.message); }
}
purge();
setInterval(purge, 60 * 60_000).unref();
stats.start();
security.startDepsWatch();

// ── Démarrage ────────────────────────────────────────────────────
const server = http.createServer(app);
realtime.attach(server, { sessionMiddleware, allowedOrigins: [new URL(BASE_URL).origin], prod: PROD });
engine.startTicker();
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
    try { stats.flush(); } catch (_) { /* rien à écrire */ }
    try { db.close(); } catch (_) { /* déjà fermée */ }
    process.exit(0);
  });
  server.closeAllConnections?.();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
