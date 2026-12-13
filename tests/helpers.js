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

module.exports = { startServer, runUntilExit, tempDir, ROOT };
