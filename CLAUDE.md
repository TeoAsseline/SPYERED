# CLAUDE.md

Ce qu'un agent doit savoir avant de toucher au code de SPYERED. Tout est en français (code commenté, commits, UI).

## ⚠️ Règles

- **Un push sur `main` déploie en production** (`.github/workflows/deploy.yml` → `deploy.sh`, voir `docs/DEPLOIEMENT.md`).
  Téo autorise les commits sur `main` pour ce dépôt, mais **demander avant tout push**.
- Avancer **étape par étape** : chaque étape est validée par Téo avant de passer à la suivante.
- Jamais de tâche à moitié : chaque commit laisse l'app qui démarre et des tests qui passent.
- Ne jamais versionner ce que l'app crée en prod : `data/` (base, photos de quêtes), `backups/`, `logs/`, `.env`,
  ni la clé de signature Android (`*.keystore`) ou un APK.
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
npm run admin:promote -- <email>   # droits admin (2FA obligatoire ensuite)
```

Sous Windows : garder `better-sqlite3` en 11.x (12+ n'a pas de binaire pour Node 20) et
`argon2` en 0.44.x (la 0.45 plante sous Windows).

## Conventions

- Express + JS vanilla, **aucun framework front, aucun bundler, aucun CDN**.
- **CSP stricte sans `unsafe-inline`** : pas d'attribut `style="…"` ni `onclick="…"` dans le HTML.
  Styles par classes CSS, événements par `addEventListener`. Un test le vérifie sur les pages.
- Dans un `String.replace` de script, le texte de remplacement interprète `$$`, `$&`, `$'` : passer une fonction.
- Échapper tout texte injecté dans du HTML : `Spy.esc()` côté client, ou `textContent`.
- Une adresse non confirmée peut se connecter et rejoindre une partie ; créer une partie ou utiliser
  l'IA exige `requireVerified` (décision de Téo).
- Dates en millisecondes (`Date.now()`), JSON stocké en `TEXT`.
- Charte : variables CSS dans `public/css/spyered.css` (`--noir`, `--anthracite`, `--acier`, `--blanc`,
  `--argent`, `--rouge`, `--sang`, `--radar`), espacements `--s-1` à `--s-7` ; dans un `.dossier`, les blocs sont
  espacés automatiquement (ne pas remettre de `margin: 0` sur ses enfants). Le logo a une source unique : `scripts/logo.js`.
