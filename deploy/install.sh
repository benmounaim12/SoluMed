#!/usr/bin/env bash
# Installation complète sur un serveur Ubuntu/Debian neuf. À lancer en root, depuis le dossier du projet cloné :
#   sudo -i   puis   cd ~/gestion && bash deploy/install.sh
# Rejouable sans risque : un .env existant n'est jamais écrasé.
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "Lance ce script en root (sudo -i)." >&2; exit 1; }
cd "$(dirname "$0")/.."
PROJET="$(pwd)"

echo "== 1/6 Mises à jour et sécurité =="
export DEBIAN_FRONTEND=noninteractive
apt-get update -y && apt-get upgrade -y
apt-get install -y ufw fail2ban unattended-upgrades git curl ca-certificates
ufw allow OpenSSH >/dev/null && ufw allow 80/tcp >/dev/null && ufw allow 443/tcp >/dev/null && ufw --force enable
systemctl enable --now fail2ban >/dev/null 2>&1 || true

echo "== 2/6 Mémoire d'échange (si moins de 3 Go de RAM) =="
RAM_MB=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
if [ "$RAM_MB" -lt 3000 ] && ! swapon --show | grep -q swapfile; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "== 3/6 Docker =="
command -v docker >/dev/null || curl -fsSL https://get.docker.com | sh

echo "== 4/6 Configuration (.env) =="
if [ -f .env ]; then
  echo ".env déjà présent : conservé."
else
  IP=$(curl -4 -fsS https://api.ipify.org || true)
  DEFAUT="gestion.${IP//./-}.sslip.io"
  read -r -p "Adresse du site [${DEFAUT}] (ex. pieces.exemple.ma quand le DNS est prêt) : " DOMAIN
  DOMAIN=${DOMAIN:-$DEFAUT}
  read -r -p "E-mail du compte gérant : " ADMIN_EMAIL
  while true; do
    read -r -s -p "Mot de passe du gérant (12 caractères minimum) : " ADMIN_PASSWORD; echo
    case "$ADMIN_PASSWORD" in *"'"*) echo "L'apostrophe n'est pas acceptée dans ce mot de passe."; continue;; esac
    [ "${#ADMIN_PASSWORD}" -ge 12 ] && break || echo "Trop court."
  done
  umask 077
  {
    echo "DOMAIN=$DOMAIN"
    echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
    echo "JWT_SECRET=$(openssl rand -hex 32)"
    echo "ADMIN_EMAIL=$ADMIN_EMAIL"
    echo "ADMIN_PASSWORD='${ADMIN_PASSWORD}'"
    echo "ADMIN_NOM=Gérant"
  } > .env
  chmod 600 .env
fi

echo "== 5/6 Lancement =="
docker compose -f docker-compose.prod.yml up -d --build
for i in $(seq 1 40); do
  docker compose -f docker-compose.prod.yml logs pieces 2>/dev/null | grep -q "API prête" && break
  sleep 3
done
docker compose -f docker-compose.prod.yml logs --tail 5 pieces

echo "== 6/6 Sauvegarde quotidienne (02h30) =="
chmod +x deploy/backup.sh
CRONLINE="30 2 * * * $PROJET/deploy/backup.sh >> /root/sauvegardes.log 2>&1"
( crontab -l 2>/dev/null | grep -v 'deploy/backup.sh' ; echo "$CRONLINE" ) | crontab -
./deploy/backup.sh || echo "Première sauvegarde non faite (base encore vide ?) : on réessaiera cette nuit."

DOM=$(grep '^DOMAIN=' .env | cut -d= -f2)
echo
echo "Terminé. Ouvre https://$DOM (le certificat HTTPS peut demander une minute)."
