/**
 * tests/android.test.js — application Android (TWA) : variables, /.well-known/assetlinks.json, bouton de la
 * vitrine, refus de démarrer avec une empreinte invalide, cohérence de android/twa-manifest.json.
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const android = require('../lib/android');
const { startServer, runUntilExit, ROOT } = require('./helpers');

const FP = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0').toUpperCase()).join(':');

test('configuration : paquet par défaut, empreintes, lien de l’APK', () => {
  const none = android.config({});
  assert.equal(none.packageName, 'fr.teoasseline.spyered');
  assert.equal(android.assetLinks(none), null);
  assert.match(android.downloadBlock(none), /Bientôt disponible/);

  const cfg = android.config({ ANDROID_CERT_SHA256: FP.toLowerCase() + ', ' + FP, APK_URL: 'https://github.com/x/y/releases/latest/download/spyered.apk?a=1&b=2' });
  assert.deepEqual(android.assetLinks(cfg)[0].target.sha256_cert_fingerprints, [FP, FP]);
  assert.match(android.downloadBlock(cfg), /href="https:\/\/github\.com\/x\/y\/releases\/latest\/download\/spyered\.apk\?a=1&amp;b=2"/);

  assert.throws(() => android.config({ ANDROID_CERT_SHA256: 'AB:CD' }), /ANDROID_CERT_SHA256/);
  assert.throws(() => android.config({ APK_URL: 'http://exemple.org/a.apk' }), /APK_URL/);
  assert.throws(() => android.config({ APK_URL: 'https://x.org/"><script>' }), /APK_URL/);
  assert.throws(() => android.config({ ANDROID_PACKAGE: 'Spyered' }), /ANDROID_PACKAGE/);
});

test('serveur : assetlinks.json et bouton de téléchargement selon les variables', async () => {
  const off = await startServer();
  try {
    assert.equal((await fetch(off.url + '/.well-known/assetlinks.json')).status, 404);
    const home = await (await fetch(off.url + '/')).text();
    assert.match(home, /Bientôt disponible/);
    assert.ok(!home.includes('{{APK_DOWNLOAD}}'));
  } finally { await off.stop(); }

  const on = await startServer({ ANDROID_CERT_SHA256: FP, APK_URL: 'https://github.com/TeoAsseline/SPYERED/releases/latest/download/spyered.apk' });
  try {
    const r = await fetch(on.url + '/.well-known/assetlinks.json');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /application\/json/);
    const links = await r.json();
    assert.equal(links[0].target.package_name, 'fr.teoasseline.spyered');
    assert.deepEqual(links[0].relation, ['delegate_permission/common.handle_all_urls']);
    const home = await (await fetch(on.url + '/')).text();
    assert.match(home, /href="https:\/\/github\.com\/TeoAsseline\/SPYERED\/releases\/latest\/download\/spyered\.apk"/);
  } finally { await on.stop(); }
});

test('démarrage refusé si une variable Android est invalide', async () => {
  const r = await runUntilExit({ ANDROID_CERT_SHA256: 'pas-une-empreinte' });
  assert.notEqual(r.code, 0);
  assert.match(r.logs, /ANDROID_CERT_SHA256/);
});

test('android/twa-manifest.json : cohérent avec le site', () => {
  const twa = JSON.parse(fs.readFileSync(path.join(ROOT, 'android', 'twa-manifest.json'), 'utf8'));
  const web = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'manifest.webmanifest'), 'utf8'));
  assert.equal(twa.packageId, android.DEFAULT_PACKAGE);
  assert.equal(twa.themeColor, web.theme_color);
  assert.equal(twa.backgroundColor, web.background_color);
  assert.equal(twa.orientation, web.orientation);
  assert.equal(twa.enableNotifications, true, 'notifications déléguées au site (Web Push)');
  assert.ok(twa.startUrl.startsWith('/app'));
  assert.ok(twa.minSdkVersion >= 24);
  for (const url of [twa.iconUrl, twa.maskableIconUrl, ...twa.shortcuts.map(s => s.chosenIconUrl)]) {
    const u = new URL(url);
    assert.equal(u.hostname, twa.host);
    assert.ok(fs.existsSync(path.join(ROOT, 'public', u.pathname)), 'icône présente : ' + u.pathname);
  }
  assert.ok(!('webManifestUrl' in twa), 'pas d’adresse du manifeste (elle serait figée dans l’APK)');
});
