/**
 * tests/helpers.js — démarre une vraie instance de SPYERED sur une base temporaire.
 * Aucune dépendance de test : node:test et fetch.
 */
'use strict';

const { spawn } = require('child_process');
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const net  = require('net');

const ROOT = path.join(__dirname, '..');

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
    srv.on('error', reject);
  });
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'spyered-test-'));
}

/** Lance server.js ; renvoie { url, stop(), dir, env, logs(), child }. */
async function startServer(extraEnv = {}, dir = null) {
  const port = await freePort();
  dir = dir || tempDir();
  const env = {
    ...process.env,
    NODE_ENV: 'test',
    PORT: String(port),
    HOST: '127.0.0.1',
    BASE_URL: 'http://127.0.0.1:' + port,
    SESSION_SECRET: 'test-secret-'.padEnd(64, 'x'),
    DB_PATH: path.join(dir, 'test.db'),
    TOTP_ENC_KEY: Buffer.alloc(32, 7).toString('base64'),
    SMTP_HOST: '',
    PWNED_CHECK: 'false',
    SECURITY_NPM_AUDIT: 'false',
    EMAIL_DNS_CHECK: 'false',
    TURNSTILE_SITE_KEY: '',
    AUTH_LIMIT_PER_10MIN: '1000',
    ...extraEnv,
  };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', d => { logs += d; });
  child.stderr.on('data', d => { logs += d; });

  const url = 'http://127.0.0.1:' + port;
  const deadline = Date.now() + 15_000;
  for (;;) {
    try {
      const r = await fetch(url + '/health');
      if (r.ok) break;
    } catch (_) { /* pas encore prêt */ }
    if (child.exitCode !== null || Date.now() > deadline) {
      throw new Error('Le serveur de test ne démarre pas :\n' + logs);
    }
    await new Promise(r => setTimeout(r, 100));
  }

  const stop = (signal = 'SIGTERM') => new Promise(resolve => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once('exit', () => resolve());
    child.kill(signal);
  });
  return { url, stop, dir, env, logs: () => logs, child };
}

/** Lance server.js et attend sa sortie (pour tester un refus de démarrer). */
function runUntilExit(extraEnv = {}, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    const dir = tempDir();
    const env = { ...process.env, PORT: '0', HOST: '127.0.0.1', DB_PATH: path.join(dir, 'test.db'), ...extraEnv };
    const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let logs = '';
    child.stdout.on('data', d => { logs += d; });
    child.stderr.on('data', d => { logs += d; });
    const timer = setTimeout(() => { child.kill(); reject(new Error('Le serveur aurait dû s\'arrêter :\n' + logs)); }, timeoutMs);
    child.on('exit', code => { clearTimeout(timer); resolve({ code, logs }); });
  });
}

/** Petit client HTTP qui garde son cookie de session (comme un navigateur). */
function client(base) {
  let cookie = '';
  async function req(method, url, body, headers = {}) {
    const opts = { method, headers: { ...headers }, redirect: 'manual' };
    if (cookie) opts.headers.cookie = cookie;
    if (body !== undefined) {
      opts.headers['content-type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    // Les requêtes qui modifient quelque chose viennent du site lui-même (contrôle d'origine).
    if (method !== 'GET' && !('origin' in opts.headers)) opts.headers.origin = base;
    const res = await fetch(base + url, opts);
    for (const c of res.headers.getSetCookie()) {
      const pair = c.split(';')[0];
      const name = pair.split('=')[0];
      const rest = cookie.split('; ').filter(x => x && !x.startsWith(name + '='));
      cookie = [...rest, pair].join('; ');
    }
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : await res.text();
    return { status: res.status, data, headers: res.headers };
  }
  return {
    get: (u, h) => req('GET', u, undefined, h),
    post: (u, b, h) => req('POST', u, b === undefined ? {} : b, h),
    patch: (u, b) => req('PATCH', u, b),
    del: (u, h) => req('DELETE', u, undefined, h),
    get cookie() { return cookie; },
  };
}

const PASSWORD = 'une phrase de passe solide 42';

/** Jeton d'un lien renvoyé en devLink (hors production, sans SMTP). */
const tokenOf = devLink => String(devLink || '').split('/lien/')[1];

/** Inscription + confirmation par le lien (même navigateur) : renvoie un client connecté. */
async function registerAndLogin(base, username, password = PASSWORD) {
  const c = client(base);
  const email = username.toLowerCase() + '@example.org';
  const reg = await c.post('/api/auth/register', { username, displayName: 'Agent ' + username, email, password });
  if (reg.status !== 201 || !reg.data.devLink) throw new Error('Inscription : ' + JSON.stringify(reg.data));
  const token = tokenOf(reg.data.devLink);
  const page = await c.get('/lien/' + token);
  if (!/data-mode="continue"/.test(page.data)) throw new Error('La page du lien devrait proposer « Continuer »');
  const confirm = await c.post('/lien/' + token);
  if (confirm.status !== 303) throw new Error('Confirmation : ' + confirm.status);
  const me = await c.get('/api/auth/me');
  if (!me.data.user) throw new Error('Pas connecté après confirmation');
  return { c, email, password, user: me.data.user };
}

module.exports = { startServer, runUntilExit, tempDir, client, registerAndLogin, tokenOf, PASSWORD, ROOT };
