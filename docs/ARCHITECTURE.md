# Architecture de SPYERED

## Dossiers

```
server.js              point d'entrée : Express, en-têtes, pages, santé, arrêt propre
lib/                   modules serveur transverses (sécurité, assets, mots de passe, TOTP, freins, mails…)
middleware/            sessions, contrôle d'accès, CSRF
routes/                routeurs Express de l'API (auth, account…)
db/database.js         ouverture SQLite, migrations, données de départ
db/connection.js       connexion partagée ; db/users.js : requêtes des comptes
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

## Authentification (étape 1)

- Inscription : pseudo (unique, public), prénom affiché en jeu, e-mail, mot de passe. La réponse est
  toujours « vérifie tes mails », que l'adresse soit libre ou non (sinon un mail « tu as déjà un compte » part).
- Les liens e-mail (`/lien/:token`) : un GET n'affiche qu'une page, seul le POST consomme le jeton
  (les antivirus de messagerie visitent les liens). Confirmation 24 h, connexion 15 min, nouvelle adresse
  et mot de passe oublié 30 min, usage unique, stockés en SHA-256.
- Une adresse non confirmée peut se connecter et rejoindre une partie ; créer une partie exigera
  `requireVerified`. Les comptes jamais confirmés sont supprimés après 7 jours.
- Après connexion, l'utilisateur arrive sur le QG `/app`.
- Détails de sécurité : `docs/SECURITE.md`.

## Vitrine, app et PWA (étape 2)

| Adresse | Rôle | Indexée |
|---|---|---|
| `/` | site vitrine : les 3 jeux, le fonctionnement, l'APK (bientôt) | oui |
| `/app` | QG de l'agent : briefing de Spy, rejoindre par code, lancer un jeu | non (connexion) |
| `/compte` | dossier d'agent | non |
| `/hors-ligne` | page de secours du service worker | non |

- Les pages n'existent qu'à une adresse : `/app.html` répond 404.
- `robots.txt`, `sitemap.xml` et `sw.js` sont servis par `server.js` avec `{{BASE_URL}}` et
  `{{ASSET_VERSION}}` remplacés. Le service worker ne met jamais en cache l'API, socket.io, les liens
  ni les pages ; il garde les ressources versionnées (sauf en développement) et la page hors ligne.
- Sons : `public/js/sound.js`, synthétisés en Web Audio (aucun fichier) : `Spy.sound.play('notify' |
  'success' | 'denied' | 'alert' | 'stamp' | 'reveal' | 'tick' | 'click' | 'type')` et `Spy.vibrate(motif)`,
  qui respectent les préférences du compte.
- Vignette de partage `og.png` (1200×630) générée par `npm run icons`.

## Directeur de l'Agence (étape 3)

- Accès : compte `is_admin` (`npm run admin:promote`) + 2FA active + déverrouillage par un code
  TOTP frais (cookie `spyered.admin`, `path=/admin`, `SameSite=Strict`, 12 h, haché dans `admin_sessions`).
  Un non-admin reçoit une 404. Toute action est inscrite dans `admin_audit` (onglet Journal).
- `/admin` : Agents (suspendre, déconnecter, droits, supprimer), Opérations (parties, annulation),
  Jeux (réglages, pouvoirs, quêtes), Mots pièges, IA, Journal. `/admin/stats` et `/admin/securite` : STANDARDS § 3 et 4.
- **Configurable sans code** : `db/catalog.js` décrit les réglages de chaque jeu (type, bornes, défaut), les
  briques d'effet des pouvoirs (`fake_hint`, `force_reveal`, `counter_intel`, `extra_hint`, `hunter_trace`,
  `shield`) et les types de quêtes (`photo`, `tictactoe`, `decrypt`, `free`). L'admin génère ses formulaires
  depuis ce catalogue et le serveur valide avec les mêmes descriptions. Ajouter une brique = l'ajouter au
  catalogue **et** l'implémenter dans le moteur du jeu (étape 7).
- Une partie copie ses règles à sa création (`game_sessions.config_json`) : modifier l'admin ne change pas une
  partie en cours.
- IA : clé Gemini testée auprès de Google puis chiffrée (AES-256-GCM, `TOTP_ENC_KEY`) ; modèle, quotas par compte
  et global, un prompt système par usage (JSON imposé), bouton « Essayer ». Chaque appel est journalisé dans
  `ai_generations`.

## Moteur de parties (étape 4)

- **La base fait foi** : partie, joueurs, état de chaque jeu (`state_json`) et journal (`session_events`) sont en
  SQLite. Un redémarrage du serveur ne perd rien : les téléphones se reconnectent et redemandent leur vue.
- **Les actions passent par l'API REST** (`/api/sessions/:code/…`) : contrôle d'origine, limiteur, transaction.
  Le socket ne fait que **pousser** : à chaque changement, `game/realtime.js` recalcule la vue de chaque compte
  qui regarde la partie (`engine.stateFor`) et la lui envoie. Personne ne reçoit l'état brut.
- **Modules de jeu** (`game/modules/<code>.js`, étapes 5 à 7) : `validateStart`, `start`, `viewFor`, `actions`,
  `tick` (toutes les 5 s), `onLeave`. Sans module, un jeu a déjà son salon, mais ne se lance pas.
- Code de partie : 6 caractères sans 0/O/1/I/L (se dicte à voix haute). Lien `/partie/<CODE>` partageable.
- Rôles : à Foulard Rouge, l'hôte est le Directeur (il ne joue pas) ; ailleurs il joue. Une adresse non
  confirmée peut rejoindre ; créer exige une adresse confirmée. Au plus 3 parties ouvertes par hôte.
- **Notifications** : `engine.notify` → ligne `notifications` (le drapeau `is_fake` y reste, jamais envoyé) →
  socket si l'app est ouverte et visible (toast, son, vibration), sinon Web Push. Clés VAPID générées une fois,
  privée chiffrée. Le QG affiche les transmissions et propose d'activer le push sur l'appareil.

## Protocole Foulard Rouge (étape 5)

- Module `game/modules/foulard.js`, client `public/js/games/foulard.js`. Le créateur est le **Directeur** : hors de
  la boucle, il voit la boucle complète (cibles, modes, mots), les signalements, et envoie des indices vrais ou
  faux. Il règle les trêves au salon comme en cours de partie, arbitre les contestations, peut exclure un agent.
- Lancement : boucle fermée tirée au hasard (`crypto.randomInt`). Chaque agent reçoit une cible et un mode parmi
  ceux autorisés (Poison, Mot de passe) ; un mot piège jamais servi deux fois dans la partie (table `trap_words`).
- Élimination : l'assassin signale → la victime confirme ou conteste (le Directeur tranche) ; confirmation
  automatique après `autoConfirmMin` minutes (horloge du moteur). L'assassin hérite de la cible de sa victime avec
  une **nouvelle** mission : la victime, sortie du jeu, ne connaît donc ni la cible ni le mot de son assassin.
- Un départ ou une exclusion retire l'agent de la boucle sans compter d'élimination. Trêves en heure de la soirée
  (`GAME_TZ`), y compris à cheval sur minuit. Fin à `finalists` survivants (2 par défaut), classés premiers ;
  les autres du dernier tombé au premier. Le récapitulatif révèle modes, mots et faux indices.
- Côté agent, la carte de mission est scellée par défaut (on l'ouvre à l'abri des regards).

## Alibi (étape 6)

- Module `game/modules/alibi.js`, client `public/js/games/alibi.js`, bibliothèque `lib/alibis.js` (API
  `/api/alibis`, atelier `/alibis`). 6 joueurs minimum, nombre pair : duos tirés au hasard au lancement.
- Alibis : de l'Agence (`db/alibis-seed.js`, 8 complets et 4 pitchs), écrits par les joueurs (privés ou publics)
  ou générés par Gemini. Questions « préparées » (réponse dans le texte) ou « imprévues ». L'hôte choisit au salon
  (titre et thème seulement, badges « Déjà joué » / « Nouveau » d'après `alibi_plays`) ; l'app complète avec
  des alibis jamais joués par les membres. Un alibi joué et supprimé devient privé et sans auteur.
- Phases 1 et 2 : un alibi complet différent par duo ; confrontations à deux duos (salle 1 : premier membre de
  chaque duo, salle 2 : second), le duo impair passe seul. Phase 2 : les 2es passent 1ers face à un nouvel
  adversaire, le duo seul change. Phase 3 (facultative) : pitch de deux lignes au plus, questions imprévues (ou
  libres), posées en alternance. Investigateurs : deux joueurs des duos non interrogés (les moins sollicités),
  l'hôte à défaut.
- Console : la réponse de l'autre salle reste cachée tant qu'on n'a pas saisi la sienne ; verdict cohérent (+1)
  ou contradiction ; chat entre investigateurs. Fin : classement des duos (même rang et score pour les deux
  membres). Tout l'état vit dans `state_json` : les tables `alibi_duos`, `alibi_rounds`, `alibi_answers` et
  `alibi_chat` restent inutilisées.

## Opération Dossier Croisé (étape 7)

- Module `game/modules/dossier.js`, client `public/js/games/dossier.js`, packs `lib/packs.js`, routes `/api/dossier`
  (`routes/dossier.js` : génération et complément de pack par Gemini, envoi et consultation des photos).
- Salon : l'hôte (qui joue) règle la durée (`engine.saveConfig`) et choisit un pack (titre, thème, nombre de fiches,
  « Déjà joué » d'après `game_sessions.pack_id`) ou « Au hasard ». Un pack trop petit est complété par l'IA juste
  avant le lancement (`beforeStart` côté client, fiches `generated_extra`). 3 packs de 8 fiches de départ.
- Lancement : une fiche fictive par joueur (5 critères), boucle de chasse, `knownAtStart` critères de la cible
  connus (2 par défaut, décision de Téo), 0 à 3 pouvoirs tirés selon leur poids.
- Désignation : erreur → attente `wrongGuessCooldownMin`, indice au chasseur de l'erreur, contre-espionnage de la
  personne visée ; succès → mot piège (`game/trap-words.js`, commun avec Foulard Rouge). Déclaration → la cible
  confirme ou conteste (la déclaration tombe : pas d'arbitre puisque l'hôte joue) ; confirmée d'office après
  `autoConfirmMin`. Le chasseur hérite de la cible de sa victime avec un nouveau dossier.
- Horloge : un indice vrai à chacun toutes les `hintEveryMin`, une quête flash à un joueur toutes les
  `questEveryMin` (table `quest_instances`) : morpion et décryptage joués côté serveur (`game/minigames.js`),
  photo ou défi libre validés sur l'honneur ou par un autre joueur tiré au sort (accepté d'office après 5 min).
  Échec ou temps écoulé : un trait du joueur révélé à son chasseur. Récompenses : indice, pouvoir débloqué,
  attentes remises à zéro.
- Pouvoirs : briques `EFFECTS` de `db/catalog.js` (faux indice, révélation forcée choisie par la cible en 3 min,
  contre-espionnage, indice en plus, contre-filature, bouclier).
- Fin : `finalists` survivants (tous premiers) ou heure prévue (survivants classés par éliminations, décision de
  Téo), puis les éliminés du dernier au premier tombé. Le récapitulatif révèle toutes les fiches et les faux indices.
- Carnet de notes : table `player_notes`, enregistrement automatique. Tout le reste vit dans `state_json` ;
  `dossier_assignments`, `dossier_contracts` et `player_powers` restent inutilisées, `dossier_guesses`,
  `power_uses` et `quest_instances` servent de journal.

## Dossier Croisé en solo (étape 8)

- Découplé du moteur multijoueur : `game/solo/case.js` (format d'une enquête, `schema_version` 1, validation,
  lecture de l'IA) et `game/solo/engine.js` (partie, actions, délais, score), API `/api/solo`, page `/solo`.
  Une V2 = un nouveau `schema_version` lu dans `case.js` et de nouvelles actions dans `ACTIONS`.
- Enquête (décisions de Téo) : dossier recherché connu, fiches des 6 suspects cachées ; 1 action = 1 critère
  révélé ; mini-défis (morpion, décryptage, `game/minigames.js`) : +2 actions, 5 au plus. Accusation à tort :
  1 point de couverture. Duel : majorité de bonnes réponses (ordre mélangé, chrono par réplique) ; mauvaise
  réponse ou temps écoulé : 1 point de couverture. Fins : `caught`, `exposed`, `escaped`, `timeout`, `abandoned`.
- Pas de tâche de fond : les délais sont appliqués à chaque requête (`settle`). Une seule partie en cours par
  compte (une nouvelle abandonne l'ancienne). Score à la victoire (temps, actions, couverture, duel), affiché dans
  l'historique du compte et comme record par enquête ; pas de classement public.
- Enquêtes : 3 de l'Agence (`db/solo-seed.js`, jouables sans IA) et celles générées par Gemini (visibles de leur
  auteur seulement, adresse confirmée exigée pour générer ; jouer ne l'exige pas).

## Application Android (étape 9)

- Trusted Web Activity : l'APK ouvre `/app` en plein écran dans Chrome ; tout le reste est le site (mises à jour
  automatiques, Web Push délégué, sons). Détails, clé et publication : [ANDROID.md](ANDROID.md).
- `android/twa-manifest.json` (Bubblewrap) → `.github/workflows/android.yml` sur un tag `android-vX.Y.Z` : projet
  généré avec les icônes de `public/` servies localement, APK signé (secrets du dépôt), Release GitHub.
- `lib/android.js` : `/.well-known/assetlinks.json` (`ANDROID_PACKAGE`, `ANDROID_CERT_SHA256`) et bouton
  « Télécharger l'APK » de la vitrine (`APK_URL`, marqueur `{{APK_DOWNLOAD}}` du rendu des pages).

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
| 1 | Authentification (argon2id, vérification d'email, magic link, 2FA, limites) | ✅ |
| 2 | Site vitrine, coquille de l'app, sons, PWA | ✅ |
| 3 | Admin « Directeur de l'Agence » : comptes, stats, sécurité, Gemini, configuration des jeux | ✅ |
| 4 | Moteur de sessions commun : salons, socket.io, reprise, notifications et Web Push | ✅ |
| 5 | Jeu 1 : Protocole Foulard Rouge | ✅ |
| 6 | Jeu 2 : Alibi | ✅ |
| 7 | Jeu 3 : Opération Dossier Croisé | ✅ |
| 8 | Solo V1 | ✅ |
| 9 | APK Android (TWA) | ✅ |
| 10 | Mise en ligne : deploy.sh, workflow, VPS | ✅ (code) — mise en ligne avec Téo |
