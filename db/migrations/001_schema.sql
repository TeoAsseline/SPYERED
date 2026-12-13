-- 001_schema.sql — schéma initial de SPYERED (validé par Téo le 2026-12-12).
--
-- Conventions :
--   * dates en millisecondes depuis l'epoch (INTEGER), JSON dans des colonnes TEXT ;
--   * tout est en CREATE … IF NOT EXISTS : rejouer ce fichier ne change rien ;
--   * après la première mise en production, ce fichier est FIGÉ : toute évolution passe
--     par une nouvelle migration additive (002_…, ALTER TABLE ADD COLUMN, jamais de DROP).

-- ═══════════════════════════════════════════════════════════════════
-- A. SOCLE COMMUN
-- ═══════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS users (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  username          TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  display_name      TEXT    NOT NULL,                 -- prénom affiché en jeu
  email             TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  password_hash     TEXT,                             -- NULL : mot de passe invalidé (anti pré-détournement)
  email_verified    INTEGER NOT NULL DEFAULT 0,
  is_admin          INTEGER NOT NULL DEFAULT 0,
  session_version   INTEGER NOT NULL DEFAULT 1,       -- incrémenté = toutes les sessions coupées
  totp_secret_enc   TEXT,                             -- AES-256-GCM (TOTP_ENC_KEY)
  totp_enabled      INTEGER NOT NULL DEFAULT 0,
  totp_last_step    INTEGER,                          -- dernier pas accepté : refus du rejeu
  sound_enabled     INTEGER NOT NULL DEFAULT 1,
  vibration_enabled INTEGER NOT NULL DEFAULT 1,
  created_at        INTEGER NOT NULL,
  last_login_at     INTEGER,
  last_seen_at      INTEGER,                          -- mis à jour au plus toutes les 5 min
  disabled_at       INTEGER                           -- compte suspendu par un admin
);
CREATE INDEX IF NOT EXISTS idx_users_created  ON users(created_at);
CREATE INDEX IF NOT EXISTS idx_users_seen     ON users(last_seen_at);

CREATE TABLE IF NOT EXISTS auth_tokens (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT    NOT NULL CHECK (kind IN ('verify', 'reset', 'magic', 'email_change')),
  token_hash  TEXT    NOT NULL UNIQUE,                -- SHA-256, jamais le jeton en clair
  new_email   TEXT,                                   -- pour 'email_change'
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  used_at     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_user ON auth_tokens(user_id, kind);

CREATE TABLE IF NOT EXISTS totp_backup_codes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash  TEXT    NOT NULL,
  used_at    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_backup_codes_user ON totp_backup_codes(user_id);

-- Freins anti-brute-force persistés (survivent aux redémarrages), délai progressif.
-- key = '<portée>:ip:<IPv4 ou /64>', '<portée>:acct:<id>|ip:<…>', '<portée>:acct:<id>'.
CREATE TABLE IF NOT EXISTS rate_limits (
  key            TEXT    PRIMARY KEY,
  failures       INTEGER NOT NULL DEFAULT 0,
  blocked_until  INTEGER NOT NULL DEFAULT 0,
  last_at        INTEGER NOT NULL                     -- dernier échec ; oublié après 24 h
);
CREATE INDEX IF NOT EXISTS idx_rate_limits_last ON rate_limits(last_at);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint    TEXT    NOT NULL UNIQUE,
  p256dh      TEXT    NOT NULL,
  auth        TEXT    NOT NULL,
  user_agent  TEXT,
  created_at  INTEGER NOT NULL,
  last_ok_at  INTEGER
);
CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions(user_id);

