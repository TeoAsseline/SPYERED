/**
 * scripts/make-admin.js — donne (ou retire) les droits d'administrateur à un compte existant.
 *
 *   npm run admin:promote -- teo@exemple.fr
 *   npm run admin:promote -- teo@exemple.fr --retirer
 *
 * À lancer sur le serveur, dans le dossier de l'app. Le compte doit avoir confirmé son
 * adresse ; il devra activer la 2FA (obligatoire pour un admin) avant d'ouvrir /admin.
 * Toutes ses sessions sont coupées (session_version + 1).
 */
'use strict';

require('dotenv').config();
const database = require('../db/database');

const args = process.argv.slice(2);
const email = (args.find(a => !a.startsWith('--')) || '').trim().toLowerCase();
const remove = args.includes('--retirer');

if (!email) {
  console.error('Usage : npm run admin:promote -- <email> [--retirer]');
  process.exit(1);
}

const { db } = database.open();
const user = db.prepare('SELECT id, username, email_verified, is_admin FROM users WHERE email = ?').get(email);
if (!user) { console.error('❌ Aucun compte avec cette adresse.'); process.exit(1); }
if (!remove && !user.email_verified) { console.error('❌ Ce compte n’a pas encore confirmé son adresse.'); process.exit(1); }

db.transaction(() => {
  db.prepare('UPDATE users SET is_admin = ?, session_version = session_version + 1 WHERE id = ?').run(remove ? 0 : 1, user.id);
  db.prepare('INSERT INTO admin_audit (at, admin_id, action, target, details) VALUES (?, NULL, ?, ?, ?)')
    .run(Date.now(), remove ? 'admin.revoke' : 'admin.grant', 'user:' + user.id, JSON.stringify({ via: 'cli' }));
})();
db.close();
console.log(remove
  ? '✓ Droits d’administrateur retirés à ' + user.username + '.'
  : '✓ ' + user.username + ' est administrateur. Il devra activer la double authentification avant d’ouvrir /admin.');
