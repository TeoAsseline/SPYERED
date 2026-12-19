-- 007_disable_decrypt_quest.sql — désactive la quête « Décryptage express » par défaut dans Dossier Croisé.
-- Elle reste activable depuis /admin si besoin.

UPDATE quests SET enabled = 0 WHERE game_code = 'dossier' AND slug = 'decryptage';