CREATE TABLE IF NOT EXISTS admin_audit (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  at        INTEGER NOT NULL,
  admin_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action    TEXT    NOT NULL,
  target    TEXT,
  ip_hash   TEXT,
  details   TEXT                                      -- JSON
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_at ON admin_audit(at);

-- Statistiques agrégées par heure (voir STANDARDS.md § 3), conservées 13 mois.
CREATE TABLE IF NOT EXISTS stats_hourly (
  hour        INTEGER NOT NULL,                       -- début de l'heure, en ms
  metric      TEXT    NOT NULL,                       -- 'req', 'err4xx', 'err5xx', 'route:<…>', 'game:<…>'…
  value       REAL    NOT NULL DEFAULT 0,
  PRIMARY KEY (hour, metric)
);

-- Visiteurs uniques : SHA-256(IP + user-agent + sel du jour), sel jamais stocké.
CREATE TABLE IF NOT EXISTS visitors_daily (
  day         TEXT    NOT NULL,                       -- 'AAAA-MM-JJ'
  visitor     TEXT    NOT NULL,
  PRIMARY KEY (day, visitor)
);

-- ═══════════════════════════════════════════════════════════════════
-- B. CONFIGURATION DE L'AGENCE (ADMIN)
-- ═══════════════════════════════════════════════════════════════════

-- Réglages généraux : clé Gemini chiffrée, modèles, options globales.
CREATE TABLE IF NOT EXISTS app_settings (
  key         TEXT    PRIMARY KEY,
  value       TEXT    NOT NULL,                       -- JSON
  updated_at  INTEGER NOT NULL,
  updated_by  INTEGER REFERENCES users(id) ON DELETE SET NULL
);

-- Un prompt système par usage de l'IA.
CREATE TABLE IF NOT EXISTS ai_prompts (
  purpose        TEXT    PRIMARY KEY,                 -- 'alibi', 'alibi_blind', 'character_pack', 'extra_characters',
                                                      -- 'solo_case', 'trap_words', 'hint'
  model          TEXT,                                -- NULL = modèle par défaut (app_settings)
  system_prompt  TEXT    NOT NULL,
  temperature    REAL    NOT NULL DEFAULT 0.9,
  updated_at     INTEGER NOT NULL,
  updated_by     INTEGER REFERENCES users(id) ON DELETE SET NULL
);

-- Journal de chaque appel à l'IA : coûts, quotas par compte, erreurs.
CREATE TABLE IF NOT EXISTS ai_generations (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  purpose      TEXT    NOT NULL,
  model        TEXT    NOT NULL,
  tokens_in    INTEGER,
  tokens_out   INTEGER,
  duration_ms  INTEGER,
  status       TEXT    NOT NULL CHECK (status IN ('ok', 'error', 'rejected')),
  error        TEXT,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_gen_user ON ai_generations(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ai_gen_at   ON ai_generations(created_at);

-- Catalogue des jeux et de leurs règles (activables, timers…), éditable dans l'admin.
CREATE TABLE IF NOT EXISTS game_types (
  code         TEXT    PRIMARY KEY CHECK (code IN ('foulard', 'alibi', 'dossier', 'solo')),
  name         TEXT    NOT NULL,
  enabled      INTEGER NOT NULL DEFAULT 1,
  min_players  INTEGER NOT NULL,
  max_players  INTEGER NOT NULL,
  config_json  TEXT    NOT NULL DEFAULT '{}',
  updated_at   INTEGER NOT NULL
);

-- Pouvoirs spéciaux : assemblage d'une brique moteur (effect) et de paramètres.
CREATE TABLE IF NOT EXISTS powers (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  game_code     TEXT    NOT NULL REFERENCES game_types(code),
  slug          TEXT    NOT NULL,
  name          TEXT    NOT NULL,
  description   TEXT    NOT NULL DEFAULT '',
  kind          TEXT    NOT NULL CHECK (kind IN ('active', 'passive')),
  effect        TEXT    NOT NULL,                     -- brique moteur : 'fake_hint', 'force_reveal', 'counter_intel'…
  params_json   TEXT    NOT NULL DEFAULT '{}',
  cooldown_sec  INTEGER NOT NULL DEFAULT 0,
  unlock        TEXT    NOT NULL DEFAULT 'start' CHECK (unlock IN ('start', 'quest', 'cooldown')),
  enabled       INTEGER NOT NULL DEFAULT 1,
  weight        INTEGER NOT NULL DEFAULT 1,           -- probabilité relative au tirage
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  UNIQUE (game_code, slug)
);

-- Quêtes flash : type, durée, validation, récompense et pénalité.
CREATE TABLE IF NOT EXISTS quests (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  game_code     TEXT    NOT NULL REFERENCES game_types(code),
  slug          TEXT    NOT NULL,
  title         TEXT    NOT NULL,
  description   TEXT    NOT NULL DEFAULT '',
  kind          TEXT    NOT NULL CHECK (kind IN ('photo', 'tictactoe', 'decrypt', 'free')),
  duration_sec  INTEGER NOT NULL DEFAULT 300,
  validation    TEXT    NOT NULL CHECK (validation IN ('vote', 'auto', 'honor')),
  reward        TEXT    NOT NULL DEFAULT 'none',      -- 'none', 'hint', 'unlock_power'…
  penalty       TEXT    NOT NULL DEFAULT 'reveal_trait_to_hunter',
  params_json   TEXT    NOT NULL DEFAULT '{}',
  enabled       INTEGER NOT NULL DEFAULT 1,
  weight        INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  UNIQUE (game_code, slug)
);

-- Mots pièges : naturels en soirée, pour être prononcés sans éveiller les soupçons.
CREATE TABLE IF NOT EXISTS trap_words (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  word        TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  theme       TEXT    NOT NULL DEFAULT 'soirée',
  difficulty  INTEGER NOT NULL DEFAULT 2 CHECK (difficulty BETWEEN 1 AND 3),
  source      TEXT    NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'ai', 'system')),
  enabled     INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL
);

-- ═══════════════════════════════════════════════════════════════════
-- C. SESSIONS COMMUNES AUX JEUX MULTIJOUEURS
-- ═══════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS game_sessions (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  code            TEXT    NOT NULL UNIQUE,            -- 6 caractères, pour rejoindre
  game_code       TEXT    NOT NULL REFERENCES game_types(code),
  host_user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  status          TEXT    NOT NULL DEFAULT 'lobby'
                  CHECK (status IN ('lobby', 'running', 'paused', 'finished', 'cancelled')),
  title           TEXT    NOT NULL DEFAULT '',
  config_json     TEXT    NOT NULL DEFAULT '{}',      -- COPIE des règles à la création
  pack_id         INTEGER REFERENCES character_packs(id) ON DELETE SET NULL,
  planned_end_at  INTEGER,
  created_at      INTEGER NOT NULL,
  started_at      INTEGER,
  ended_at        INTEGER
);
CREATE INDEX IF NOT EXISTS idx_sessions_status ON game_sessions(status);
CREATE INDEX IF NOT EXISTS idx_sessions_host   ON game_sessions(host_user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_pack   ON game_sessions(pack_id);

CREATE TABLE IF NOT EXISTS session_players (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id      INTEGER NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  user_id         INTEGER REFERENCES users(id) ON DELETE SET NULL,
  display_name    TEXT    NOT NULL,                   -- copie : l'historique reste lisible
  role            TEXT    NOT NULL DEFAULT 'player' CHECK (role IN ('player', 'director')),
  status          TEXT    NOT NULL DEFAULT 'alive' CHECK (status IN ('alive', 'eliminated', 'left')),
  joined_at       INTEGER NOT NULL,
  eliminated_at   INTEGER,
  eliminated_by   INTEGER REFERENCES session_players(id) ON DELETE SET NULL,
  final_rank      INTEGER,
  score           INTEGER NOT NULL DEFAULT 0,
  UNIQUE (session_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_players_user ON session_players(user_id);

-- Journal de tout ce qui se passe dans une partie : récapitulatif, vue du Directeur, supervision.
CREATE TABLE IF NOT EXISTS session_events (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id    INTEGER NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  at            INTEGER NOT NULL,
  type          TEXT    NOT NULL,
  actor_id      INTEGER REFERENCES session_players(id) ON DELETE SET NULL,
  target_id     INTEGER REFERENCES session_players(id) ON DELETE SET NULL,
  payload_json  TEXT    NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_events_session ON session_events(session_id, at);

CREATE TABLE IF NOT EXISTS notifications (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id  INTEGER REFERENCES game_sessions(id) ON DELETE CASCADE,
  kind        TEXT    NOT NULL,                       -- 'hint', 'quest', 'kill', 'system'…
  title       TEXT    NOT NULL,
  body        TEXT    NOT NULL DEFAULT '',
  data_json   TEXT    NOT NULL DEFAULT '{}',
  is_fake     INTEGER NOT NULL DEFAULT 0,             -- faux indice : JAMAIS envoyé au client
  created_at  INTEGER NOT NULL,
  read_at     INTEGER,
  pushed_at   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_notif_user    ON notifications(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_notif_session ON notifications(session_id);

-- ═══════════════════════════════════════════════════════════════════
-- D. JEU 1 — PROTOCOLE FOULARD ROUGE
-- ═══════════════════════════════════════════════════════════════════

-- La boucle en cours = les contrats non clôturés.
CREATE TABLE IF NOT EXISTS foulard_contracts (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id   INTEGER NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  hunter_id    INTEGER NOT NULL REFERENCES session_players(id) ON DELETE CASCADE,
  target_id    INTEGER NOT NULL REFERENCES session_players(id) ON DELETE CASCADE,
  trap_word    TEXT    NOT NULL,
  assigned_at  INTEGER NOT NULL,
  closed_at    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_foulard_contracts ON foulard_contracts(session_id, closed_at);
CREATE INDEX IF NOT EXISTS idx_foulard_hunter    ON foulard_contracts(hunter_id);

CREATE TABLE IF NOT EXISTS foulard_kills (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id    INTEGER NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  killer_id     INTEGER NOT NULL REFERENCES session_players(id) ON DELETE CASCADE,
  victim_id     INTEGER NOT NULL REFERENCES session_players(id) ON DELETE CASCADE,
  method        TEXT    NOT NULL CHECK (method IN ('poison', 'password')),
  status        TEXT    NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'confirmed', 'disputed', 'cancelled')),
  claimed_at    INTEGER NOT NULL,
  confirmed_at  INTEGER
);
CREATE INDEX IF NOT EXISTS idx_foulard_kills ON foulard_kills(session_id, status);

CREATE TABLE IF NOT EXISTS foulard_truces (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id  INTEGER NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  starts_at   INTEGER NOT NULL,
  ends_at     INTEGER NOT NULL CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS idx_foulard_truces ON foulard_truces(session_id);

-- ═══════════════════════════════════════════════════════════════════
-- E. JEU 2 — ALIBI
-- ═══════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS alibis (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  author_user_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  kind            TEXT    NOT NULL DEFAULT 'full' CHECK (kind IN ('full', 'blind')),  -- blind = phase 3, pitch seul
  title           TEXT    NOT NULL,
  theme           TEXT    NOT NULL,
  story           TEXT    NOT NULL,
  source          TEXT    NOT NULL DEFAULT 'user' CHECK (source IN ('user', 'ai', 'system')),
  visibility      TEXT    NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public')),
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_alibis_author ON alibis(author_user_id);
CREATE INDEX IF NOT EXISTS idx_alibis_kind   ON alibis(kind, visibility);

CREATE TABLE IF NOT EXISTS alibi_questions (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  alibi_id         INTEGER NOT NULL REFERENCES alibis(id) ON DELETE CASCADE,
  position         INTEGER NOT NULL,
  kind             TEXT    NOT NULL CHECK (kind IN ('prepared', 'improvised')),
  question         TEXT    NOT NULL,
  expected_answer  TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_alibi_questions ON alibi_questions(alibi_id, position);

-- « Déjà joué » : affiché si un des joueurs du salon a déjà joué cet alibi.
CREATE TABLE IF NOT EXISTS alibi_plays (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  alibi_id    INTEGER NOT NULL REFERENCES alibis(id) ON DELETE CASCADE,
  session_id  INTEGER REFERENCES game_sessions(id) ON DELETE SET NULL,
  played_at   INTEGER NOT NULL,
  PRIMARY KEY (user_id, alibi_id)
);
CREATE INDEX IF NOT EXISTS idx_alibi_plays_alibi ON alibi_plays(alibi_id);

CREATE TABLE IF NOT EXISTS alibi_duos (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id   INTEGER NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  number       INTEGER NOT NULL,
  player1_id   INTEGER NOT NULL REFERENCES session_players(id) ON DELETE CASCADE,
  player2_id   INTEGER NOT NULL REFERENCES session_players(id) ON DELETE CASCADE,
  total_score  INTEGER NOT NULL DEFAULT 0,
  UNIQUE (session_id, number)
);

CREATE TABLE IF NOT EXISTS alibi_duo_alibis (
  duo_id    INTEGER NOT NULL REFERENCES alibi_duos(id) ON DELETE CASCADE,
  phase     INTEGER NOT NULL CHECK (phase BETWEEN 1 AND 3),
  alibi_id  INTEGER NOT NULL REFERENCES alibis(id),
  PRIMARY KEY (duo_id, phase)
);

-- Une confrontation : duo en 1er, duo en 2e, deux investigateurs.
CREATE TABLE IF NOT EXISTS alibi_rounds (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id        INTEGER NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  phase             INTEGER NOT NULL CHECK (phase BETWEEN 1 AND 3),
  slot              INTEGER NOT NULL,                 -- ordre de la confrontation dans la phase
  duo_first_id      INTEGER NOT NULL REFERENCES alibi_duos(id) ON DELETE CASCADE,
  duo_second_id     INTEGER NOT NULL REFERENCES alibi_duos(id) ON DELETE CASCADE,
  investigator1_id  INTEGER REFERENCES session_players(id) ON DELETE SET NULL,
  investigator2_id  INTEGER REFERENCES session_players(id) ON DELETE SET NULL,
  status            TEXT    NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'reading', 'questioning', 'done')),
  reading_ends_at   INTEGER,
  UNIQUE (session_id, phase, slot)
);

CREATE TABLE IF NOT EXISTS alibi_answers (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  round_id       INTEGER NOT NULL REFERENCES alibi_rounds(id) ON DELETE CASCADE,
  duo_id         INTEGER NOT NULL REFERENCES alibi_duos(id) ON DELETE CASCADE,
  position       INTEGER NOT NULL,
  question_id    INTEGER REFERENCES alibi_questions(id) ON DELETE SET NULL,
  question_text  TEXT    NOT NULL,                    -- copie (et texte libre en phase 3)
  answer_room1   TEXT,
  answer_room2   TEXT,
  verdict        TEXT    CHECK (verdict IN ('coherent', 'contradiction')),
  validated_at   INTEGER,
  UNIQUE (round_id, duo_id, position)
);

CREATE TABLE IF NOT EXISTS alibi_chat (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  round_id   INTEGER NOT NULL REFERENCES alibi_rounds(id) ON DELETE CASCADE,
  player_id  INTEGER REFERENCES session_players(id) ON DELETE SET NULL,
  text       TEXT    NOT NULL,
  at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_alibi_chat ON alibi_chat(round_id, at);

-- ═══════════════════════════════════════════════════════════════════
-- F. JEU 3 — OPÉRATION DOSSIER CROISÉ
-- ═══════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS character_packs (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  title           TEXT    NOT NULL,
  theme           TEXT    NOT NULL,
  author_user_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  source          TEXT    NOT NULL DEFAULT 'ai' CHECK (source IN ('user', 'ai', 'system')),
  created_at      INTEGER NOT NULL
);

-- Personnage fictif (aucun lien avec le vrai joueur) : 5 critères.
CREATE TABLE IF NOT EXISTS characters (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  pack_id          INTEGER NOT NULL REFERENCES character_packs(id) ON DELETE CASCADE,
  position         INTEGER NOT NULL,
  code_name        TEXT    NOT NULL,
  cover            TEXT    NOT NULL,                  -- couverture
  outfit           TEXT    NOT NULL,                  -- tenue du soir
  physical         TEXT    NOT NULL,
  personality      TEXT    NOT NULL,
  habits           TEXT    NOT NULL,
  generated_extra  INTEGER NOT NULL DEFAULT 0,        -- ajouté par l'IA pour une session plus grande
  created_at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_characters_pack ON characters(pack_id, position);

CREATE TABLE IF NOT EXISTS dossier_assignments (
  session_id    INTEGER NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  player_id     INTEGER NOT NULL REFERENCES session_players(id) ON DELETE CASCADE,
  character_id  INTEGER NOT NULL REFERENCES characters(id),
  power_id      INTEGER REFERENCES powers(id) ON DELETE SET NULL,
  PRIMARY KEY (session_id, player_id)
);

CREATE TABLE IF NOT EXISTS dossier_contracts (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id     INTEGER NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  hunter_id      INTEGER NOT NULL REFERENCES session_players(id) ON DELETE CASCADE,
  target_id      INTEGER NOT NULL REFERENCES session_players(id) ON DELETE CASCADE,
  trap_word      TEXT    NOT NULL,
  stage          TEXT    NOT NULL DEFAULT 'searching' CHECK (stage IN ('searching', 'identified')),
  assigned_at    INTEGER NOT NULL,
  identified_at  INTEGER,
  closed_at      INTEGER
);
CREATE INDEX IF NOT EXISTS idx_dossier_contracts ON dossier_contracts(session_id, closed_at);
CREATE INDEX IF NOT EXISTS idx_dossier_hunter    ON dossier_contracts(hunter_id);

CREATE TABLE IF NOT EXISTS dossier_guesses (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id  INTEGER NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  hunter_id   INTEGER NOT NULL REFERENCES session_players(id) ON DELETE CASCADE,
  suspect_id  INTEGER NOT NULL REFERENCES session_players(id) ON DELETE CASCADE,
  correct     INTEGER NOT NULL,
  at          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dossier_guesses ON dossier_guesses(session_id, hunter_id);

CREATE TABLE IF NOT EXISTS player_powers (
  session_id      INTEGER NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  player_id       INTEGER NOT NULL REFERENCES session_players(id) ON DELETE CASCADE,
  power_id        INTEGER NOT NULL REFERENCES powers(id),
  unlocked        INTEGER NOT NULL DEFAULT 1,
  charges         INTEGER,                            -- NULL = illimité (limité par le délai)
  cooldown_until  INTEGER,
  PRIMARY KEY (session_id, player_id, power_id)
);

CREATE TABLE IF NOT EXISTS power_uses (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id    INTEGER NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  player_id     INTEGER NOT NULL REFERENCES session_players(id) ON DELETE CASCADE,
  power_id      INTEGER NOT NULL REFERENCES powers(id),
  target_id     INTEGER REFERENCES session_players(id) ON DELETE SET NULL,
  payload_json  TEXT    NOT NULL DEFAULT '{}',
  at            INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_power_uses ON power_uses(session_id, player_id);

CREATE TABLE IF NOT EXISTS quest_instances (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id    INTEGER NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  player_id     INTEGER NOT NULL REFERENCES session_players(id) ON DELETE CASCADE,
  quest_id      INTEGER NOT NULL REFERENCES quests(id),
  started_at    INTEGER NOT NULL,
  deadline      INTEGER NOT NULL,
  status        TEXT    NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'success', 'failed', 'expired')),
  state_json    TEXT    NOT NULL DEFAULT '{}',        -- état du mini-jeu (morpion, décryptage)
  proof_path    TEXT,                                 -- photo, supprimée en fin de partie
  validated_by  INTEGER REFERENCES session_players(id) ON DELETE SET NULL,
  resolved_at   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_quest_instances ON quest_instances(session_id, status);
CREATE INDEX IF NOT EXISTS idx_quest_player    ON quest_instances(player_id);

CREATE TABLE IF NOT EXISTS player_notes (
  session_id  INTEGER NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  player_id   INTEGER NOT NULL REFERENCES session_players(id) ON DELETE CASCADE,
  content     TEXT    NOT NULL DEFAULT '',
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (session_id, player_id)
);

-- ═══════════════════════════════════════════════════════════════════
-- G. MODE SOLO (module découplé, évolutif en V2)
-- ═══════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS solo_cases (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  title           TEXT    NOT NULL,
  theme           TEXT    NOT NULL,
  schema_version  INTEGER NOT NULL DEFAULT 1,
  case_json       TEXT    NOT NULL,                   -- suspects, critères, coupable, mot piège, répliques
  source          TEXT    NOT NULL DEFAULT 'ai' CHECK (source IN ('ai', 'system')),
  created_by      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS solo_runs (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  case_id         INTEGER NOT NULL REFERENCES solo_cases(id),
  status          TEXT    NOT NULL DEFAULT 'running'
                  CHECK (status IN ('running', 'won', 'lost', 'abandoned')),
  time_limit_sec  INTEGER NOT NULL,
  cover_left      INTEGER NOT NULL DEFAULT 3,
  actions_left    INTEGER NOT NULL,
  state_version   INTEGER NOT NULL DEFAULT 1,
  state_json      TEXT    NOT NULL DEFAULT '{}',
  result          TEXT,                               -- 'caught', 'escaped', 'exposed', 'timeout'…
  score           INTEGER,
  started_at      INTEGER NOT NULL,
  ended_at        INTEGER
);
CREATE INDEX IF NOT EXISTS idx_solo_runs_user ON solo_runs(user_id, started_at);
