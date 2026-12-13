/**
 * lib/stats.js — mesure d'audience et de trafic, sans cookie (STANDARDS § 3).
 *
 * - Visiteurs comptés par SHA-256(IP + user-agent + sel du jour) ; le sel est tiré au hasard
 *   chaque jour et gardé en mémoire seulement : impossible de retrouver une IP.
 * - Compteurs en mémoire, vidés chaque minute dans stats_hourly (heure en ms, métrique, valeur) :
 *     req, err4, err5, ms (durée cumulée), h<i> (histogramme log2 des durées),
 *     r:<route> (appels), rms:<route> (durée cumulée par route).
 * - Agrégats gardés 13 mois.
 */
'use strict';

const crypto = require('crypto');
const { monitorEventLoopDelay } = require('perf_hooks');
const { db } = require('../db/connection');

const HOUR = 3_600_000;
const BUCKETS = 16;                                   // 1 ms … 32 s
const bucketOf = ms => Math.min(BUCKETS - 1, Math.max(0, Math.ceil(Math.log2(Math.max(1, ms)))));
const MAX_ROUTES = 300;

const Q = {
  add: db.prepare(`INSERT INTO stats_hourly (hour, metric, value) VALUES (?, ?, ?)
                   ON CONFLICT(hour, metric) DO UPDATE SET value = value + excluded.value`),
  visitor: db.prepare('INSERT OR IGNORE INTO visitors_daily (day, visitor) VALUES (?, ?)'),
  purgeHours: db.prepare('DELETE FROM stats_hourly WHERE hour < ?'),
  purgeDays: db.prepare('DELETE FROM visitors_daily WHERE day < ?'),
};

const hourOf = (t = Date.now()) => t - (t % HOUR);
const dayKey = (d = new Date()) => d.toISOString().slice(0, 10);

let salt = { day: '', value: '' };
function dailySalt() {
  const day = dayKey();
  if (salt.day !== day) salt = { day, value: crypto.randomBytes(32).toString('hex') };
  return salt.value;
}
const visitorHash = (ip, ua) => crypto.createHash('sha256')
  .update(String(ip) + '|' + String(ua) + '|' + dailySalt()).digest('hex').slice(0, 32);

let pending = fresh();
function fresh() { return { metrics: new Map(), visitors: new Set() }; }
const bump = (k, v = 1) => pending.metrics.set(k, (pending.metrics.get(k) || 0) + v);

const perMinute = [];                                 // 60 dernières minutes
const recentVisitors = new Map();                     // hash → dernier passage (5 min)

/** Route regroupée : les identifiants deviennent :id, :code ou :jeton. */
function routeOf(req) {
  if (req.route) return req.method + ' ' + (req.baseUrl || '') + req.route.path;
  return req.method + ' ' + String(req.path)
    .replace(/\/[0-9]+(?=\/|$)/g, '/:id')
    .replace(/\/[a-f0-9]{16,}(?=\/|$)/gi, '/:jeton')
    .slice(0, 80);
}

const STATIC = /\.(js|css|png|jpe?g|svg|webp|gif|ico|woff2?|webmanifest|txt|xml)$/i;

function middleware(req, res, next) {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    bump('req'); bump('ms', ms); bump('h' + bucketOf(ms));
    if (res.statusCode >= 500) bump('err5'); else if (res.statusCode >= 400) bump('err4');
    if (!STATIC.test(req.path)) {
      const r = routeOf(req);
      if (pending.metrics.has('r:' + r) || pending.metrics.size < MAX_ROUTES * 2) { bump('r:' + r); bump('rms:' + r, ms); }
    }
    // Visiteur = une page vue (ni fichier statique ni API).
    if (req.method === 'GET' && res.statusCode < 400 && !STATIC.test(req.path) && !req.path.startsWith('/api/')
      && !req.path.startsWith('/admin/api/')) {
      const h = visitorHash(req.ip, req.get('user-agent') || '');
      pending.visitors.add(h);
      if (recentVisitors.size < 100_000) recentVisitors.set(h, Date.now());
    }
  });
  next();
}

function flush() {
  const p = pending;
  pending = fresh();
  perMinute.push(p.metrics.get('req') || 0);
  while (perMinute.length > 60) perMinute.shift();
  const cutoff = Date.now() - 5 * 60_000;
  for (const [h, t] of recentVisitors) if (t < cutoff) recentVisitors.delete(h);
  if (!p.metrics.size && !p.visitors.size) return;
  const hour = hourOf();
  const day = dayKey();
  db.transaction(() => {
    for (const [k, v] of p.metrics) Q.add.run(hour, k, v);
    for (const h of p.visitors) Q.visitor.run(day, h);
  })();
}

