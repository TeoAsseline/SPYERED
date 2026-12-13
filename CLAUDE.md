# CLAUDE.md

Ce qu'un agent doit savoir avant de toucher au code de SPYERED. Tout est en français (code commenté, commits, UI).

## ⚠️ Règles

- **Un push sur `main` déploiera en production** dès que le workflow existera (étape 10).
  Téo autorise les commits sur `main` pour ce dépôt, mais **demander avant tout push**.
- Avancer **étape par étape** : chaque étape est validée par Téo avant de passer à la suivante.
- Jamais de tâche à moitié : chaque commit laisse l'app qui démarre et des tests qui passent.
- Ne jamais versionner ce que l'app crée en prod : `data/` (base, photos de quêtes), `backups/`, `logs/`, `.env`.
- Ne jamais lire ni modifier un vrai `.env` ; mettre à jour `.env.example` et le tableau du README.
- **Migrations** : additives et idempotentes (`CREATE … IF NOT EXISTS`, `ALTER TABLE ADD COLUMN`), jamais de `DROP`.
  `001_schema.sql` peut encore être modifié **tant que l'app n'a jamais été déployée** ; ensuite il est figé.
- Référence commune des apps de Téo : `../STANDARDS.md` (auth, admin, stats, sécurité, déploiement).

## Commandes

```bash
npm run dev      # http://localhost:7800
npm test         # node:test, base temporaire
npm run check    # node --check sur tous les .js
npm run icons    # régénère logo et icônes depuis scripts/logo.js
```

Sous Windows : garder `better-sqlite3` en 11.x (12+ n'a pas de binaire pour Node 20) et, à l'étape 1,
`argon2` en 0.44.x (la 0.45 plante sous Windows).

## Conventions

- Express + JS vanilla, **aucun framework front, aucun bundler, aucun CDN**.
- **CSP stricte sans `unsafe-inline`** : pas d'attribut `style="…"` ni `onclick="…"` dans le HTML.
  Styles par classes CSS, événements par `addEventListener`. Un test le vérifie sur les pages.
- Échapper tout texte injecté dans du HTML (`esc()` côté client, à venir).
- Dates en millisecondes (`Date.now()`), JSON stocké en `TEXT`.
- Charte : variables CSS dans `public/css/spyered.css` (`--noir`, `--anthracite`, `--acier`, `--blanc`,
  `--argent`, `--rouge`, `--sang`, `--radar`). Le logo a une source unique : `scripts/logo.js`.
- Le serveur n'envoie à un joueur **que ce qu'il a le droit de voir** (jamais la cible d'un autre,
  un mot piège avant l'heure, un faux indice marqué comme tel, le coupable du solo).

## Où sont les choses

| Quoi | Où |
|---|---|
| Point d'entrée, garde-fous de démarrage, arrêt propre | `server.js` |
| En-têtes de sécurité (CSP) | `lib/security-headers.js` |
| Version des assets, rendu des pages (`{{BASE_URL}}`, `?v=`) | `lib/assets.js` |
| Base, migrations, catalogue des jeux | `db/database.js`, `db/migrations/` |
| Front (pages, CSS, icônes) | `public/` |
| Tests | `tests/` |
