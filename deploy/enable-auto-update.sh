#!/usr/bin/env bash
# Active la mise à jour automatique : le VPS suit la branche main sur GitHub.
#
#   sudo bash deploy/enable-auto-update.sh
#
# Si le dépôt devient privé, le suivre par SSH :
#
#   sudo bash deploy/enable-auto-update.sh git@github.com:CodeWithDevil0/proxy.git
#
# Cette forme affiche d'abord une clé à ajouter sur GitHub (lecture seule) ;
# relancer ensuite la même commande. install.sh doit avoir réussi avant.
set -euo pipefail

REPO="${1:-https://github.com/CodeWithDevil0/proxy.git}"
BRANCH="${2:-main}"
CONF_DIR=/etc/aproxy-update
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

fail() {
  echo "Erreur : $*" >&2
  exit 1
}

[ "$(id -u)" -eq 0 ] || fail "lance ce script avec sudo."
[ -x /opt/node/bin/node ] && [ -d /opt/aproxy ] || fail "lance d'abord deploy/install.sh."
[[ "$REPO" =~ ^(git@github\.com:|https://github\.com/)[A-Za-z0-9._-]+/[A-Za-z0-9._-]+\.git$ ]] || fail "dépôt invalide : $REPO"
[[ "$BRANCH" =~ ^[A-Za-z0-9._/-]+$ ]] || fail "branche invalide : $BRANCH"

export DEBIAN_FRONTEND=noninteractive
apt-get install -y -q git openssh-client curl >/dev/null

install -d -m 700 "$CONF_DIR"
printf 'REPO=%s\nBRANCH=%s\n' "$REPO" "$BRANCH" >"$CONF_DIR/config"
# Un dépôt public se lit en HTTPS, sans clé. Un dépôt privé demande une clé.
if [[ "$REPO" == git@* ]]; then
  [ -f "$CONF_DIR/id_ed25519" ] || ssh-keygen -q -t ed25519 -N "" -C "vps-aproxy" -f "$CONF_DIR/id_ed25519"

  # Clés d'hôte officielles de GitHub, lues en HTTPS : un faux serveur est refusé.
  curl -fsSL https://api.github.com/meta | /opt/node/bin/node -e '
    let body = "";
    process.stdin.on("data", (chunk) => (body += chunk)).on("end", () => {
      const keys = JSON.parse(body).ssh_keys;
      if (!Array.isArray(keys) || !keys.length) process.exit(1);
      for (const key of keys) console.log("github.com " + key);
    });
  ' >"$CONF_DIR/known_hosts.new" || fail "clés d'hôte GitHub illisibles, réessaie."
  mv "$CONF_DIR/known_hosts.new" "$CONF_DIR/known_hosts"

  if ! GIT_SSH_COMMAND="ssh -i $CONF_DIR/id_ed25519 -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=15 -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$CONF_DIR/known_hosts" \
    git ls-remote --exit-code "$REPO" "refs/heads/$BRANCH" >/dev/null; then
    path="${REPO#git@github.com:}"
    echo
    echo "GitHub ne connaît pas encore ce VPS. Ajoute cette clé ici :"
    echo "  https://github.com/${path%.git}/settings/keys/new"
    echo "  Title : vps-aproxy — laisse « Allow write access » décoché"
    echo
    cat "$CONF_DIR/id_ed25519.pub"
    echo
    echo "Puis relance la même commande."
    exit 0
  fi
fi

install -m 755 "$SRC/aproxy-update.sh" /usr/local/sbin/aproxy-update
install -m 644 "$SRC/aproxy-update.service" "$SRC/aproxy-update.timer" /etc/systemd/system/
systemctl daemon-reload
# Relancer ce script redonne sa chance à un commit refusé.
rm -f /var/lib/aproxy-update/refused
/usr/local/sbin/aproxy-update
systemctl enable --now aproxy-update.timer

echo
echo "Mise à jour automatique active : $REPO, branche $BRANCH, vérifiée chaque minute."
echo "Suivi : sudo journalctl -u aproxy-update -n 20 --no-pager"
