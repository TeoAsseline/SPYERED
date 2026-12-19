/**
 * db/database.js — ouverture de la base SQLite, migrations et données de départ.
 *
 * La base est créée au premier lancement (DB_PATH). Les migrations de db/migrations/
 * sont appliquées dans l'ordre, une seule fois chacune (table schema_migrations), et
 * restent idempotentes : un fichier rejoué ne change rien.
 */
'use strict';

const fs       = require('fs');
const path     = require('path');
const Database = require('better-sqlite3');

const ROOT = path.join(__dirname, '..');
const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

function resolveDbPath(p) {
  const value = p || process.env.DB_PATH || './data/spyered.db';
  return path.isAbsolute(value) ? value : path.join(ROOT, value);
}

/** Applique les migrations manquantes ; renvoie la liste de celles appliquées. */
/**
 * Colonnes ajoutées après coup : SQLite n'a pas de « ADD COLUMN IF NOT EXISTS ». Chaque entrée est
 * ajoutée seulement si elle manque : rejouable sans risque. Additif uniquement (jamais de suppression).
 */
const COLUMNS = [
  // Étape 4 : état propre à chaque jeu, tenu par son module (données serveur, jamais envoyées telles quelles).
  ['game_sessions', 'state_json', "TEXT NOT NULL DEFAULT '{}'"],
  ['session_players', 'state_json', "TEXT NOT NULL DEFAULT '{}'"],
  ['users', 'is_guest', 'INTEGER NOT NULL DEFAULT 0'],
];

function ensureColumns(db) {
  for (const [table, column, type] of COLUMNS) {
    const exists = db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(table, column);
    if (!exists) db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + type);
  }
}

function migrate(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version    TEXT    PRIMARY KEY,
    applied_at INTEGER NOT NULL
  )`);
  const done = new Set(db.prepare('SELECT version FROM schema_migrations').all().map(r => r.version));
  const files = fs.readdirSync(MIGRATIONS_DIR).filter(f => /^\d{3}_.+\.sql$/.test(f)).sort();
  const applied = [];
  for (const file of files) {
    const version = file.slice(0, 3);
    if (done.has(version)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    db.transaction(() => {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(version, Date.now());
    })();
    applied.push(file);
  }
  ensureColumns(db);
  return applied;
}

/** Catalogue des jeux : créé s'il manque, jamais écrasé (l'admin peut l'avoir modifié). */
const GAME_TYPES = [
  { code: 'foulard', name: 'Protocole Foulard Rouge', min: 3, max: 60 },
  { code: 'alibi',   name: 'Alibi',                   min: 6, max: 30 },
  { code: 'dossier', name: 'Opération Dossier Croisé', min: 4, max: 10 },
  { code: 'solo',    name: 'Dossier Croisé — Solo',    min: 1, max: 1 },
];

function seed(db) {
  const insert = db.prepare(`INSERT OR IGNORE INTO game_types
    (code, name, enabled, min_players, max_players, config_json, updated_at)
    VALUES (?, ?, 1, ?, ?, '{}', ?)`);
  const now = Date.now();
  db.transaction(() => {
    for (const g of GAME_TYPES) insert.run(g.code, g.name, g.min, g.max, now);
  })();
  require('./catalog').seedCatalog(db);
}

/** Ouvre (ou crée) la base, applique les réglages des standards, les migrations et les données de départ. */
function open(dbPath) {
  const abs = resolveDbPath(dbPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const db = new Database(abs);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');     // sûr en WAL, bien plus rapide que FULL
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');
  const applied = migrate(db);
  seed(db);
  return { db, applied, path: abs };
}

module.exports = { open, migrate, seed, resolveDbPath, GAME_TYPES };
