#!/usr/bin/env bash
#
# deploy.sh — mise à jour de SPYERED sur le VPS.
#
# Lancé par GitHub Actions via SSH, ou à la main : /var/www/SPYERED/deploy.sh
# La clé SSH de déploiement est restreinte à cette seule commande, donc le
# script ne reçoit aucun argument.
#
# Si l'application ne répond plus après la mise à jour, la version précédente
# est restaurée automatiquement (code, dépendances ; la base est sauvegardée avant).

set -Eeuo pipefail   # -E : le piège ERR vaut aussi dans les fonctions

APP_DIR="${APP_DIR:-/var/www/SPYERED}"
PM2_NAME="${PM2_NAME:-spyered}"
HEALTH_PATH="${HEALTH_PATH:-/health}"
PORT_PAR_DEFAUT=7800
HEALTH_RETRIES=20
WAIT_GAMES_MAX=600          # secondes : au plus 10 min d'attente avant de couper des parties en cours
BACKUPS_KEPT=5

log()  { printf '\n\033[1;34m▸ %s\033[0m\n' "$1"; }
fail() { printf '\n\033[1;31m✖ %s\033[0m\n' "$1" >&2; }

cd "$APP_DIR"

# Le port vit dans le .env du serveur : on le lit plutôt que de le figer ici.
PORT="$(sed -n 's/^PORT=\([0-9]\{1,\}\).*/\1/p' .env 2>/dev/null | head -1 || true)"
HEALTH_URL="http://127.0.0.1:${PORT:-$PORT_PAR_DEFAUT}${HEALTH_PATH}"

# ── Ce qui est en ligne, et ce qui devrait l'être ───────────────
PREVIOUS="$(git rev-parse HEAD)"
git fetch --prune origin main
TARGET="$(git rev-parse origin/main)"

if [ "$PREVIOUS" = "$TARGET" ]; then
  log "Déjà à jour sur ${TARGET:0:8} — rien à faire."
  exit 0
fi

log "Mise à jour ${PREVIOUS:0:8} → ${TARGET:0:8}"
git --no-pager log --oneline "$PREVIOUS..$TARGET" | sed 's/^/    /'

# ── Parties en cours : on attend une accalmie (10 min au plus) ──
# L'état des parties est en base : elles reprennent après le redémarrage et les téléphones se
# reconnectent seuls. Mais une coupure en pleine confrontation d'Alibi ou en pleine quête se
# remarque : on attend qu'aucune partie lancée n'ait de joueur connecté.
json_num() { sed -n "s/.*\"$1\":\([0-9]\{1,\}\).*/\1/p" | head -1; }
waited=0
while :; do
  HEALTH="$(curl -s --max-time 3 "$HEALTH_URL" || true)"
  RUNNING="$(printf '%s' "$HEALTH" | json_num runningSessions)"
  USERS="$(printf '%s' "$HEALTH" | json_num users)"
  if [ -z "$RUNNING" ] || [ "$RUNNING" = "0" ] || [ "${USERS:-0}" = "0" ]; then break; fi
  if [ "$waited" -ge "$WAIT_GAMES_MAX" ]; then
    log "Toujours $RUNNING partie(s) en cours après ${WAIT_GAMES_MAX} s — redémarrage quand même (elles reprendront)."
    break
  fi
  [ $((waited % 60)) -eq 0 ] && log "$RUNNING partie(s) en cours, $USERS joueur(s) connecté(s) — attente (${waited} s)"
  sleep 10
  waited=$((waited + 10))
done

# ── Copie de la base avant toute modification ───────────────────
# API backup de better-sqlite3 : copie cohérente même pendant que l'app écrit (WAL).
log "Sauvegarde de la base"
mkdir -p backups
BACKUP_FILE="backups/pre-deploy-${PREVIOUS:0:8}.db"
if ! node -e '
  require("dotenv").config();
  const path = require("path");
  const raw = process.env.DB_PATH || "./data/spyered.db";
  const src = path.isAbsolute(raw) ? raw : path.join(process.cwd(), raw);
  if (!require("fs").existsSync(src)) { console.log("    (aucune base à sauvegarder)"); process.exit(0); }
  const db = new (require("better-sqlite3"))(src, { readonly: true, fileMustExist: true });
  db.backup(process.argv[1]).then(() => { db.close(); console.log("    → " + process.argv[1]); })
    .catch(e => { console.error(e.message); process.exit(1); });
' "$BACKUP_FILE"; then
  fail "Sauvegarde impossible — déploiement annulé, rien n'a changé."
  exit 1
fi
# On garde les $BACKUPS_KEPT plus récentes.
ls -1t backups/pre-deploy-*.db 2>/dev/null | tail -n +$((BACKUPS_KEPT + 1)) | xargs -r rm -f --

# ── Dépendances : seulement si elles ont bougé ──────────────────
install_deps_if_needed() {
  local from="$1" to="$2"
  if ! git diff --quiet "$from" "$to" -- package.json package-lock.json; then
    log "Dépendances modifiées — npm ci"
    npm ci --omit=dev
  fi
}

# ── Retour arrière ──────────────────────────────────────────────
# Appelé sur TOUT échec après le reset (npm ci, pm2, contrôle de santé) : on revient
# toujours à la version qui tournait. Les migrations étant additives (CLAUDE.md), l'ancien
# code accepte une base déjà migrée ; sinon, la copie ci-dessus permet de la restaurer.
rollback() {
  local reason="$1"
  trap - ERR
  set +e
  fail "$reason — retour à ${PREVIOUS:0:8}"
  git reset --hard "$PREVIOUS"
  # Dépendances réinstallées sans condition : un npm ci interrompu a pu vider node_modules.
  npm ci --omit=dev
  pm2 restart "$PM2_NAME" --update-env

  printf '\n--- 40 dernières lignes de pm2 ---\n'
  pm2 logs "$PM2_NAME" --lines 40 --nostream || true
  printf '\nBase d’avant le déploiement : %s\n' "$BACKUP_FILE"
  exit 1
}
trap 'rollback "Échec à la ligne $LINENO"' ERR

# reset plutôt que pull : le serveur reflète exactement la branche,
# sans jamais rester bloqué sur un conflit local.
git reset --hard "$TARGET"
install_deps_if_needed "$PREVIOUS" "$TARGET"

log "Redémarrage de $PM2_NAME"
pm2 restart "$PM2_NAME" --update-env

# ── Contrôle de santé ───────────────────────────────────────────
# /health répond 200 avec le commit en cours : on vérifie que c'est bien la nouvelle version
# qui répond (et pas l'ancienne encore en train de s'arrêter).
log "Vérification de $HEALTH_URL"
for _ in $(seq 1 "$HEALTH_RETRIES"); do
  BODY="$(curl -s --max-time 3 "$HEALTH_URL" || true)"
  if printf '%s' "$BODY" | grep -q "\"commit\":\"${TARGET:0:8}\""; then
    log "En ligne sur ${TARGET:0:8} ✅"
    trap - ERR
    exit 0
  fi
  sleep 1
done

rollback "La nouvelle version ne répond pas après $HEALTH_RETRIES secondes (dernière réponse : ${BODY:-aucune})"
