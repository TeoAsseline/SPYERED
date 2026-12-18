-- 005_community.sql — votes sur les alibis publics (bibliothèque communautaire).
-- Migration additive et idempotente.

CREATE TABLE IF NOT EXISTS alibi_votes (
  alibi_id   INTEGER NOT NULL REFERENCES alibis(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (alibi_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_alibi_votes_alibi ON alibi_votes(alibi_id);
