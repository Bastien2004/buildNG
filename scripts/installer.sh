#!/usr/bin/env bash
# Installe ou met à jour le portail. Ne touche qu'au conteneur « guideon-build ».
set -euo pipefail
cd "$(dirname "$0")/.."
stop() { echo "ERREUR : $*" >&2; exit 1; }

[ "$(id -u)" -ne 0 ] || stop "lance ce script sans sudo."
docker info >/dev/null 2>&1 || stop "Docker est inaccessible pour $(id -un)."
docker compose version >/dev/null || stop "docker compose est absent."

# Photo des autres services, comparée à la fin.
photo() {
  docker ps -q --no-trunc | xargs -r docker inspect -f '{{.Name}} {{.State.StartedAt}}' | grep -v '^/guideon-build ' | sort
  pgrep -a bedrock_server | sort || true
}
AVANT=$(photo)

DEJA=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' guideon-build 2>/dev/null || true)
if docker inspect guideon-build >/dev/null 2>&1 && [ "$DEJA" != guideon-build ]; then
  stop "un autre conteneur s'appelle déjà guideon-build."
fi

NPM=$(docker ps --format '{{.Names}} {{.Image}}' | awk '/nginx-proxy-manager/{print $1; exit}')
[ -n "$NPM" ] || stop "conteneur nginx-proxy-manager introuvable."

if [ ! -f .env ]; then
  mapfile -t RESEAUX < <(docker inspect -f '{{range $n, $_ := .NetworkSettings.Networks}}{{println $n}}{{end}}' "$NPM" | grep -vE '^(|bridge|host|none)$')
  if [ "${RESEAU_PROXY:-}" ]; then R=$RESEAU_PROXY
  elif printf '%s\n' "${RESEAUX[@]}" | grep -qx nginx-proxy-manager_default; then R=nginx-proxy-manager_default
  elif [ "${#RESEAUX[@]}" -eq 1 ]; then R=${RESEAUX[0]}
  else stop "réseau du proxy à choisir (trouvés : ${RESEAUX[*]:-aucun}). Relance avec : RESEAU_PROXY=nom bash scripts/installer.sh"
  fi
  printf 'PORTAIL_UID=%s\nPORTAIL_GID=%s\nRESEAU_PROXY=%s\nPROXY_HOTE=%s\nORIGINE=https://build.guideon.dev\nDEBIT_MAX_MO=20\n' "$(id -u)" "$(id -g)" "$R" "$NPM" > .env
  chmod 600 .env
fi
RESEAU=$(sed -n 's/^RESEAU_PROXY=//p' .env)
MEMBRES=$(docker network inspect -f '{{range .Containers}}{{.Name}} {{end}}' "$RESEAU") || stop "réseau $RESEAU introuvable."
if grep -qiE 'bedrock|minecraft|survie' <<<"$MEMBRES"; then
  stop "le réseau $RESEAU contient le serveur Minecraft : le portail doit en être isolé."
fi

# Le conteneur tourne avec l'identité de l'utilisateur courant, jamais root.
mkdir -p data archive
chmod 700 data
chmod 750 archive

docker compose build
docker compose up -d --wait --wait-timeout 90

echo "--- Contrôles"
ECHECS=0
controle() { # libellé, commande…
  local nom=$1; shift
  if "$@" >/dev/null 2>&1; then echo "OK     $nom"; else echo "ÉCHEC  $nom"; ECHECS=$((ECHECS + 1)); fi
}
sans_port() { [ -z "$(docker port guideon-build)" ]; }
controle "le proxy joint le portail" docker exec "$NPM" curl -fsS -m 10 http://guideon-build:3000/sante
controle "aucun port exposé" sans_port
controle "le portail ne voit pas les fichiers du VPS" docker exec guideon-build sh -c '! ls /home/debian'
controle "archive en lecture seule" docker exec guideon-build sh -c '! touch /archive/x'
controle "données enregistrables" docker exec guideon-build sh -c 'touch /data/.essai && rm /data/.essai'
controle "démarrage automatique avec le VPS" systemctl is-enabled docker
if [ "$AVANT" = "$(photo)" ]; then echo "OK     Minecraft et les autres conteneurs n'ont pas bougé"
else echo "ATTENTION : un autre service a changé pendant l'installation :"; diff <(echo "$AVANT") <(photo) || true; fi
echo
[ "$ECHECS" -eq 0 ] || stop "$ECHECS contrôle(s) en échec. Voir : docker compose logs --tail 50"
echo "Portail prêt."
