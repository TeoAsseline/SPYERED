-- 002_admin.sql — espace admin (étape 3). Additif et idempotent.

-- Déverrouillage de l'admin : un code TOTP frais pose un cookie séparé (spyered.admin,
-- path=/admin, SameSite=Strict, 12 h au plus). Seul le hash du jeton est stocké.
CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash  TEXT    PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sv          INTEGER NOT NULL,                       -- session_version au déverrouillage
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_exp ON admin_sessions(expires_at);
