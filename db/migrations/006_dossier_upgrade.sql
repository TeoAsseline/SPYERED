-- 006_dossier_upgrade.sql — passage de Dossier Croisé à 10 joueurs max.
-- Migration additive et idempotente.

UPDATE game_types SET max_players = 10 WHERE code = 'dossier' AND max_players < 10;
