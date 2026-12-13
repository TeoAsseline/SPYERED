/**
 * lib/security-check.js — contrôles de /admin/securite (STANDARDS § 4).
 * Chaque contrôle : { group, label, status: 'ok' | 'warn' | 'ko', detail }.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { db, path: DB_FILE } = require('../db/connection');
const throttle = require('./throttle');
const totp = require('./totp');
const settings = require('./settings');

const ROOT = path.join(__dirname, '..');
const EXAMPLE_SECRETS = ['change-moi', 'dev-secret', 'changeme', 'example', 'exemple'];
const BACKUP_STAMP = '/var/lib/vps-backup/last-success';

// ── npm audit / npm outdated : au démarrage puis chaque jour, résultat en cache ──
let deps = { at: 0, running: false, audit: null, outdatedMajors: null, error: '' };

function runNpm(args) {
  return new Promise(resolve => {
    const win = process.platform === 'win32';
    execFile(win ? 'npm.cmd' : 'npm', args, { cwd: ROOT, timeout: 60_000, maxBuffer: 8 * 1024 * 1024, shell: win },
      (err, stdout) => resolve(stdout || ''));
  });
}

async function refreshDeps() {
  if (process.env.SECURITY_NPM_AUDIT === 'false') {     // tests : aucun appel à npm ni au réseau
    deps = { at: Date.now(), running: false, audit: null, outdatedMajors: null, error: 'npm audit désactivé (SECURITY_NPM_AUDIT=false).' };
    return deps;
  }
  if (deps.running) return deps;
  deps.running = true;
  try {
    const audit = JSON.parse(await runNpm(['audit', '--omit=dev', '--json']) || '{}');
    const v = (audit.metadata && audit.metadata.vulnerabilities) || {};
    let majors = 0;
    try {
      const outdated = JSON.parse(await runNpm(['outdated', '--json', '--omit=dev']) || '{}');
      for (const info of Object.values(outdated)) {
        if (parseInt(String(info.latest || '0'), 10) > parseInt(String(info.current || '0'), 10)) majors++;
      }
    } catch (_) { majors = null; }
    deps = { at: Date.now(), running: false, error: '', outdatedMajors: majors,
      audit: { critical: v.critical || 0, high: v.high || 0, moderate: v.moderate || 0, low: v.low || 0 } };
  } catch (err) {
    deps = { ...deps, at: Date.now(), running: false, error: 'npm audit illisible : ' + err.message };
  }
  return deps;
}

function startDepsWatch() {
  if (process.env.SECURITY_NPM_AUDIT === 'false') return;    // tests : pas d'appel réseau
  setTimeout(() => refreshDeps().catch(() => {}), 20_000).unref();
  setInterval(() => refreshDeps().catch(() => {}), 24 * 3600_000).unref();
}

async function selfHeaders(port) {
  try {
    const res = await fetch('http://127.0.0.1:' + port + '/', { signal: AbortSignal.timeout(3000), redirect: 'manual' });
    return res.headers;
  } catch (_) { return null; }
}

function secretCheck(name, value, min = 32) {
  const v = String(value || '');
  if (!v) return { status: 'ko', detail: name + ' absent du .env.' };
  if (EXAMPLE_SECRETS.some(x => v.toLowerCase().includes(x))) return { status: 'ko', detail: name + ' est encore la valeur d’exemple.' };
  if (v.length < min) return { status: 'warn', detail: name + ' fait moins de ' + min + ' caractères.' };
  return { status: 'ok', detail: name + ' présent (' + v.length + ' caractères).' };
}

/** @param {{req, port:number, prod:boolean, trustProxy:any, host:string}} ctx */
async function runChecks(ctx) {
  const env = process.env;
  const checks = [];
  const add = (group, label, status, detail) => checks.push({ group, label, status, detail });

  // ── Environnement ──
  add('Environnement', 'Mode production', ctx.prod ? 'ok' : 'warn',
    ctx.prod ? 'NODE_ENV=production.' : 'NODE_ENV=' + (env.NODE_ENV || '(vide)') + ' : cookies non « secure », liens renvoyés à l’interface.');
  const sess = secretCheck('SESSION_SECRET', env.SESSION_SECRET);
  add('Environnement', 'Secret de session', sess.status, sess.detail);
  add('Environnement', 'Clé de chiffrement', totp.available() ? 'ok' : 'ko',
    totp.available() ? 'TOTP_ENC_KEY valide (2FA et clé Gemini chiffrées).' : 'TOTP_ENC_KEY absente ou invalide : 2FA et clé Gemini impossibles.');
  add('Environnement', 'URL publique', /^https:\/\//.test(env.BASE_URL || '') ? 'ok' : (ctx.prod ? 'ko' : 'warn'),
    'BASE_URL = ' + (env.BASE_URL || '(vide)'));
  add('Environnement', 'Écoute locale', ['127.0.0.1', '::1', 'localhost'].includes(ctx.host) ? 'ok' : (ctx.prod ? 'ko' : 'warn'),
    'HOST = ' + ctx.host + (ctx.host === '0.0.0.0' ? ' : joignable sans passer par le proxy.' : ''));
  add('Environnement', 'trust proxy', ctx.trustProxy === 1 ? 'ok' : 'ko', 'Valeur : ' + JSON.stringify(ctx.trustProxy));
  const root = typeof process.getuid === 'function' && process.getuid() === 0;
  add('Environnement', 'Utilisateur du processus', root ? 'ko' : 'ok', root
    ? 'Le processus tourne en root : une faille donnerait tout le serveur. Voir TeoAsselineFR/INFRASTRUCTURE.md.'
    : 'Utilisateur non privilégié' + (typeof process.getuid === 'function' ? ' (uid ' + process.getuid() + ').' : '.'));
  add('Environnement', 'E-mails', env.SMTP_HOST ? 'ok' : (ctx.prod ? 'ko' : 'warn'),
    env.SMTP_HOST ? 'SMTP configuré.' : 'Aucun SMTP : confirmation d’adresse et liens de connexion impossibles en production.');
  const ai = settings.aiPublic();
  add('Environnement', 'IA (Gemini)', ai.hasKey ? 'ok' : 'warn',
    ai.hasKey ? 'Clé enregistrée (' + ai.keyHint + '), génération ' + (ai.enabled ? 'activée' : 'désactivée') + '.'
      : 'Aucune clé : alibis, packs et enquêtes solo ne pourront pas être générés.');

  // ── Requête de test ──
  add('Requête', 'HTTPS vu par l’app', ctx.req.secure ? 'ok' : (ctx.prod ? 'ko' : 'warn'),
    ctx.req.secure ? 'X-Forwarded-Proto = https.' : 'Requête vue en HTTP : le proxy doit envoyer X-Forwarded-Proto.');
  const h = await selfHeaders(ctx.port);
  if (!h) add('Requête', 'En-têtes de sécurité', 'warn', 'Appel de l’app à elle-même impossible.');
  else {
    const csp = h.get('content-security-policy') || '';
    const want = [
      ['Content-Security-Policy', !!csp && !/unsafe-inline/.test(csp)],
      ['frame-ancestors', /frame-ancestors 'none'/.test(csp)],
      ['X-Content-Type-Options', h.get('x-content-type-options') === 'nosniff'],
      ['Referrer-Policy', !!h.get('referrer-policy')],
      ['Strict-Transport-Security', !ctx.prod || !!h.get('strict-transport-security')],
    ];
    const missing = want.filter(([, ok]) => !ok).map(([n]) => n);
    add('Requête', 'En-têtes de sécurité', missing.length ? 'ko' : 'ok',
      missing.length ? 'Manquants : ' + missing.join(', ') : 'CSP stricte, frame-ancestors, nosniff, Referrer-Policy' + (ctx.prod ? ', HSTS' : '') + ' présents.');
  }

  // ── Dépendances ──
  if (!deps.at) add('Dépendances', 'npm audit', 'warn', deps.running ? 'Analyse en cours…' : 'Pas encore lancé (bouton « Relancer »).');
  else if (deps.error) add('Dépendances', 'npm audit', 'warn', deps.error);
  else {
    const a = deps.audit;
    add('Dépendances', 'npm audit', a.critical || a.high ? 'ko' : (a.moderate ? 'warn' : 'ok'),
      a.critical + ' critique(s), ' + a.high + ' élevée(s), ' + a.moderate + ' moyenne(s), ' + a.low + ' faible(s) — '
      + new Date(deps.at).toLocaleString('fr-FR'));
    add('Dépendances', 'Versions majeures en retard', deps.outdatedMajors ? 'warn' : 'ok',
      deps.outdatedMajors === null ? 'Inconnu.' : deps.outdatedMajors + ' dépendance(s) (better-sqlite3 et argon2 sont bloquées volontairement, voir CLAUDE.md).');
  }

  // ── Comptes ──
  const admins = db.prepare('SELECT username, totp_enabled FROM users WHERE is_admin = 1').all();
  const no2fa = admins.filter(a => !a.totp_enabled).map(a => a.username);
  add('Comptes', '2FA des admins', no2fa.length ? 'ko' : 'ok',
    no2fa.length ? 'Sans 2FA : ' + no2fa.join(', ') : admins.length + ' admin(s), tous avec 2FA.');
  const t = throttle.stats();
  add('Comptes', 'Échecs d’authentification (24 h)', t.recentFailures > 200 ? 'warn' : 'ok',
    t.recentFailures + ' échec(s) ; ralentis en ce moment : ' + t.ips + ' IP, ' + t.accounts + ' compte(s).');
  const unverified = db.prepare('SELECT COUNT(*) AS n FROM users WHERE email_verified = 0').get().n;
  add('Comptes', 'Adresses non confirmées', 'ok', unverified + ' compte(s), supprimés après 7 jours sans confirmation.');

  // ── Données ──
  let backup = null;
  try { backup = fs.readFileSync(BACKUP_STAMP, 'utf8').trim(); } catch (_) { backup = null; }
  if (!backup) add('Données', 'Dernière sauvegarde', 'warn', 'Inconnue (' + BACKUP_STAMP + ' illisible).');
  else {
    const when = new Date(/^\d+$/.test(backup) ? Number(backup) * (backup.length <= 10 ? 1000 : 1) : backup);
    const hours = (Date.now() - when.getTime()) / 3600_000;
    add('Données', 'Dernière sauvegarde', !Number.isFinite(hours) ? 'warn' : hours > 192 ? 'ko' : hours > 108 ? 'warn' : 'ok',
      Number.isFinite(hours) ? 'Il y a ' + Math.round(hours) + ' h (' + when.toLocaleString('fr-FR') + ').' : 'Horodatage illisible.');
  }
  add('Données', 'Taille de la base', dbSize() > 1024 ** 3 ? 'warn' : 'ok', (dbSize() / 1048576).toFixed(1) + ' Mo.');

  return { at: Date.now(), checks };
}

function dbSize() {
  let n = 0;
  for (const f of [DB_FILE, DB_FILE + '-wal']) { try { n += fs.statSync(f).size; } catch (_) { /* absent */ } }
  return n;
}

module.exports = { runChecks, refreshDeps, startDepsWatch, dbSize };
