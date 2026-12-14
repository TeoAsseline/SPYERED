# SPYERED

Jeux d'enquête et d'espionnage pour les soirées entre amis, en multijoueur temps réel sur téléphone ou en solo.
Le nom réunit **Spy** (le chat noir mascotte), **Eye** (le logo) et **Red** (la couleur de la direction artistique).

Trois modes de jeu sont prévus :

- **Protocole Foulard Rouge** : chasse en boucle pendant une soirée, orchestrée par un Directeur de l'Agence.
- **Alibi** : interrogatoires croisés de duos dans deux salles en même temps.
- **Opération Dossier Croisé** : déduction par recoupement de traits, avec pouvoirs et quêtes flash, à plusieurs ou en solo.

> État : **étape 10 (mise en ligne)**. Socle, authentification, vitrine, QG, PWA, admin, moteur temps réel, notifications, les trois jeux multijoueurs, le solo et l'APK Android (TWA, construit par GitHub Actions, voir [docs/ANDROID.md](docs/ANDROID.md)) sont en place. Le déploiement automatique est prêt (voir [docs/DEPLOIEMENT.md](docs/DEPLOIEMENT.md)).
> L'admin et les jeux arrivent dans les étapes suivantes (voir `docs/ARCHITECTURE.md`).

## Stack

Node.js 20+ · Express 4 · SQLite (better-sqlite3) · socket.io · Web Push (web-push) · HTML/CSS/JS vanilla, sans build ni CDN.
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
| `TOTP_ENC_KEY` | **oui en prod** | Chiffre les secrets 2FA (et la clé Gemini) en base ; ne jamais la changer ensuite | `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` |
| `ALLOW_REGISTRATION` | non | `false` ferme les inscriptions | `true` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | oui en prod | Envoi des e-mails (confirmation, connexion, mot de passe oublié). Sans eux, en développement, les liens s'affichent dans la console | `smtp-relay.brevo.com`, `587` |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET` | non | Cloudflare Turnstile à l'inscription, actif si les deux sont présents | — |
| `AUTH_LIMIT_PER_10MIN` | non | Inscriptions et envois de liens par IP toutes les 10 minutes | `20` |
| `PWNED_CHECK` | non | `false` coupe la vérification des mots de passe ayant fuité (tests hors ligne) | `true` |
| `EMAIL_DNS_CHECK` | non | `false` coupe la vérification MX des adresses (tests hors ligne) | `true` |
| `GEMINI_API_KEY` | non | Clé Gemini ; se saisit plutôt dans l'admin (chiffrée en base). Si définie ici, elle est prioritaire | — |
| `GEMINI_IP_FAMILY` | non | Joindre Gemini en IPv4 (`4`, défaut), IPv6 (`6`) ou au choix du système (`0`). Google refuse l'IPv6 du VPS OVH (page 403 générique) | `4` |
| `SECURITY_NPM_AUDIT` | non | `false` : `/admin/securite` ne lance pas `npm audit` (tests hors ligne) | `true` |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | non | Clés Web Push. Absentes : générées au premier démarrage et gardées en base (privée chiffrée avec `TOTP_ENC_KEY`) | — |
| `VAPID_SUBJECT` | non | Contact annoncé aux services push (`mailto:` ou URL du site) | `https://spyered.teoasseline.fr` |
| `PUSH_SEND` | non | `false` : aucune notification push n'est envoyée (tests) | `true` |
| `GAME_TZ` | non | Fuseau des heures de la soirée (trêves de Foulard Rouge) | `Europe/Paris` |
| `ANDROID_PACKAGE` | non | Identifiant du paquet de l'APK (à ne plus changer une fois distribué) | `fr.teoasseline.spyered` |
| `ANDROID_CERT_SHA256` | oui pour l'APK | Empreinte(s) SHA-256 de la clé de signature, publiée(s) dans `/.well-known/assetlinks.json` ; vide : 404 et barre d'adresse dans l'APK | `AB:CD:…` (32 octets) |
| `APK_URL` | non | Lien du bouton « Télécharger l'APK » ; vide : bouton désactivé | `https://github.com/TeoAsseline/SPYERED/releases/latest/download/spyered.apk` |

## Scripts npm

| Commande | Rôle |
|---|---|
| `npm start` | Serveur de production |
| `npm run dev` | Serveur avec rechargement automatique |
| `npm test` | Tests (`node:test`, base temporaire) |
| `npm run check` | Vérifie la syntaxe de tous les fichiers JS |
| `npm run icons` | Régénère le logo SVG et les icônes PNG depuis `scripts/logo.js` |
| `npm run admin:promote -- <email>` | Donne les droits d'administrateur à un compte confirmé (`--retirer` pour les retirer) |

## Déploiement et sauvegardes

**Un push sur `main` déploie** : GitHub Actions lance la vérification (`npm run check`, `npm test`), puis `deploy.sh`
sur le VPS (attente des parties en cours, copie de la base, mise à jour, contrôle de santé, retour arrière
automatique). Première mise en ligne, secrets et retour arrière manuel : [docs/DEPLOIEMENT.md](docs/DEPLOIEMENT.md).
La base de production (`data/`) n'est jamais versionnée ; `deploy.sh` la copie dans `backups/` avant chaque déploiement. Les photos des quêtes flash vivent à côté d'elle (`data/quests/`) et sont effacées en fin de partie.

Le temps réel passe par WebSocket : le reverse proxy Apache doit relayer `/socket.io/` en `ws://`
(`mod_proxy_wstunnel`, règle `RewriteCond %{HTTP:Upgrade} websocket`), comme pour MenQuizz.

## Documentation

- `docs/ARCHITECTURE.md` : dossiers, modèle de données, plan d'implémentation.
- `docs/SECURITE.md` : modèle de menace, authentification, sessions, ce qui est accepté.
- `CLAUDE.md` : ce qu'un agent doit savoir avant de toucher au code.
