-- 002_social.sql — escouade d'agents (amis / contacts fréquents).
-- Migration additive et idempotente.

CREATE TABLE IF NOT EXISTS agent_allies (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ally_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, ally_id),
  CHECK (user_id != ally_id)
);
CREATE INDEX IF NOT EXISTS idx_agent_allies_ally ON agent_allies(ally_id);
