/**
 * tests/vitrine.test.js — site vitrine, référencement, PWA et QG de l'app (étape 2).
 */
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startServer, client, registerAndLogin, PASSWORD, ROOT } = require('./helpers');

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });

const get = p => fetch(srv.url + p, { redirect: 'manual' });

test('la vitrine présente les trois jeux, la vignette et la balise canonique', async () => {
  const html = await (await get('/')).text();
  for (const name of ['Protocole Foulard Rouge', 'Alibi', 'Opération Dossier Croisé']) assert.ok(html.includes(name), name);
  assert.match(html, /property="og:image" content="http[^"]+\/og\.png"/);
  assert.match(html, /rel="canonical" href="http[^"]+\/"/);
  assert.match(html, /rel="manifest"/);
  assert.doesNotMatch(html, /noindex/);
  const og = await get('/og.png');
  assert.equal(og.status, 200);
  assert.equal(og.headers.get('content-type'), 'image/png');
});

test('robots.txt et sitemap.xml pointent vers l\'URL publique', async () => {
  const robots = await (await get('/robots.txt')).text();
  assert.match(robots, /Disallow: \/app/);
  assert.match(robots, /Sitemap: http\S+\/sitemap\.xml/);
  assert.doesNotMatch(robots, /\{\{/);
  const sitemap = await get('/sitemap.xml');
  assert.match(sitemap.headers.get('content-type'), /xml/);
  assert.match(await sitemap.text(), /<loc>http[^<]+\/<\/loc>/);
});

test('PWA : manifeste valide, service worker versionné et page hors ligne', async () => {
  const m = await get('/manifest.webmanifest');
  assert.match(m.headers.get('content-type'), /manifest\+json/);
  const manifest = await m.json();
  assert.equal(manifest.start_url.split('?')[0], '/app');
  assert.ok(manifest.icons.some(i => i.purpose === 'maskable'));
  for (const icon of manifest.icons) assert.equal((await get(icon.src)).status, 200, icon.src);

  const sw = await get('/sw.js');
  assert.equal(sw.headers.get('cache-control'), 'no-cache');
  const code = await sw.text();
  assert.doesNotMatch(code, /\{\{/);
  assert.match(code, /spyered-\d+\.\d+\.\d+-/);
  assert.match(code, /\/api\//, 'l\'API ne passe jamais par le cache');

  const off = await get('/hors-ligne');
  assert.equal(off.status, 200);
  assert.match(await off.text(), /noindex/);
});

test('les pages n\'existent qu\'à une seule adresse (pas de « .html »)', async () => {
  for (const p of ['/app.html', '/compte.html', '/connexion.html']) assert.equal((await get(p)).status, 404, p);
});

test('le QG (/app) exige une connexion, puis devient la page d\'arrivée', async () => {
  const anon = await get('/app');
  assert.equal(anon.status, 302);
  assert.match(anon.headers.get('location'), /^\/connexion\?suite=%2Fapp/);

  await registerAndLogin(srv.url, 'qg_agent');
  const c = client(srv.url);
  const login = await c.post('/api/auth/login', { identifier: 'qg_agent', password: PASSWORD });
  assert.equal(login.data.next, '/app');
  const page = await c.get('/app');
  assert.equal(page.status, 200);
  assert.match(page.data, /noindex/);
  assert.doesNotMatch(page.data, /\sstyle="|\son\w+="/, 'CSP stricte');
});

test('les pages front n\'utilisent ni style ni gestionnaire en ligne', () => {
  const dir = path.join(ROOT, 'public');
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.html'))) {
    const html = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.doesNotMatch(html, /\sstyle="|\son\w+="/, f);
  }
});
