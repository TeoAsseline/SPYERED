/**
 * lib/totp.js — double authentification TOTP (RFC 6238) et codes de secours.
 *
 * Le secret est chiffré au repos en AES-256-GCM avec TOTP_ENC_KEY (32 octets en base64) :
 * une copie de la base ne suffit pas à générer des codes. Le même chiffrement sert aux
 * autres secrets stockés en base (clé de l'API Gemini, étape 3) : voir encrypt/decrypt.
 */
'use strict';

const crypto = require('crypto');
const { authenticator } = require('otplib');
const QRCode = require('qrcode');

authenticator.options = { step: 30, window: 1, digits: 6 };   // ±1 pas de 30 s

const ISSUER = 'SPYERED';

function encKey() {
  const key = Buffer.from(process.env.TOTP_ENC_KEY || '', 'base64');
  return key.length === 32 ? key : null;
}

const available = () => !!encKey();

function encrypt(text) {
  const key = encKey();
  if (!key) throw new Error('TOTP_ENC_KEY manquante ou invalide (32 octets en base64).');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join(':');
}

function decrypt(blob) {
  const key = encKey();
  if (!key) throw new Error('TOTP_ENC_KEY manquante ou invalide.');
  const [v, iv, tag, data] = String(blob || '').split(':');
  if (v !== 'v1') throw new Error('Secret illisible.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}

const newSecret = () => authenticator.generateSecret(20);

/** URI otpauth:// et QR code (data URL PNG, généré ici : rien ne part chez un tiers). */
async function enrolment(secret, account) {
  const uri = authenticator.keyuri(account, ISSUER, secret);
  const qr = await QRCode.toDataURL(uri, { margin: 1, width: 240, errorCorrectionLevel: 'M' });
  return { uri, qr, secret };
}

/**
 * Vérifie un code et renvoie le pas de temps accepté (ou -1).
 * `lastStep` : dernier pas accepté pour ce compte ; un code déjà utilisé est refusé.
 */
function verifyCode(secret, code, lastStep = -1) {
  const token = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(token)) return -1;
  const delta = authenticator.checkDelta(token, secret);
  if (delta === null) return -1;
  const step = Math.floor(Date.now() / 1000 / 30) + delta;
  if (step <= (lastStep ?? -1)) return -1;   // rejeu
  return step;
}

// Codes de secours : 10 codes de 10 caractères, stockés hachés (SHA-256 suffit : ils sont aléatoires).
const BACKUP_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const hashBackup = code => crypto.createHash('sha256')
  .update(String(code || '').toLowerCase().replace(/[^a-z0-9]/g, '')).digest('hex');

function newBackupCodes() {
  const codes = [];
  for (let i = 0; i < 10; i++) {
    let c = '';
    for (let j = 0; j < 10; j++) c += BACKUP_ALPHABET[crypto.randomInt(BACKUP_ALPHABET.length)];
    codes.push(c.slice(0, 5) + '-' + c.slice(5));
  }
  return { codes, hashes: codes.map(hashBackup) };
}

module.exports = { available, encrypt, decrypt, newSecret, enrolment, verifyCode, newBackupCodes, hashBackup };
