/**
 * tests/seo.test.js — référencement : chaque page publique (lib/site.js) répond, a son titre, sa description,
 * sa canonique, des données structurées valides, figure au sitemap et n'est pas bloquée par robots.txt.
 * Les pages de l'app restent en noindex et portent la navigation commune ; les fragments ne sont pas servis.
 */
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, registerAndLogin } = require('./helpers');
const site = require('../lib/site');

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });

const get = p => fetch(srv.url + p).then(async r => ({ status: r.status, text: await r.text() }));

test('pages publiques : titre, description, canonique, Open Graph, données structurées', async () => {
  const titles = new Set();
  for (const p of site.PAGES) {
    const { status, text } = await get(p.path);
    assert.equal(status, 200, p.path);
    assert.doesNotMatch(text, /\{\{[A-Z_]+\}\}/, p.path + ' : marqueur non remplacé');
    assert.doesNotMatch(text, /noindex/, p.path);
    const title = (text.match(/<title>([^<]+)<\/title>/) || [])[1];
    assert.ok(title && title.length >= 20 && title.length <= 80, p.path + ' : titre ' + title);
    assert.ok(!titles.has(title), p.path + ' : titre unique');
    titles.add(title);
    const desc = (text.match(/<meta name="description" content="([^"]+)"/) || [])[1];
    assert.ok(desc && desc.length >= 80 && desc.length <= 165, p.path + ' : description ' + (desc || '').length);
    assert.match(text, new RegExp('rel="canonical" href="' + srv.url + p.path.replace(/\//g, '\\/') + '"'), p.path);
    assert.match(text, new RegExp('property="og:url" content="' + srv.url + p.path.replace(/\//g, '\\/') + '"'), p.path);
    assert.equal((text.match(/<h1[\s>]/g) || []).length, 1, p.path + ' : un seul h1');
    const blocks = [...text.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    assert.ok(blocks.length >= 1, p.path + ' : données structurées');
    for (const [, json] of blocks) assert.doesNotThrow(() => JSON.parse(json), p.path + ' : JSON-LD valide');
    assert.doesNotMatch(text, /\sstyle="|\son\w+="/, p.path + ' : CSP stricte');
  }
});

test('FAQ : chaque question visible figure dans FAQPage, mot pour mot', async () => {
  const { text } = await get('/faq');
  const ld = JSON.parse(text.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  const faq = ld['@graph'].find(x => x['@type'] === 'FAQPage');
  const unesc = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const visible = [...text.matchAll(/<summary>([^<]+)<\/summary>/g)].map(m => unesc(m[1]));
  assert.deepEqual(faq.mainEntity.map(q => q.name), visible);
});

test('sitemap et robots.txt : toutes les pages publiques déclarées et autorisées, l\'app exclue', async () => {
  const sitemap = (await get('/sitemap.xml')).text;
  for (const p of site.PAGES) assert.ok(sitemap.includes('<loc>' + srv.url + p.path + '</loc>'), p.path);
  const robots = (await get('/robots.txt')).text;
  const disallow = [...robots.matchAll(/^Disallow: (\S+)/gm)].map(m => m[1]);
  for (const p of site.PAGES) assert.ok(!disallow.some(d => p.path.startsWith(d)), p.path + ' bloquée par robots.txt');
  for (const p of ['/app', '/compte', '/partie/', '/solo', '/alibis', '/admin']) assert.ok(disallow.includes(p), p);
});

test('app : navigation commune et noindex ; fragments et .html jamais servis', async () => {
  const { c } = await registerAndLogin(srv.url, 'agent_nav');
  for (const p of ['/app', '/compte', '/solo', '/alibis']) {
    const r = await c.get(p);
    assert.equal(r.status, 200, p);
    assert.match(r.data, /class="app-nav"/, p + ' : navigation');
    assert.match(r.data, /noindex/, p);
    assert.doesNotMatch(r.data, /\{\{APP_NAV\}\}/, p);
  }
  for (const p of ['/partials/app-nav.html', '/jeux/alibi.html', '/faq.html']) assert.equal((await get(p)).status, 404, p);
});