- Le serveur n'envoie à un joueur **que ce qu'il a le droit de voir** (jamais la cible d'un autre,
  un mot piège avant l'heure, un faux indice marqué comme tel, le coupable du solo).

## Où sont les choses

| Quoi | Où |
|---|---|
| Point d'entrée, garde-fous de démarrage, arrêt propre | `server.js` |
| En-têtes de sécurité (CSP) | `lib/security-headers.js` |
| Version des assets, rendu des pages (`{{BASE_URL}}`, `?v=`) | `lib/assets.js` |
| Base, migrations, catalogue des jeux | `db/database.js`, `db/migrations/`, connexion partagée `db/connection.js` |
| Comptes, jetons, codes de secours (requêtes) | `db/users.js` |
| Sessions, `requireLogin`, `requireVerified`, CSRF (`sameOrigin`) | `middleware/auth.js` |
| Inscription, connexion, 2FA, liens e-mail, mot de passe | `routes/auth.js` (`/api/auth`, `/lien/:token`) |
| Profil, historique, suppression du compte | `routes/account.js` (`/api/account`) |
| argon2id et politique, TOTP et chiffrement, freins persistés, limiteur, mails | `lib/password.js`, `lib/totp.js`, `lib/throttle.js`, `lib/rate-limit.js`, `lib/mailer.js` |
| Pages front | `public/*.html` + `public/js/<page>.js`, utilitaires `public/js/common.js` (`Spy.esc`, `Spy.api`…) |
| Front (pages, CSS, icônes) | `public/` ; vitrine `index.html`, QG `app.html`, sons `js/sound.js`, PWA `sw.js` + `manifest.webmanifest` |
| Pages publiques indexées (accueil, `/jeux/*`, `/faq`) : liste unique qui sert aux routes et au sitemap | `lib/site.js`, pages `public/jeux/*.html`, `public/faq.html` |
| Fragments insérés par le rendu (`{{APP_NAV}}`, `{{SITE_HEADER}}`, `{{SITE_FOOTER}}`) : navigation de l'app (barre du bas / latérale), en-tête et pied du site | `public/partials/*.html` (lus au démarrage : redémarrer après modification) |
| Admin « Directeur de l'Agence » (accès, comptes, jeux, pouvoirs, quêtes, mots, IA, stats, sécurité) | `routes/admin.js` (`/admin`, `/admin/api`), `public/admin.html`, `public/js/admin.js` |
| Réglages des jeux, briques de pouvoirs et de quêtes, valeurs de départ | `db/catalog.js` (le formulaire admin est généré depuis ce fichier) |
| Réglages de l'app, clé Gemini chiffrée, appels à l'IA | `lib/settings.js`, `lib/gemini.js` |
| Statistiques sans cookie, contrôles de sécurité | `lib/stats.js`, `lib/security-check.js` |
| Moteur de parties (salon, lancement, actions, fin, horloge) et interface des modules | `game/engine.js` (lire l'en-tête), modules dans `game/modules/`, refus `game/errors.js` |
| Protocole Foulard Rouge (boucle, éliminations, Directeur, trêves, indices) | `game/modules/foulard.js`, client `public/js/games/foulard.js` |
| Alibi (duos, appariements des 3 phases, lecture, console des investigateurs, scores) | `game/modules/alibi.js`, client `public/js/games/alibi.js` |
| Bibliothèque d'alibis (validation, IA, « déjà joué »), API `/api/alibis`, atelier `/alibis`, alibis de départ | `lib/alibis.js`, `routes/alibis.js`, `public/alibis.html` + `js/alibis.js`, `db/alibis-seed.js` |
| Opération Dossier Croisé (boucle, fiches, désignation, mot piège, indices, quêtes, pouvoirs, fins) | `game/modules/dossier.js`, client `public/js/games/dossier.js` |
| Packs de personnages, photos des quêtes, routes IA et photo (`/api/dossier`), packs de départ | `lib/packs.js`, `lib/quest-photos.js`, `routes/dossier.js`, `db/packs-seed.js` |
| Mini-jeux côté serveur (morpion contre Spy, décryptage), mots pièges | `game/minigames.js`, `game/trap-words.js` |
| Solo (format des enquêtes, moteur découplé, API `/api/solo`, page `/solo`, enquêtes de départ) | `game/solo/case.js`, `game/solo/engine.js`, `routes/solo.js`, `public/solo.html` + `js/solo.js`, `db/solo-seed.js` |
| APK Android (TWA) : config Bubblewrap, workflow de build, `assetlinks.json`, bouton de la vitrine | `android/twa-manifest.json`, `.github/workflows/android.yml`, `lib/android.js`, `docs/ANDROID.md` |
| Temps réel socket.io (pousse les vues, jamais d'action), livraison des notifications | `game/realtime.js` |
| API parties, notifications, Web Push, jeux du QG | `routes/sessions.js` ; push `lib/push.js` ; page `public/partie.html` + `js/partie.js` ; socket côté client `js/live.js` |
| Colonnes ajoutées après coup (SQLite n'a pas `ADD COLUMN IF NOT EXISTS`) | `COLUMNS` dans `db/database.js` |
| Déploiement (script VPS, workflow, pm2, vhost Apache, retour arrière) | `deploy.sh`, `.github/workflows/deploy.yml`, `ecosystem.config.js`, `docs/DEPLOIEMENT.md` |
| Tests | `tests/` (faux serveur Gemini dans `tests/admin.test.js`, faux module de jeu dans `tests/engine.test.js`) |
