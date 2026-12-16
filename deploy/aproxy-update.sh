#!/usr/bin/env bash
# Met aproxy à jour si la branche suivie a changé sur GitHub. Installé dans
# /usr/local/sbin/aproxy-update par enable-auto-update.sh, lancé chaque minute
# par aproxy-update.timer.
#
# Seul le code du site est remplacé. Ce script, le service systemd, Caddy et le
# pare-feu ne changent jamais depuis GitHub : pour eux, relancer install.sh.
set -euo pipefail

CONF_DIR=/etc/aproxy-update
STATE_DIR=/var/lib/aproxy-update
APP_DIR=/opt/aproxy
HEALTH_URL=http://127.0.0.1:3000/health
export PATH="/opt/node/bin:$PATH"

# <5> et <3> : niveaux lus par journald, inutiles dans un terminal.
log() { if [ -t 1 ]; then echo "$*"; else echo "<5>$*"; fi; }
fail() {
  if [ -t 1 ]; then echo "Erreur : $*" >&2; else echo "<3>Erreur : $*"; fi
  exit 1
}

mkdir -p "$STATE_DIR"
exec 9>"$STATE_DIR/lock"
flock -n 9 || exit 0

# Arrêt du VPS en plein remplacement : on remet la version précédente.
if [ ! -d "$APP_DIR" ] && [ -d "$APP_DIR.old" ]; then
  mv "$APP_DIR.old" "$APP_DIR"
  systemctl restart aproxy || true
fi

# shellcheck source=/dev/null
. "$CONF_DIR/config" # REPO et BRANCH
export GIT_TERMINAL_PROMPT=0
export GIT_SSH_COMMAND="ssh -i $CONF_DIR/id_ed25519 -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=15 -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$CONF_DIR/known_hosts"

repo="$STATE_DIR/repo.git"
[ -d "$repo" ] || git init -q --bare "$repo"
git -C "$repo" fetch -q --depth=1 "$REPO" "$BRANCH" || fail "GitHub injoignable ou clé refusée."
commit="$(git -C "$repo" rev-parse FETCH_HEAD)"

# Un commit déjà en place, ou déjà refusé, n'est pas réessayé toutes les minutes.
[ "$commit" != "$(cat "$STATE_DIR/deployed" 2>/dev/null || true)" ] || exit 0
[ "$commit" != "$(cat "$STATE_DIR/refused" 2>/dev/null || true)" ] || exit 0

refuse() {
  echo "$commit" >"$STATE_DIR/refused"
  rm -rf "$APP_DIR.new"
  fail "commit ${commit:0:7} refusé : $*. Le site garde la version précédente."
}

log "Nouvelle version ${commit:0:7} : $(git -C "$repo" log -1 --format=%s "$commit")"
for file in server.js private-net.js package.json package-lock.json; do
  git -C "$repo" cat-file -e "$commit:$file" 2>/dev/null || refuse "$file manque"
done

rm -rf "$APP_DIR.new"
mkdir -p "$APP_DIR.new"
git -C "$repo" archive "$commit" | tar -x -C "$APP_DIR.new" --no-same-owner
for file in "$APP_DIR.new"/*.js; do
  node --check "$file" || refuse "erreur de syntaxe dans ${file##*/}"
done
if ! (cd "$APP_DIR.new" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund) >"$STATE_DIR/npm.log" 2>&1; then
  head -n 8 "$STATE_DIR/npm.log"
  refuse "npm ci a échoué (détail dans $STATE_DIR/npm.log)"
fi
chmod -R u=rwX,go=rX "$APP_DIR.new"

healthy() {
  for _ in $(seq 1 20); do
    sleep 1
    if curl -fsS -o /dev/null --max-time 3 "$HEALTH_URL" 2>/dev/null; then return 0; fi
  done
  return 1
}

rm -rf "$APP_DIR.old"
mv "$APP_DIR" "$APP_DIR.old"
mv "$APP_DIR.new" "$APP_DIR"
systemctl restart aproxy || true
if ! healthy; then
  mv "$APP_DIR" "$APP_DIR.new"
  mv "$APP_DIR.old" "$APP_DIR"
  systemctl restart aproxy || true
  refuse "le site ne démarre pas"
fi

echo "$commit" >"$STATE_DIR/deployed"
rm -rf "$APP_DIR.old"
log "Version ${commit:0:7} en ligne."
