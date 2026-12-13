# SPYERED

Jeux d'enquête et d'espionnage pour les soirées entre amis, en multijoueur temps réel sur téléphone ou en solo.
Le nom réunit **Spy** (le chat noir mascotte), **Eye** (le logo) et **Red** (la couleur de la direction artistique).

Trois modes de jeu sont prévus :

- **Protocole Foulard Rouge** : chasse en boucle pendant une soirée, orchestrée par un Directeur de l'Agence.
- **Alibi** : interrogatoires croisés de duos dans deux salles en même temps.
- **Opération Dossier Croisé** : déduction par recoupement de traits, avec pouvoirs et quêtes flash, à plusieurs ou en solo.

> État : **étape 0 (socle)**. Le serveur, la base de données, l'identité visuelle et les tests sont en place.
> Les comptes, l'admin et les jeux arrivent dans les étapes suivantes (voir `docs/ARCHITECTURE.md`).

## Stack

Node.js 20+ · Express 4 · SQLite (better-sqlite3) · HTML/CSS/JS vanilla, sans build ni CDN.
Les mêmes choix que les autres apps de Téo (MenQuizz en particulier).

## Lancer en local

```bash
npm ci
cp .env.example .env      # puis ajuster si besoin
npm run dev               # http://localhost:7800, rechargement automatique
```

## Variables d'environnement

| Nom | Obligatoire | Rôle | Exemple |
|---|---|---|---|
| `PORT` | non | Port d'écoute | `7800` |
| `HOST` | non | Adresse d'écoute (`127.0.0.1` par défaut en production) | `127.0.0.1` |
| `NODE_ENV` | oui en prod | `production` active HSTS, le cache long et les garde-fous | `production` |
| `BASE_URL` | **oui en prod** | URL publique en `https://`, sans slash final (liens, QR codes, push) | `https://spyered.teoasseline.fr` |
| `SESSION_SECRET` | **oui en prod** | Secret de session, 32 caractères au moins | `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `DB_PATH` | non | Chemin de la base SQLite | `./data/spyered.db` |
| `COMPRESSION` | non | `false` si Apache compresse déjà | `true` |

## Scripts npm

| Commande | Rôle |
|---|---|
| `npm start` | Serveur de production |
| `npm run dev` | Serveur avec rechargement automatique |
| `npm test` | Tests (`node:test`, base temporaire) |
| `npm run check` | Vérifie la syntaxe de tous les fichiers JS |
| `npm run icons` | Régénère le logo SVG et les icônes PNG depuis `scripts/logo.js` |

## Déploiement et sauvegardes

Le déploiement automatique (GitHub Actions puis `deploy.sh` sur le VPS) sera mis en place à l'étape 10.
La base de production (`data/`) n'est jamais versionnée ; elle sera sauvegardée avant chaque déploiement.

## Documentation

- `docs/ARCHITECTURE.md` : dossiers, modèle de données, plan d'implémentation.
- `CLAUDE.md` : ce qu'un agent doit savoir avant de toucher au code.
