/**
 * tests/database.test.js — migrations idempotentes, schéma complet, intégrité référentielle.
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const database = require('../db/database');
const { tempDir } = require('./helpers');

const EXPECTED_TABLES = [
  // A. socle
  'users', 'auth_tokens', 'totp_backup_codes', 'rate_limits', 'push_subscriptions',
  'admin_audit', 'stats_hourly', 'visitors_daily',
  // B. configuration
  'app_settings', 'ai_prompts', 'ai_generations', 'game_types', 'powers', 'quests', 'trap_words',
  // C. sessions
  'game_sessions', 'session_players', 'session_events', 'notifications',
  // D. Foulard Rouge
  'foulard_contracts', 'foulard_kills', 'foulard_truces',
  // E. Alibi
  'alibis', 'alibi_questions', 'alibi_plays', 'alibi_duos', 'alibi_duo_alibis',
  'alibi_rounds', 'alibi_answers', 'alibi_chat',
  // F. Dossier Croisé
  'character_packs', 'characters', 'dossier_assignments', 'dossier_contracts', 'dossier_guesses',
  'player_powers', 'power_uses', 'quest_instances', 'player_notes',
  // G. Solo
  'solo_cases', 'solo_runs',
];

function openTemp() {
  return database.open(path.join(tempDir(), 'test.db'));
}

test('toutes les tables du schéma validé existent', () => {
  const { db } = openTemp();
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(r => r.name));
  for (const t of EXPECTED_TABLES) assert.ok(tables.has(t), 'table manquante : ' + t);
  db.close();
});

test('réglages SQLite des standards : WAL, clés étrangères, busy_timeout', () => {
  const { db } = openTemp();
  assert.equal(db.pragma('journal_mode', { simple: true }), 'wal');
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1);
  assert.equal(db.pragma('busy_timeout', { simple: true }), 5000);
  db.close();
});

test('les migrations sont idempotentes : une réouverture n\'applique rien', () => {
  const dir = tempDir();
  const file = path.join(dir, 'test.db');
  const first = database.open(file);
  assert.deepEqual(first.applied, ['001_schema.sql', '002_admin.sql', '003_sessions.sql', '004_social.sql', '005_community.sql', '006_dossier_upgrade.sql', '007_disable_decrypt_quest.sql']);
  first.db.close();

  const second = database.open(file);
  assert.deepEqual(second.applied, []);
  // Rejouer le SQL lui-même ne casse rien non plus (CREATE … IF NOT EXISTS partout).
  second.db.prepare('DELETE FROM schema_migrations').run();
  assert.doesNotThrow(() => database.migrate(second.db));
  second.db.close();
});

test('le catalogue des 4 jeux est créé, sans écraser une modification de l\'admin', () => {
  const dir = tempDir();
  const file = path.join(dir, 'test.db');
  const { db } = database.open(file);
  const codes = db.prepare('SELECT code FROM game_types ORDER BY code').all().map(r => r.code);
  assert.deepEqual(codes, ['alibi', 'dossier', 'foulard', 'solo']);
  assert.equal(db.prepare("SELECT min_players FROM game_types WHERE code = 'alibi'").get().min_players, 6);

  db.prepare("UPDATE game_types SET enabled = 0, name = 'Renommé' WHERE code = 'foulard'").run();
  db.close();
  const again = database.open(file);
  const row = again.db.prepare("SELECT enabled, name FROM game_types WHERE code = 'foulard'").get();
  assert.deepEqual({ ...row }, { enabled: 0, name: 'Renommé' });
  again.db.close();
});

test('intégrité : clés étrangères appliquées et cascade à la suppression d\'une session', () => {
  const { db } = openTemp();
  const now = Date.now();
  assert.throws(
    () => db.prepare('INSERT INTO session_players (session_id, display_name, joined_at) VALUES (999, ?, ?)').run('Fantôme', now),
    /FOREIGN KEY/,
  );

  const user = db.prepare('INSERT INTO users (username, display_name, email, created_at) VALUES (?, ?, ?, ?)')
    .run('spy', 'Spy', 'spy@exemple.fr', now).lastInsertRowid;
  const session = db.prepare("INSERT INTO game_sessions (code, game_code, host_user_id, created_at) VALUES ('ABC123', 'foulard', ?, ?)")
    .run(user, now).lastInsertRowid;
  const p1 = db.prepare('INSERT INTO session_players (session_id, user_id, display_name, joined_at) VALUES (?, ?, ?, ?)')
    .run(session, user, 'Spy', now).lastInsertRowid;
  db.prepare('INSERT INTO foulard_contracts (session_id, hunter_id, target_id, trap_word, assigned_at) VALUES (?, ?, ?, ?, ?)')
    .run(session, p1, p1, 'parapluie', now);

  db.prepare('DELETE FROM game_sessions WHERE id = ?').run(session);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM session_players').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM foulard_contracts').get().n, 0);
  assert.deepEqual(db.pragma('foreign_key_check'), []);
  db.close();
});

test('les contraintes CHECK refusent les valeurs hors liste', () => {
  const { db } = openTemp();
  assert.throws(
    () => db.prepare("INSERT INTO game_types (code, name, min_players, max_players, updated_at) VALUES ('poker', 'Poker', 2, 8, 0)").run(),
    /CHECK/,
  );
  assert.throws(
    () => db.prepare("INSERT INTO trap_words (word, difficulty, created_at) VALUES ('test', 9, 0)").run(),
    /CHECK/,
  );
  db.close();
});
