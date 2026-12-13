/**
 * tests/socle.test.js — démarrage, santé, en-têtes de sécurité, pages, garde-fous de production.
 */
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, runUntilExit } = require('./helpers');

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });

test('/health répond 200 et le détail reste réservé à la machine locale', async () => {
  const r = await fetch(srv.url + '/health');
  assert.equal(r.status, 200);
  const local = await r.json();
  assert.equal(local.ok, true);
  assert.ok('uptime' in local, 'en local, le détail est donné');

  const proxied = await (await fetch(srv.url + '/health', { headers: { 'x-forwarded-for': '203.0.113.9' } })).json();
  assert.deepEqual(proxied, { ok: true }, 'derrière le proxy, rien d\'autre que ok');
});

test('les en-têtes de sécurité sont présents, CSP sans unsafe-inline', async () => {
  const r = await fetch(srv.url + '/');
  const csp = r.headers.get('content-security-policy');
  assert.ok(csp, 'CSP présente');
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.equal(r.headers.get('x-powered-by'), null);
});

test('la page d\'accueil injecte l\'URL publique et versionne les assets', async () => {
  const r = await fetch(srv.url + '/');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-cache');
  const html = await r.text();
  assert.ok(html.includes(srv.env.BASE_URL + '/'), 'BASE_URL injectée');
  assert.doesNotMatch(html, /\{\{BASE_URL\}\}/);
  assert.match(html, /\/css\/spyered\.css\?v=[\w.-]+/);
  assert.doesNotMatch(html, /\sstyle="|\son\w+="/, 'aucun style ni gestionnaire en ligne (CSP)');
});

test('/index.html redirige vers /', async () => {
  const r = await fetch(srv.url + '/index.html', { redirect: 'manual' });
  assert.equal(r.status, 301);
  assert.equal(r.headers.get('location'), '/');
});

test('le logo, le favicon et les icônes sont servis', async () => {
  for (const p of ['/img/logo.svg', '/favicon.svg', '/icons/icon-512.png', '/icons/icon-maskable-512.png', '/icons/apple-touch-icon.png']) {
    const r = await fetch(srv.url + p);
    assert.equal(r.status, 200, p);
  }
});

test('404 : page HTML pour une page, JSON pour l\'API', async () => {
  const page = await fetch(srv.url + '/nexiste-pas');
  assert.equal(page.status, 404);
  assert.match(await page.text(), /Dossier introuvable/);

  const api = await fetch(srv.url + '/api/nexiste-pas');
  assert.equal(api.status, 404);
  assert.deepEqual(await api.json(), { error: 'Route inconnue.' });
});

test('JSON invalide → 400 propre', async () => {
  const r = await fetch(srv.url + '/api/nexiste-pas', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{pas du json',
  });
  assert.equal(r.status, 400);
  assert.deepEqual(await r.json(), { error: 'JSON invalide.' });
});

test('en production, refus de démarrer sans BASE_URL en https', async () => {
  const { code, logs } = await runUntilExit({
    NODE_ENV: 'production', BASE_URL: 'http://exemple.fr', SESSION_SECRET: 'x'.repeat(64),
  });
  assert.equal(code, 1);
  assert.match(logs, /BASE_URL/);
});

test('en production, refus de démarrer avec le SESSION_SECRET d\'exemple', async () => {
  const { code, logs } = await runUntilExit({
    NODE_ENV: 'production', BASE_URL: 'https://exemple.fr',
    SESSION_SECRET: 'change-moi-avec-une-valeur-aleatoire-de-64-caracteres',
  });
  assert.equal(code, 1);
  assert.match(logs, /SESSION_SECRET/);
});
