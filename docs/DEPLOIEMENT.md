# Mise en ligne et déploiement

SPYERED tourne sur le VPS commun (voir `INFRASTRUCTURE.md` du dépôt TeoAsselineFR) :

| pm2 | Chemin | Port | Domaine |
|---|---|---|---|
| `spyered` | `/var/www/SPYERED` | 7800 | spyered.teoasseline.fr |

**Un push sur `main` déploie** : `.github/workflows/deploy.yml` lance `npm ci`, `npm run check` et `npm test`,
puis se connecte en SSH au VPS, ce qui exécute `deploy.sh` (et rien d'autre). Tant que les secrets du VPS ne
sont pas renseignés, le déploiement est ignoré (notice, pas d'échec).

## Ce que fait `deploy.sh`

1. Compare `HEAD` et `origin/main` ; rien de neuf → s'arrête.
2. Attend qu'aucune partie lancée n'ait de joueur connecté (10 min au plus, puis redémarre quand même : l'état
   des parties est en base et les téléphones se reconnectent seuls).
3. Copie la base (`backups/pre-deploy-<commit>.db`, 5 gardées), `git reset --hard`, `npm ci --omit=dev` si les
   dépendances ont changé, `pm2 restart`.
4. Vérifie que `/health` répond avec le **nouveau** commit ; sinon revient à la version précédente et affiche
   les logs pm2.

## Première mise en ligne (une seule fois)

Les commandes VPS se lancent en `root` (`ssh debian@51.210.13.237` puis `sudo -i`).

### 1. DNS (OVH)

Enregistrement `CNAME` (comme les autres apps) : sous-domaine `spyered` (le nom seul) → `teoasseline.fr.`
(avec le point final). Seul `teoasseline.fr` porte l'adresse du VPS : un changement d'IP ne se fait qu'à un endroit.
Attendre que `dig +short spyered.teoasseline.fr` réponde `teoasseline.fr.` puis `51.210.13.237`.

### 2. Cloner et installer

```bash
cd /var/www && git clone https://github.com/TeoAsseline/SPYERED.git && cd SPYERED
npm ci --omit=dev
cp .env.example .env && nano .env
```

Dans `.env`, au minimum :

| Variable | Valeur |
|---|---|
| `NODE_ENV` | `production` |
| `PORT`, `HOST` | `7800`, `127.0.0.1` |
| `BASE_URL` | `https://spyered.teoasseline.fr` |
| `SESSION_SECRET` | `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` |
| `TOTP_ENC_KEY` | `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` |
| `SMTP_*` | les réglages d'envoi d'e-mails (comme les autres apps) |
| `ANDROID_CERT_SHA256`, `APK_URL` | voir [ANDROID.md](ANDROID.md) (peuvent attendre) |

Le reste a des valeurs par défaut (tableau complet dans le README). La clé Gemini se saisit ensuite dans
l'admin. ⚠️ Garder `TOTP_ENC_KEY` : la perdre rend illisibles les secrets 2FA et la clé Gemini en base.

### 3. pm2

```bash
pm2 start ecosystem.config.js && pm2 save
curl -s http://127.0.0.1:7800/health
```

### 4. Apache

`/etc/apache2/sites-available/spyered.conf` :

```apache
<VirtualHost *:80>
    ServerName spyered.teoasseline.fr

    ProxyPreserveHost On
    # Indispensable : sans lui, le cookie de session sécurisé n'est jamais posé (connexion qui boucle).
    RequestHeader set X-Forwarded-Proto expr=%{REQUEST_SCHEME}

    # Temps réel (socket.io) : sans cette règle, le salon s'affiche mais rien ne bouge.
    RewriteEngine On
    RewriteCond %{HTTP:Upgrade} =websocket [NC]
    RewriteRule ^/socket\.io/(.*) ws://127.0.0.1:7800/socket.io/$1 [P,L]

    ProxyPass / http://127.0.0.1:7800/
    ProxyPassReverse / http://127.0.0.1:7800/

    # Photos des quêtes flash : 8 Mo au plus côté app.
    LimitRequestBody 10485760
</VirtualHost>
```

```bash
a2ensite spyered && apache2ctl configtest && systemctl reload apache2
certbot --apache -d spyered.teoasseline.fr
grep -E "socket\.io|X-Forwarded-Proto" /etc/apache2/sites-available/spyered-le-ssl.conf
```

Le `grep` doit afficher les deux lignes : certbot ne les recopie pas toujours dans le vhost HTTPS (sinon,
les ajouter à la main puis `systemctl reload apache2`).

### 5. Compte admin

S'inscrire sur le site, confirmer l'adresse, puis sur le VPS :

```bash
cd /var/www/SPYERED && npm run admin:promote -- <ton e-mail>
```

La 2FA est demandée à la première ouverture de `/admin`.

### 6. Déploiement automatique

Une clé SSH dédiée, restreinte à `deploy.sh`. Sur ton PC :

```powershell
ssh-keygen -t ed25519 -f "$HOME\.ssh\spyered_deploy" -N '""' -C "deploy-spyered"
```

Sur le VPS, ajouter **une ligne** à `/root/.ssh/authorized_keys` (le contenu de `spyered_deploy.pub` à la fin) :

```
command="/var/www/SPYERED/deploy.sh",no-port-forwarding,no-agent-forwarding,no-X11-forwarding,no-pty ssh-ed25519 AAAA... deploy-spyered
```

Secrets GitHub (dépôt → Settings → Secrets and variables → Actions) :

| Secret | Valeur |
|---|---|
| `VPS_HOST` | `51.210.13.237` |
| `VPS_USER` | `root` |
| `VPS_SSH_KEY` | tout le contenu de `spyered_deploy` (la clé **privée**) |
| `VPS_KNOWN_HOSTS` | la sortie de `ssh-keyscan 51.210.13.237` |

Test : Actions → « Déploiement » → Run workflow. Le job doit finir par « Déjà à jour … — rien à faire. »

### 7. Après

- Ajouter SPYERED au tableau de `INFRASTRUCTURE.md` (TeoAsselineFR) et passer le prochain port libre à 7900.
- Ajouter le site au hub depuis `/admin` de teoasseline.fr.
- Sauvegardes restic : ajouter `/var/www/SPYERED/data/` (base et photos) et le `.env` au script du VPS.

## Retour arrière manuel

```bash
cd /var/www/SPYERED
git log --oneline -5
git reset --hard <commit> && npm ci --omit=dev && pm2 restart spyered --update-env
```

Base : `pm2 stop spyered`, copier `backups/pre-deploy-<commit>.db` sur `data/spyered.db` (supprimer
`data/spyered.db-wal` et `-shm`), puis `pm2 start spyered`. Les migrations étant additives, l'ancien code
fonctionne aussi sur une base déjà migrée : restaurer la base n'est utile qu'en cas de données abîmées.
