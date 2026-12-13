/**
 * lib/throttle.js — freins anti-force brute, persistés en SQLite (table rate_limits).
 *
 * Délai progressif plutôt que blocage dur : après quelques échecs, chaque nouvel échec
 * double l'attente (plafonnée). Les compteurs survivent à un redémarrage.
 *
 * Trois clés par tentative :
 *   ip:<IP>               une IP qui essaie beaucoup de comptes ;
 *   acct:<id>|ip:<IP>     une IP qui s'acharne sur un compte ;
 *   acct:<id>             un compte visé depuis partout, avec un seuil plus haut et un plafond
 *                         court : un attaquant ne doit pas pouvoir verrouiller sa victime.
 */
'use strict';

const { db } = require('../db/connection');

const RULES = {
  ip:     { free: 10, maxMs: 15 * 60_000 },
  acctip: { free: 5,  maxMs: 15 * 60_000 },
  acct:   { free: 20, maxMs: 60_000 },
};
const FORGET_MS = 24 * 60 * 60_000;           // un jour sans échec efface le compteur

const Q = {
  get:   db.prepare('SELECT * FROM rate_limits WHERE key = ?'),
  put:   db.prepare(`INSERT INTO rate_limits (key, failures, blocked_until, last_at) VALUES (?, ?, ?, ?)
                     ON CONFLICT(key) DO UPDATE SET failures = excluded.failures,
                       blocked_until = excluded.blocked_until, last_at = excluded.last_at`),
  del:   db.prepare('DELETE FROM rate_limits WHERE key = ?'),
  purge: db.prepare('DELETE FROM rate_limits WHERE last_at < ?'),
  stats: db.prepare(`SELECT
      SUM(CASE WHEN key LIKE '%:ip:%' AND key NOT LIKE '%|%' AND blocked_until > ? THEN 1 ELSE 0 END) AS ips,
      SUM(CASE WHEN key LIKE '%:acct:%' AND key NOT LIKE '%|%' AND blocked_until > ? THEN 1 ELSE 0 END) AS accounts,
      SUM(CASE WHEN last_at > ? THEN failures ELSE 0 END) AS recent
    FROM rate_limits`),
};

/** IPv4 entière, IPv6 regroupée par /64 (un abonné reçoit souvent tout un /64). */
function ipKey(ip) {
  let v = String(ip || '?').replace(/^::ffff:/, '');
  if (v.includes(':')) {
    const parts = v.split('::');
    const head = parts[0].split(':').filter(Boolean);
    const tail = parts.length > 1 ? parts[1].split(':').filter(Boolean) : [];
    const full = [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail];
    v = full.slice(0, 4).map(h => h.toLowerCase()).join(':') + '::/64';
  }
  return v;
}

function keysFor(ip, accountId) {
  const k = [{ key: 'ip:' + ipKey(ip), rule: RULES.ip }];
  if (accountId) {
    k.push({ key: 'acct:' + accountId + '|ip:' + ipKey(ip), rule: RULES.acctip });
    k.push({ key: 'acct:' + accountId, rule: RULES.acct });
  }
  return k;
}

/** Secondes à attendre avant d'autoriser une tentative (0 = autorisée). */
function waitSeconds(ip, accountId, scope = 'login') {
  const now = Date.now();
  let wait = 0;
  for (const { key } of keysFor(ip, accountId)) {
    const row = Q.get.get(scope + ':' + key);
    if (row && row.blocked_until > now) wait = Math.max(wait, row.blocked_until - now);
  }
  return Math.ceil(wait / 1000);
}

/** Enregistre un échec. */
function failure(ip, accountId, scope = 'login') {
  const now = Date.now();
  db.transaction(() => {
    for (const { key, rule } of keysFor(ip, accountId)) {
      const k = scope + ':' + key;
      const row = Q.get.get(k);
      const failures = (row && now - row.last_at < FORGET_MS ? row.failures : 0) + 1;
      const over = failures - rule.free;
      const delay = over > 0 ? Math.min(rule.maxMs, 1000 * 2 ** (over - 1)) : 0;
      Q.put.run(k, failures, delay ? now + delay : 0, now);
    }
  })();
}

/** Réussite : le compteur de ce compte depuis cette IP repart à zéro. */
function success(ip, accountId, scope = 'login') {
  if (accountId) Q.del.run(scope + ':acct:' + accountId + '|ip:' + ipKey(ip));
}

/** Pour /admin/securite : IP et comptes ralentis en ce moment, échecs des dernières 24 h. */
function stats() {
  const now = Date.now();
  const r = Q.stats.get(now, now, now - FORGET_MS);
  return { ips: r.ips || 0, accounts: r.accounts || 0, recentFailures: r.recent || 0 };
}

setInterval(() => Q.purge.run(Date.now() - FORGET_MS), 60 * 60_000).unref();

module.exports = { waitSeconds, failure, success, stats, ipKey };
