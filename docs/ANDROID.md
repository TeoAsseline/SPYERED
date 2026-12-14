# Application Android (TWA)

L'APK est une **Trusted Web Activity** : une coquille Android qui ouvre `https://spyered.teoasseline.fr/app` en plein
écran dans le moteur de Chrome. Tout le jeu reste le site : **une mise à jour du site arrive toute seule dans l'app**,
sans nouvel APK. On ne reconstruit l'APK que pour changer son nom, son icône, ses couleurs ou son identifiant.

- Notifications : déléguées au site (Web Push), avec la demande d'autorisation d'Android 13+. Sons et vibrations :
  ceux du site (`public/js/sound.js`).
- Identifiant : `fr.teoasseline.spyered` (ne plus jamais le changer une fois l'APK distribué).
- Configuration : `android/twa-manifest.json` (format [Bubblewrap](https://github.com/GoogleChromeLabs/bubblewrap)).
- Construction : `.github/workflows/android.yml` (JDK 17, SDK Android et Bubblewrap fournis par GitHub), publiée
  dans une **Release GitHub** (`spyered.apk`, plus `spyered.aab` pour un éventuel Play Store).
- Plein écran : Android vérifie `https://spyered.teoasseline.fr/.well-known/assetlinks.json`, généré par l'app depuis
  `ANDROID_CERT_SHA256`. Sans cette preuve, l'APK marche quand même mais affiche une barre d'adresse.

## Mise en place (une seule fois, par Téo)

### 1. Créer la clé de signature

La clé signe toutes les versions de l'APK. **La perdre = ne plus pouvoir mettre à jour l'app chez les joueurs** :
la garder hors du dépôt, avec ses mots de passe, dans un gestionnaire de mots de passe ou une sauvegarde chiffrée.

`keytool` est fourni avec Java (absent de ce PC) :

```powershell
winget install EclipseAdoptium.Temurin.17.JDK
```

Puis, dans un nouveau terminal (keytool demande les mots de passe et l'identité ; l'alias doit être `spyered`) :

```powershell
& "$env:ProgramFiles\Eclipse Adoptium\jdk-17*\bin\keytool.exe" -genkeypair -v -keystore "$HOME\spyered-android.keystore" -alias spyered -keyalg RSA -keysize 2048 -validity 10000
```

Si le chemin avec `*` n'est pas trouvé, remplacer `jdk-17*` par le nom exact du dossier dans `C:\Program Files\Eclipse Adoptium`.

### 2. Lire l'empreinte SHA-256

```powershell
& "$env:ProgramFiles\Eclipse Adoptium\jdk-17*\bin\keytool.exe" -list -v -keystore "$HOME\spyered-android.keystore" -alias spyered
```

La ligne `SHA256: AB:CD:…` est la valeur de `ANDROID_CERT_SHA256` (le workflow l'affiche aussi dans son résumé).

### 3. Donner la clé à GitHub

Encoder le fichier en base64 (copié dans le presse-papiers) :

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("$HOME\spyered-android.keystore")) | Set-Clipboard
```

Sur GitHub : dépôt → Settings → Secrets and variables → Actions → New repository secret :

| Secret | Valeur |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | le contenu du presse-papiers |
| `ANDROID_KEYSTORE_PASSWORD` | le mot de passe du keystore |
| `ANDROID_KEY_PASSWORD` | le mot de passe de la clé `spyered` (souvent le même) |

### 4. Le dépôt doit être public

Le bouton de la vitrine télécharge `releases/latest/download/spyered.apk` : un visiteur ne peut le faire que si le
dépôt est public. Sinon, garder `APK_URL` vide (bouton « Bientôt disponible ») ou héberger l'APK ailleurs.

## Publier une version

```powershell
git tag android-v1.0.0
```

```powershell
git push origin android-v1.0.0
```

(ou Actions → « APK Android » → Run workflow). Le code de version Android est dérivé de `X.Y.Z`
(`X×10000 + Y×100 + Z`) : chaque nouvelle version doit être plus grande que la précédente.

## Sur le VPS (étape 10)

Dans le `.env`, puis redémarrer l'app :

```
ANDROID_CERT_SHA256=<empreinte de l'étape 2>
APK_URL=https://github.com/TeoAsseline/SPYERED/releases/latest/download/spyered.apk
```

Vérifier ensuite `https://spyered.teoasseline.fr/.well-known/assetlinks.json` et, sur un téléphone, que l'app
s'ouvre sans barre d'adresse. Une empreinte mal recopiée n'empêche pas l'app de marcher (barre d'adresse visible) ;
une valeur mal formée empêche le serveur de démarrer (garde-fou).

## Construire à la main (facultatif)

Avec Node, un JDK 17 et le SDK Android : `npm i -g @bubblewrap/cli`, puis dans un dossier contenant une copie de
`android/twa-manifest.json` et le keystore (`./android.keystore`) : `bubblewrap update --skipVersionUpgrade`
puis `bubblewrap build`. Le site doit alors être en ligne (les icônes sont téléchargées depuis son adresse).
