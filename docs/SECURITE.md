# Sécurité de SPYERED

Référence commune : `../STANDARDS.md` (NIST SP 800-63B-4, OWASP ASVS 5).

## Modèle de menace, en bref

- **Ce qu'on protège** : les comptes (prise de contrôle, usurpation d'adresse), l'équité des parties
  (un joueur ne doit pas voir la cible ou le mot piège d'un autre), l'espace admin (clé Gemini,
  configuration des jeux), la vie privée (e-mails, photos de quêtes).
- **Qui attaque** : un joueur curieux qui inspecte le réseau ou le code du navigateur, un robot
  qui teste des mots de passe ou crée des comptes, un site tiers qui tente une requête avec le
  cookie du visiteur (CSRF), quelqu'un qui récupère une copie de la base.

## Authentification

| Point | Choix |
|---|---|
| Hachage | argon2id, 19 Mio, t=2, p=1 ; re-hachage automatique si les paramètres changent |
| Politique | 12 à 128 caractères, NFKC, aucune règle de composition ; refus des mots de passe ayant fuité (Pwned Passwords, k-anonymat, 2 s max) et des mots trop prévisibles (pseudo, prénom, adresse, nom du site) |
| Réponses neutres | connexion, inscription, lien de connexion, mot de passe oublié, changement d'adresse : même réponse que le compte existe ou non ; hachage factice pour égaliser le temps |
| Anti pré-détournement | à la première confirmation d'une adresse, le mot de passe n'est gardé que si le lien est ouvert dans le navigateur qui a fait l'inscription ; sinon il est effacé et toutes les sessions sont coupées |
| Liens e-mail | 32 octets aléatoires, stockés en SHA-256, usage unique, consommés en POST uniquement, un seul lien actif par compte et par usage, 1 e-mail par minute et par adresse |
| Mot de passe oublié | la politique est vérifiée avant de consommer le lien (une faute de frappe ne le grille pas) ; succès = toutes les sessions coupées, aucune ouverte (la 2FA reste exigée à la connexion) |
| 2FA | TOTP (otplib), secret chiffré en AES-256-GCM (`TOTP_ENC_KEY`), fenêtre ±1 pas, rejeu refusé (`totp_last_step`, écriture conditionnelle), 10 codes de secours hachés à usage unique ; obligatoire pour les admins, non désactivable par eux ; un lien e-mail ne la contourne pas |
| Changement d'adresse | mot de passe (et code 2FA) redemandé, lien vers la nouvelle adresse, avis à l'ancienne |

## Sessions

- Cookie `spyered.sid` : `httpOnly`, `secure` en production, `SameSite=Lax` ; stockage SQLite.
- Régénérée à la connexion ; `logout` = destruction côté serveur.
- 30 jours d'inactivité (cookie roulant), 90 jours au plus après la connexion.
- `session_version` recopiée dans la session et vérifiée à chaque requête : changement de mot de
  passe, réinitialisation, 2FA, changement d'adresse, promotion admin → toutes les autres sessions coupées.
- Compte suspendu (`disabled_at`) → session invalidée immédiatement.

## Limites anti-abus

- Freins persistés en SQLite (`rate_limits`) sur la connexion, la 2FA et les ré-authentifications :
  par IP (IPv6 regroupée par /64), par compte depuis une IP, par compte depuis partout. Délai
  progressif, plafonné à 1 min pour le compte seul : un attaquant ne peut pas verrouiller sa victime.
- Limiteurs en mémoire, bornés, pour les rafales (inscriptions, envois de liens, API globale).
- Turnstile facultatif à l'inscription.

## Requêtes et navigateur

- CSRF : `SameSite=Lax` + contrôle `Origin`/`Referer` sur toute requête POST, PUT, PATCH, DELETE ; JSON uniquement
  (pas de `express.urlencoded`).
- CSP stricte sans `unsafe-inline` ni CDN ; seul Turnstile est autorisé, et seulement s'il est configuré.
- HSTS en production, `nosniff`, `frame-ancestors 'none'`, `Referrer-Policy`, `Permissions-Policy`.
- Tout texte injecté dans le HTML est échappé (`Spy.esc`) ou posé en `textContent`.
- Liens et QR codes construits depuis `BASE_URL`, jamais depuis l'en-tête `Host`.
- En production, l'app refuse de démarrer sans `BASE_URL` en https, `SESSION_SECRET` solide et `TOTP_ENC_KEY` valide.

## Espace admin

- Trois conditions : `is_admin`, 2FA active (non désactivable par un admin), puis déverrouillage par un code frais.
- Cookie séparé `spyered.admin` (`path=/admin`, `HttpOnly`, `SameSite=Strict`, 12 h), jeton haché en base et lié à
  `session_version` : changer de mot de passe ou de 2FA referme l'admin.
- Déverrouillage freiné comme la connexion (table `rate_limits`, portée `admin`) ; échecs journalisés.
- Un compte non admin reçoit une 404 sur `/admin` et son API : l'espace ne s'annonce pas.
- Journal `admin_audit` (IP hachée avec le secret de session) pour chaque action.
- Clé Gemini : chiffrée en base, jamais renvoyée au navigateur (4 derniers caractères seulement), retirée des
  messages d'erreur de Google. Quotas par compte et global pour borner le coût.

## Parties et temps réel

- Socket.io : connexion refusée sans session valide ou depuis une origine étrangère (`allowRequest`), session
  revérifiée à chaque événement (mot de passe changé = socket raccroché), 40 événements / 10 s, 12 sockets par compte,
  messages de 8 Ko au plus. Suivre une partie exige d'en être membre.
- Le socket ne reçoit aucune action : tout passe par l'API (contrôle d'origine CSRF, limiteurs, validation).
- Vues calculées par joueur : un non-membre ne voit ni la liste ni l'état ; un module ne renvoie que ce que le
  joueur a le droit de voir (cible, mot piège, faux indice jamais marqués comme tels).