function percentile(hist, q) {
  const total = hist.reduce((a, b) => a + b, 0);
  if (!total) return 0;
  let acc = 0;
  for (let i = 0; i < hist.length; i++) { acc += hist[i]; if (acc >= total * q) return 2 ** i; }
  return 2 ** (hist.length - 1);
}

const loop = monitorEventLoopDelay({ resolution: 20 });
loop.enable();

let started = false;
function start() {
  if (started) return;
  started = true;
  setInterval(() => { try { flush(); } catch (err) { console.error('  ⚠️  Statistiques :', err.message); } }, 60_000).unref();
  const purge = () => {
    const limit = new Date(); limit.setMonth(limit.getMonth() - 13);
    try { Q.purgeHours.run(limit.getTime()); Q.purgeDays.run(dayKey(limit)); } catch (_) { /* ignoré */ }
  };
  purge();
  setInterval(purge, 24 * HOUR).unref();
}

/** Trafic : 48 dernières heures heure par heure, synthèse sur 24 h, routes sur 7 jours. */
function traffic() {
  const since48 = hourOf() - 47 * HOUR;
  const since24 = hourOf() - 23 * HOUR;
  const rows = db.prepare(`SELECT hour, metric, value FROM stats_hourly
    WHERE hour >= ? AND metric IN ('req', 'err4', 'err5') ORDER BY hour`).all(since48);
  const byHour = new Map();
  for (let h = since48; h <= hourOf(); h += HOUR) byHour.set(h, { hour: h, requests: 0, err5: 0 });
  let req = 0, e4 = 0, e5 = 0;
  for (const r of rows) {
    const slot = byHour.get(r.hour);
    if (slot && r.metric === 'req') slot.requests = r.value;
    if (slot && r.metric === 'err5') slot.err5 = r.value;
    if (r.hour >= since24) { if (r.metric === 'req') req += r.value; if (r.metric === 'err4') e4 += r.value; if (r.metric === 'err5') e5 += r.value; }
  }
  const hist = new Array(BUCKETS).fill(0);
  for (const r of db.prepare("SELECT metric, SUM(value) AS v FROM stats_hourly WHERE hour >= ? AND metric GLOB 'h[0-9]*' GROUP BY metric").all(since24)) {
    const i = Number(r.metric.slice(1));
    if (i < BUCKETS) hist[i] = r.v;
  }
  const since7d = hourOf() - 7 * 24 * HOUR;
  const routes = db.prepare(`SELECT substr(a.metric, 3) AS route, SUM(a.value) AS requests, SUM(b.value) / SUM(a.value) AS avg_ms
    FROM stats_hourly a JOIN stats_hourly b ON b.hour = a.hour AND b.metric = 'rms:' || substr(a.metric, 3)
    WHERE a.hour >= ? AND a.metric GLOB 'r:*' GROUP BY route`).all(since7d);
  const last10 = perMinute.slice(-10);
  return {
    hourly: [...byHour.values()],
    requests24h: req,
    perMinute: last10.length ? Math.round(last10.reduce((a, b) => a + b, 0) / last10.length) : 0,
    p50: percentile(hist, 0.5),
    p95: percentile(hist, 0.95),
    rate4xx: req ? Math.round((e4 / req) * 1000) / 10 : 0,
    rate5xx: req ? Math.round((e5 / req) * 1000) / 10 : 0,
    topRoutes: [...routes].sort((a, b) => b.requests - a.requests).slice(0, 10),
    slowRoutes: routes.filter(r => r.requests >= 5).sort((a, b) => b.avg_ms - a.avg_ms).slice(0, 10),
  };
}

function visitors() {
  return {
    live: recentVisitors.size,
    today: db.prepare('SELECT COUNT(*) AS n FROM visitors_daily WHERE day = ?').get(dayKey()).n,
    last30: db.prepare('SELECT day, COUNT(*) AS n FROM visitors_daily WHERE day >= ? GROUP BY day ORDER BY day')
      .all(dayKey(new Date(Date.now() - 30 * 86_400_000))),
  };
}

const eventLoop = () => ({ meanMs: Math.round(loop.mean / 1e4) / 100, p99Ms: Math.round(loop.percentile(99) / 1e4) / 100 });

module.exports = { middleware, flush, start, traffic, visitors, eventLoop, percentile, bucketOf };
