-- 003 — moteur de parties (étape 4).
-- Les colonnes state_json (game_sessions, session_players) sont ajoutées par COLUMNS dans
-- db/database.js : SQLite n'a pas de « ADD COLUMN IF NOT EXISTS ».

CREATE INDEX IF NOT EXISTS idx_events_kick ON session_events(session_id, type);
CREATE INDEX IF NOT EXISTS idx_notif_unread ON notifications(user_id, read_at);
