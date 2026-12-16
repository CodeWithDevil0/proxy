#!/usr/bin/env bash
# Installe ou met à jour aproxy sur un VPS Debian 12 ou 13, derrière Caddy (HTTPS).
#
#   bash deploy/install.sh test.aproxy.art              # essai sur un sous-domaine
#   bash deploy/install.sh aproxy.art www.aproxy.art    # mise en production
#
# Le premier domaine sert le site, les suivants redirigent vers lui. Relancer le
# script met à jour le code et les domaines sans toucher à /etc/aproxy.env.
set -euo pipefail

NODE_MAJOR=24
APP_DIR=/opt/aproxy
NODE_DIR=/opt/node
ENV_FILE=/etc/aproxy.env
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

fail() {
  echo "Erreur : $*" >&2
  exit 1
}

[ "$(id -u)" -eq 0 ] || fail "lance ce script en root (sudo bash deploy/install.sh …)."
[ -f /etc/debian_version ] || fail "ce script est prévu pour Debian."
[ $# -ge 1 ] || fail "indique au moins un domaine, par exemple : bash deploy/install.sh test.aproxy.art"
for domain in "$@"; do
  [[ "$domain" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] || fail "domaine invalide : $domain"
done
MAIN_DOMAIN="$1"
shift

echo "== Paquets Debian"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q ca-certificates curl xz-utils ufw caddy unattended-upgrades

echo "== Node.js $NODE_MAJOR"
case "$(dpkg --print-architecture)" in
  amd64) node_arch=x64 ;;
  arm64) node_arch=arm64 ;;
  *) fail "architecture non prise en charge : $(dpkg --print-architecture)" ;;
esac
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
node_url="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x"
curl -fsSL "$node_url/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
node_file="$(awk -v suffix="-linux-${node_arch}.tar.xz" 'index($2, suffix) { print $2 }' "$tmp/SHASUMS256.txt")"
[ -n "$node_file" ] || fail "archive Node.js introuvable sur $node_url"
node_version="${node_file#node-}"
node_version="${node_version%%-*}"
if [ "$("$NODE_DIR/bin/node" --version 2>/dev/null || true)" != "$node_version" ]; then
  curl -fsSL "$node_url/$node_file" -o "$tmp/$node_file"
  (cd "$tmp" && grep -F "  $node_file" SHASUMS256.txt | sha256sum -c -)
  rm -rf "$NODE_DIR.new"
  mkdir -p "$NODE_DIR.new"
  tar -xJf "$tmp/$node_file" -C "$NODE_DIR.new" --strip-components=1 --no-same-owner
  rm -rf "$NODE_DIR"
  mv "$NODE_DIR.new" "$NODE_DIR"
fi
export PATH="$NODE_DIR/bin:$PATH"
node --version

echo "== Application"
id aproxy >/dev/null 2>&1 || useradd --system --user-group --no-create-home --home-dir "$APP_DIR" --shell /usr/sbin/nologin aproxy
rm -rf "$APP_DIR.new"
mkdir -p "$APP_DIR.new"
cp "$SRC"/*.js "$SRC/package.json" "$SRC/package-lock.json" "$APP_DIR.new/"
cp -r "$SRC/public" "$SRC/views" "$APP_DIR.new/"
(cd "$APP_DIR.new" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
chown -R root:root "$APP_DIR.new"
chmod -R u=rwX,go=rX "$APP_DIR.new"
rm -rf "$APP_DIR.old"
[ ! -d "$APP_DIR" ] || mv "$APP_DIR" "$APP_DIR.old"
mv "$APP_DIR.new" "$APP_DIR"

if [ ! -f "$ENV_FILE" ]; then
  install -m 600 -o root -g root "$SRC/deploy/aproxy.env.example" "$ENV_FILE"
fi
chmod 600 "$ENV_FILE"

install -m 644 "$SRC/deploy/aproxy.service" /etc/systemd/system/aproxy.service
systemctl daemon-reload
systemctl enable aproxy
systemctl restart aproxy

echo "== HTTPS (Caddy)"
{
  echo "$MAIN_DOMAIN {"
  echo "	reverse_proxy 127.0.0.1:3000 {"
  echo "		# chat.js fait confiance à cet en-tête ; sans Cloudflare devant, un visiteur"
  echo "		# pourrait le remplir lui-même et contourner les limites par adresse IP."
  echo "		header_up -CF-Connecting-IP"
  echo "	}"
  echo "}"
  for domain in "$@"; do
    echo
    echo "$domain {"
    echo "	redir https://$MAIN_DOMAIN{uri} permanent"
    echo "}"
  done
} >"$tmp/Caddyfile"
caddy validate --config "$tmp/Caddyfile" --adapter caddyfile
install -m 644 "$tmp/Caddyfile" /etc/caddy/Caddyfile
systemctl enable caddy
systemctl restart caddy

echo "== Pare-feu"
# Ports SSH réellement utilisés, pour ne jamais couper l'accès au VPS.
ssh_ports="$( (sshd -T 2>/dev/null || /usr/sbin/sshd -T 2>/dev/null || true) | awk '$1 == "port" { print $2 }')"
current_port="$(awk '{ print $4 }' <<<"${SSH_CONNECTION:-}")"
for port in 22 $ssh_ports $current_port; do
  ufw allow "$port/tcp" >/dev/null
done
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw allow 443/udp >/dev/null
# Le relais Wisp est ouvert au public : sans cette règle, il peut envoyer du spam
# depuis l'adresse IP du VPS. Le site reçoit ses e-mails par l'API Resend (HTTPS).
ufw deny out proto tcp to any port 25,465,587 >/dev/null
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw --force enable

echo "== Vérification"
for _ in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:3000/health 2>/dev/null; then
    echo
    rm -rf "$APP_DIR.old"
    echo "aproxy répond. Adresse : https://$MAIN_DOMAIN"
    echo "Secrets : nano $ENV_FILE, puis systemctl restart aproxy"
    exit 0
  fi
  sleep 1
done
journalctl -u aproxy -n 40 --no-pager >&2
fail "aproxy ne répond pas. L'ancienne version, s'il y en avait une, est dans $APP_DIR.old."
