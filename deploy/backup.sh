#!/usr/bin/env bash
# Sauvegarde quotidienne de la base : fichier compressé daté, conservé 14 jours.
# À lancer depuis le dossier du projet (planification avec cron : voir README).
set -euo pipefail
cd "$(dirname "$0")/.."
DEST="${BACKUP_DIR:-$HOME/sauvegardes}"
mkdir -p "$DEST"
FICHIER="$DEST/gestion_$(date +%Y-%m-%d_%H%M).sql.gz"
docker compose -f docker-compose.prod.yml exec -T pieces-db pg_dump -U gestion --no-owner gestion | gzip > "$FICHIER"
# refuse un fichier vide ou minuscule (sauvegarde ratée)
[ "$(stat -c%s "$FICHIER")" -gt 2000 ] || { echo "Sauvegarde suspecte : $FICHIER" >&2; exit 1; }
find "$DEST" -name 'gestion_*.sql.gz' -mtime +14 -delete
# copie hors serveur si une destination rclone est configurée : export RCLONE_REMOTE=nom:dossier
if [ -n "${RCLONE_REMOTE:-}" ]; then rclone copy "$FICHIER" "$RCLONE_REMOTE"; fi
echo "OK : $FICHIER"
