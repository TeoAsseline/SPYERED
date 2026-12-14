/**
 * lib/quest-photos.js — photos des quêtes flash de Dossier Croisé.
 *
 * - Rangées à côté de la base : <dossier de DB_PATH>/quests/<id de partie>/<id de quête>.jpg (jamais versionnées).
 * - Toujours réencodées par sharp en JPEG (1280 px au plus) : les métadonnées (GPS, appareil) disparaissent
 *   et un fichier qui n'est pas une image est refusé.
 * - Effacées à la fin de la partie, et par la purge horaire pour les parties terminées ou annulées.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { db, path: dbPath } = require('../db/connection');

const ROOT = path.join(path.dirname(dbPath), 'quests');
const MAX_BYTES = 8 * 1024 * 1024;

const dirOf = sessionId => path.join(ROOT, String(Number(sessionId)));
const fileOf = (sessionId, questId) => path.join(dirOf(sessionId), Number(questId) + '.jpg');

/** Réencode et enregistre ; lève une erreur si ce n'est pas une image lisible. */
async function save(sessionId, questId, buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('Photo manquante.');
  if (buffer.length > MAX_BYTES) throw new Error('Photo trop lourde (8 Mo au plus).');
  let jpeg;
  try {
    jpeg = await sharp(buffer, { limitInputPixels: 40_000_000 }).rotate()
      .resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 75 }).toBuffer();
  } catch (_) {
    throw new Error('Ce fichier n’est pas une image lisible.');
  }
  fs.mkdirSync(dirOf(sessionId), { recursive: true });
  fs.writeFileSync(fileOf(sessionId, questId), jpeg);
}

const exists = (sessionId, questId) => fs.existsSync(fileOf(sessionId, questId));

function removeSession(sessionId) {
  fs.rmSync(dirOf(sessionId), { recursive: true, force: true });
}

/** Supprime les photos des parties qui ne sont plus en cours. */
function purgeEnded() {
  if (!fs.existsSync(ROOT)) return 0;
  const live = new Set(db.prepare("SELECT id FROM game_sessions WHERE status IN ('lobby', 'running', 'paused')").all().map(r => String(r.id)));
  let n = 0;
  for (const name of fs.readdirSync(ROOT)) {
    if (live.has(name)) continue;
    fs.rmSync(path.join(ROOT, name), { recursive: true, force: true });
    n++;
  }
  return n;
}

module.exports = { save, exists, fileOf, removeSession, purgeEnded, MAX_BYTES, ROOT };
