/**
 * lib/android.js — application Android (Trusted Web Activity, projet dans android/).
 *
 * - /.well-known/assetlinks.json prouve à Android que l'APK signé avec notre clé a le droit d'afficher le
 *   site en plein écran (sans barre d'adresse). Sans empreinte configurée, la route répond 404 et l'APK
 *   s'ouvre quand même, avec une barre d'adresse (Custom Tab).
 * - Le bouton « Télécharger l'APK » de la vitrine pointe vers APK_URL (la dernière Release GitHub) ;
 *   vide, il reste désactivé (« Bientôt disponible »).
 *
 * Variables : ANDROID_PACKAGE, ANDROID_CERT_SHA256 (une ou plusieurs empreintes séparées par des virgules),
 * APK_URL. Voir docs/ANDROID.md.
 */
'use strict';

const DEFAULT_PACKAGE = 'fr.teoasseline.spyered';
const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

function config(env = process.env) {
  const packageName = String(env.ANDROID_PACKAGE || DEFAULT_PACKAGE).trim();
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(packageName)) throw new Error('ANDROID_PACKAGE invalide : ' + packageName);
  const fingerprints = String(env.ANDROID_CERT_SHA256 || '').split(',').map(f => f.trim().toUpperCase()).filter(Boolean);
  for (const f of fingerprints) {
    if (!FINGERPRINT.test(f)) throw new Error('ANDROID_CERT_SHA256 invalide (attendu : 32 octets en hexadécimal séparés par « : »).');
  }
  const apkUrl = String(env.APK_URL || '').trim();
  if (apkUrl && !/^https:\/\/[^\s"'<>]+$/.test(apkUrl)) throw new Error('APK_URL doit être une adresse https://.');
  return { packageName, fingerprints, apkUrl };
}

/** Contenu de /.well-known/assetlinks.json, ou null sans empreinte. */
function assetLinks(cfg) {
  if (!cfg.fingerprints.length) return null;
  return [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: cfg.packageName, sha256_cert_fingerprints: cfg.fingerprints },
  }];
}

/** Bloc du bouton de téléchargement de la vitrine (HTML, adresse déjà validée et échappée). */
function downloadBlock(cfg) {
  if (!cfg.apkUrl) {
    return '<span class="btn btn--primary" aria-disabled="true">Télécharger l\'APK</span>\n'
      + '            <span class="badge badge--new">Bientôt disponible</span>';
  }
  const href = cfg.apkUrl.replace(/&/g, '&amp;');
  return '<a class="btn btn--primary" href="' + href + '" rel="noopener">Télécharger l\'APK</a>\n'
    + '            <span class="muted android__hint">Android : autorise l\'installation depuis ton navigateur, puis ouvre le fichier.</span>';
}

module.exports = { config, assetLinks, downloadBlock, DEFAULT_PACKAGE };
