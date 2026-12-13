/**
 * lib/push.js — notifications Web Push (téléphone en poche, app fermée).
 *
 * Clés VAPID : VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY dans le .env si présentes ; sinon générées une
 * fois et gardées dans app_settings, la clé privée chiffrée avec TOTP_ENC_KEY. Sans clé de
 * chiffrement (développement sans .env), le push est simplement désactivé.
 * Le contenu est chiffré de bout en bout par le protocole Web Push : le service du navigateur
 * (Google, Mozilla, Apple) ne lit pas les indices envoyés.
 */
'use strict';

const webpush = require('web-push');
const { db } = require('../db/connection');
const settings = require('./settings');
const totp = require('./totp');

const MAX_PER_USER = 10;
let vapid;           // { publicKey, privateKey } | null, calculé au premier besoin

const Q = {
  byUser: db.prepare('SELECT * FROM push_subscriptions WHERE user_id = ?'),
  countUser: db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?'),
  oldest: db.prepare('DELETE FROM push_subscriptions WHERE id = (SELECT id FROM push_subscriptions WHERE user_id = ? ORDER BY created_at LIMIT 1)'),
  upsert: db.prepare(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, created_at) VALUES (?, ?, ?, ?, ?, ?)
                      ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh,
                        auth = excluded.auth, user_agent = excluded.user_agent`),
  remove: db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?'),
  removeEndpoint: db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?'),
  ok: db.prepare('UPDATE push_subscriptions SET last_ok_at = ? WHERE endpoint = ?'),
};

function keys() {
  if (vapid !== undefined) return vapid;
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    vapid = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  } else if (totp.available()) {
    const stored = settings.get('push.vapid');
    if (stored && stored.publicKey && stored.privateEnc) {
      try { vapid = { publicKey: stored.publicKey, privateKey: totp.decrypt(stored.privateEnc) }; } catch (_) { vapid = null; }
    } else {
      const k = webpush.generateVAPIDKeys();
      settings.set('push.vapid', { publicKey: k.publicKey, privateEnc: totp.encrypt(k.privateKey) });
      vapid = k;
    }
  } else {
    vapid = null;
  }
  if (vapid) webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'https://spyered.teoasseline.fr', vapid.publicKey, vapid.privateKey);
  return vapid;
}

const enabled = () => !!keys();
const publicKey = () => (keys() || {}).publicKey || null;

/** Valide et enregistre un abonnement envoyé par le navigateur. */
function subscribe(userId, sub, userAgent) {
  const endpoint = String((sub && sub.endpoint) || '');
  const p256dh = String((sub && sub.keys && sub.keys.p256dh) || '');
  const auth = String((sub && sub.keys && sub.keys.auth) || '');
  let url;
  try { url = new URL(endpoint); } catch (_) { return 'Abonnement invalide.'; }
  if (url.protocol !== 'https:' || endpoint.length > 1000) return 'Abonnement invalide.';
  if (!/^[\w-]{40,200}$/.test(p256dh) || !/^[\w-]{10,60}$/.test(auth)) return 'Abonnement invalide.';
  db.transaction(() => {
    if (Q.countUser.get(userId).n >= MAX_PER_USER) Q.oldest.run(userId);
    Q.upsert.run(userId, endpoint, p256dh, auth, String(userAgent || '').slice(0, 200), Date.now());
  })();
  return null;
}

function unsubscribe(userId, endpoint) {
  return Q.remove.run(String(endpoint || ''), userId).changes > 0;
}

/** Envoie à tous les appareils d'un compte. Renvoie le nombre d'envois réussis. */
async function send(userId, payload) {
  if (!enabled() || process.env.PUSH_SEND === 'false') return 0;
  const body = JSON.stringify(payload);
  let ok = 0;
  await Promise.all(Q.byUser.all(userId).map(async s => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body,
        { TTL: 6 * 3600, urgency: 'high', timeout: 10_000 });
      Q.ok.run(Date.now(), s.endpoint);
      ok++;
    } catch (err) {
      // 404/410 : l'abonnement n'existe plus (désinstallé, permission retirée).
      if (err.statusCode === 404 || err.statusCode === 410) Q.removeEndpoint.run(s.endpoint);
    }
  }));
  return ok;
}

const hasSubscription = userId => Q.countUser.get(userId).n > 0;

module.exports = { enabled, publicKey, subscribe, unsubscribe, send, hasSubscription };
