/**
 * lib/password.js — hachage et politique des mots de passe (NIST SP 800-63B-4, OWASP ASVS 5).
 *
 * - argon2id : 19 Mio, t=2, p=1 (paquet `argon2`, gardé en 0.44.x : la 0.45 plante sous Windows).
 * - 12 à 128 caractères, aucune règle de composition, Unicode normalisé en NFKC.
 * - Refus des mots de passe connus des fuites (Pwned Passwords, k-anonymat : 5 caractères du SHA-1).
 */
'use strict';

const crypto = require('crypto');
const argon2 = require('argon2');

const ARGON = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 };
const CURRENT_PREFIX = '$argon2id$v=19$m=19456,t=2,p=1$';
const MIN_LENGTH = 12;
const MAX_LENGTH = 128;

/** NFKC : « ｍｏｔ » et « mot » sont le même mot de passe, quel que soit le clavier. */
const normalizePassword = pw => String(pw ?? '').normalize('NFKC');

const hashPassword = pw => argon2.hash(normalizePassword(pw), ARGON);

// Hachage factice : quand le compte n'existe pas, on compare quand même, pour que la
// durée de la réponse ne dise pas qui est inscrit.
let dummy = null;
const dummyHash = async () => (dummy = dummy || await hashPassword(crypto.randomBytes(16).toString('hex')));

/**
 * Vérifie un mot de passe. `hash` vide (compte sans mot de passe) = refus, après le même travail.
 * @returns {Promise<{ok: boolean, rehash: boolean}>} rehash : paramètres plus faibles, à refaire.
 */
async function verifyPassword(hash, pw) {
  const value = normalizePassword(pw);
  if (!hash) {
    await argon2.verify(await dummyHash(), value).catch(() => false);
    return { ok: false, rehash: false };
  }
  try {
    const ok = await argon2.verify(hash, value);
    return { ok, rehash: ok && !hash.startsWith(CURRENT_PREFIX) };
  } catch (_) {
    return { ok: false, rehash: false };
  }
}

/** Le mot de passe figure-t-il dans une fuite connue ? Seuls 5 caractères du SHA-1 partent. */
async function isPwned(pw) {
  if (process.env.PWNED_CHECK === 'false') return false;
  const sha = crypto.createHash('sha1').update(normalizePassword(pw)).digest('hex').toUpperCase();
  try {
    const res = await fetch('https://api.pwnedpasswords.com/range/' + sha.slice(0, 5), {
      headers: { 'Add-Padding': 'true', 'User-Agent': 'SPYERED-password-check' },
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return false;
    const suffix = sha.slice(5);
    return (await res.text()).split('\n').some(line => {
      const [hash, count] = line.trim().split(':');
      return hash === suffix && Number(count) > 0;
    });
  } catch (_) {
    return false;   // API muette ou lente : on laisse passer plutôt que de bloquer l'inscription
  }
}

/**
 * Politique : renvoie un message d'erreur, ou null si le mot de passe est acceptable.
 * @param {{username?: string, email?: string, display_name?: string}} context mots trop prévisibles
 */
async function passwordProblem(pw, context = {}) {
  const value = normalizePassword(pw);
  const length = [...value].length;          // en caractères, pas en unités UTF-16
  if (length < MIN_LENGTH) return 'Mot de passe : ' + MIN_LENGTH + ' caractères minimum (une phrase fait très bien l’affaire).';
  if (length > MAX_LENGTH) return 'Mot de passe : ' + MAX_LENGTH + ' caractères maximum.';

  const lower = value.toLowerCase();
  const email = String(context.email || '').toLowerCase();
  const banned = ['spyered', 'spyeredspyered', 'motdepasse', 'password', 'azertyuiop', 'qwertyuiop', '123456789012',
    String(context.username || '').toLowerCase(), String(context.display_name || '').toLowerCase(),
    email, email.split('@')[0]]
    .filter(w => w && w.length >= 4);
  const squeeze = s => s.replace(/[\s\d!?.*_-]+/g, '');
  if (banned.some(w => lower === w || squeeze(lower) === squeeze(w))) {
    return 'Ce mot de passe est trop facile à deviner (pseudo, prénom, adresse ou nom du site).';
  }
  if (/^(.)\1+$/u.test(value)) return 'Ce mot de passe est trop facile à deviner.';
  if (await isPwned(value)) {
    return 'Ce mot de passe apparaît dans des fuites de données connues : choisis-en un autre.';
  }
  return null;
}

module.exports = { hashPassword, verifyPassword, passwordProblem, normalizePassword, MIN_LENGTH, MAX_LENGTH };