- Noms d'action vérifiés avec `hasOwnProperty` (pas de `constructor` ou de `__proto__` appelable).
- Web Push : abonnement validé (HTTPS, clés au bon format), 10 appareils par compte, abonnements morts supprimés
  (404/410). Contenu chiffré de bout en bout par le protocole ; seuls le titre et le texte sont envoyés.

## Protocole Foulard Rouge

- Un agent ne reçoit que sa cible, son mode et son mot ; un éliminé ne voit plus rien de la boucle. Seul le
  Directeur voit tout. Le drapeau « faux » d'un indice n'est révélé qu'à la fin, dans le récapitulatif.
- Chaque action vérifie le rôle (Directeur ou agent en vie) et l'état relu dans la transaction ; une action
  refusée ne prévient personne (les notifications partent après validation).

## Alibi

- Un joueur ne reçoit le texte de **son** alibi que pendant la lecture ; jamais celui d'un autre duo. Les
  questions et réponses attendues ne vont qu'aux investigateurs de la confrontation (et pas à un hôte suspect).
- L'hôte ne voit au salon que le titre et le thème. `GET /api/alibis/:id` est réservé à l'auteur ; l'IA exige
  une adresse confirmée et un limiteur dédié ; les textes sont validés (longueurs, pas de `<` `>` dans les titres)
  et toujours échappés à l'affichage.

## Opération Dossier Croisé

- Un joueur ne reçoit que sa fiche et les critères de sa cible obtenus en jeu : jamais son nom de code, son
  identifiant, ni la fiche d'un autre, ni l'identité de son chasseur. Le drapeau « faux » du Brouilleur reste côté
  serveur (notifications `is_fake`) jusqu'au récapitulatif. Le code du décryptage n'est envoyé qu'une fois fini.
- Photos des quêtes : corps binaire limité à 8 Mo et 6 envois par minute, réencodées par sharp (refus de ce qui
  n'est pas une image, métadonnées GPS et appareil retirées), visibles par leur auteur et leur validateur seulement
  (`Cache-Control: no-store`), rangées hors de `public/`, effacées en fin de partie et par la purge horaire.
- Mini-jeux joués côté serveur : le client n'envoie que ses coups.

## Mode solo

- Le client ne reçoit ni le coupable, ni le mot piège, ni la bonne réponse du duel (ordre mélangé, sans drapeau)
  avant la fin de la partie ; seules les révélations payées sont envoyées. Le code du décryptage reste secret.
- Tout est rejoué et vérifié côté serveur (actions, délais, score) ; une partie n'est lisible que par son joueur.
  Actions limitées à 40 par 10 s, génération par l'IA à 5 par minute.

## Application Android

- La clé de signature n'est jamais versionnée (`.gitignore`) ni affichée : elle vit chez Téo et dans les secrets
  GitHub, est décodée le temps du build puis effacée ; seuls son empreinte publique et le SHA-256 de l'APK sont
  publiés dans le résumé du workflow.
- `assetlinks.json` ne déclare que notre paquet et nos empreintes (format validé au démarrage) : aucune autre app
  ne peut ouvrir le site en plein écran sous notre nom. `APK_URL` doit être en `https://` et est échappée.
- Le build vérifie qu'aucune adresse locale (icônes servies pendant la construction) ne finit dans l'APK.

## Volontairement accepté

- **APK hors Play Store** : installé depuis une Release GitHub, il demande d'autoriser les sources inconnues ; le
  SHA-256 du fichier est publié dans le résumé du workflow pour qui veut le vérifier.

- **Contestation à Dossier Croisé** : sans arbitre (l'hôte joue), une cible peut contester à tort ; elle reste
  en jeu et son chasseur garde son mot piège. Décision de Téo (validation par la cible).

- **Adresse non confirmée** : un compte peut se connecter et rejoindre une partie avant de confirmer
  son adresse (pour ne pas bloquer quelqu'un en pleine soirée). Créer une partie et utiliser l'IA
  exigent une adresse confirmée ; les comptes jamais confirmés sont purgés après 7 jours ; l'anti
  pré-détournement couvre l'usurpation d'adresse.
- Les pseudos sont publics (visibles des autres joueurs) : « pseudo déjà pris » ne révèle rien de sensible.
- Sans SMTP, en développement uniquement, les liens sont renvoyés à l'interface (`devLink`). En
  production, jamais.
