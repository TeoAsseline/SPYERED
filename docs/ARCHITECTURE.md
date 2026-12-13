# Architecture de SPYERED

## Dossiers

```
server.js              point d'entrée : Express, en-têtes, pages, santé, arrêt propre
lib/                   modules serveur transverses (sécurité, assets…)
db/database.js         ouverture SQLite, migrations, données de départ
db/migrations/         fichiers SQL numérotés, appliqués une fois chacun (table schema_migrations)
public/                front servi tel quel (HTML, CSS, JS vanilla, icônes)
scripts/               outils (icônes, contrôle de syntaxe)
tests/                 node:test, chaque test démarre une vraie instance sur une base temporaire
docs/                  documentation
```

## Principes

- **La base est la source de vérité des parties.** Une partie peut durer deux heures : un redémarrage
  ou un déploiement ne doit pas la couper. La mémoire ne sert que de cache.
- **Configuration figée par partie** : `game_sessions.config_json` copie les règles au lancement ;
  modifier l'admin n'affecte pas une partie en cours.
- **Pouvoirs et quêtes extensibles** : le moteur expose des briques d'effet (faux indice, révélation
  forcée, contre-espionnage…). L'admin crée des pouvoirs en assemblant une brique et des paramètres ;
  seul un effet entièrement nouveau demande du code.
- **Rien de secret côté client** : le serveur filtre ce que chaque joueur reçoit.

## Modèle de données

Schéma complet : `db/migrations/001_schema.sql` (validé par Téo le 2026-12-12).

| Domaine | Tables |
|---|---|
| A. Socle | `users`, `auth_tokens`, `totp_backup_codes`, `rate_limits`, `push_subscriptions`, `admin_audit`, `stats_hourly`, `visitors_daily` |
| B. Configuration (admin) | `app_settings`, `ai_prompts`, `ai_generations`, `game_types`, `powers`, `quests`, `trap_words` |
| C. Sessions | `game_sessions`, `session_players`, `session_events`, `notifications` |
| D. Protocole Foulard Rouge | `foulard_contracts`, `foulard_kills`, `foulard_truces` |
| E. Alibi | `alibis`, `alibi_questions`, `alibi_plays`, `alibi_duos`, `alibi_duo_alibis`, `alibi_rounds`, `alibi_answers`, `alibi_chat` |
| F. Opération Dossier Croisé | `character_packs`, `characters`, `dossier_assignments`, `dossier_contracts`, `dossier_guesses`, `player_powers`, `power_uses`, `quest_instances`, `player_notes` |
| G. Solo | `solo_cases`, `solo_runs` |

Relations principales :

- `game_sessions` 1—n `session_players` ; tout ce qui concerne une partie référence la session
  et disparaît avec elle (`ON DELETE CASCADE`).
- Les joueurs d'une partie sont des `session_players` (pas directement des `users`) : le prénom est
  copié, l'historique reste lisible si le compte est supprimé (`user_id` passe à NULL).
- La boucle de cibles (Foulard, Dossier) = les contrats dont `closed_at` est NULL.
- L'historique d'un compte = ses `session_players` des sessions terminées, plus ses `solo_runs`.

## Plan d'implémentation

| Étape | Contenu | État |
|---|---|---|
| 0 | Socle : serveur, sécurité, base et schéma, logo et charte, tests, docs | ✅ |
| 1 | Authentification (argon2id, vérification d'email, magic link, 2FA, limites) | à faire |
| 2 | Site vitrine, coquille de l'app, sons, PWA | à faire |
| 3 | Admin « Directeur de l'Agence » : comptes, stats, sécurité, Gemini, configuration des jeux | à faire |
| 4 | Moteur de sessions commun : salons, socket.io, reprise, notifications et Web Push | à faire |
| 5 | Jeu 1 : Protocole Foulard Rouge | à faire |
| 6 | Jeu 2 : Alibi | à faire |
| 7 | Jeu 3 : Opération Dossier Croisé | à faire |
| 8 | Solo V1 | à faire |
| 9 | APK Android (TWA) | à faire |
| 10 | Mise en ligne : deploy.sh, workflow, VPS | à faire |
