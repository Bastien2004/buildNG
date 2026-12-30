#!/usr/bin/env bash
# Examine le VPS en LECTURE SEULE : aucun fichier, conteneur ou service n'est modifié.
# N'affiche ni mot de passe, ni variable d'environnement.
set -u
titre() { printf '\n=== %s ===\n' "$1"; }

titre "Système"
. /etc/os-release; echo "$PRETTY_NAME, $(nproc) cœurs, utilisateur $(id -un) ($(id -u):$(id -g))"
free -h | sed -n '1,2p'
df -h /home/debian | tail -1
echo "Docker au démarrage : $(systemctl is-enabled docker 2>/dev/null || echo inconnu)"
docker compose version
python3 --version

titre "Conteneurs"
docker ps --format '{{.Names}} | {{.Image}} | {{.Ports}} | {{.Status}}'

titre "Reverse proxy"
NPM=$(docker ps --format '{{.Names}} {{.Image}}' | awk '/nginx-proxy-manager/{print $1; exit}')
echo "Conteneur : ${NPM:-introuvable}"
if [ -n "$NPM" ]; then
  echo "Réseaux : $(docker inspect -f '{{range $n, $_ := .NetworkSettings.Networks}}{{$n}} {{end}}' "$NPM")"
  for r in $(docker inspect -f '{{range $n, $_ := .NetworkSettings.Networks}}{{$n}} {{end}}' "$NPM"); do
    echo "  $r contient : $(docker network inspect -f '{{range .Containers}}{{.Name}} {{end}}' "$r")"
  done
  echo "Domaines déjà configurés :"
  docker exec "$NPM" sh -c 'grep -hE "^ *server_name" /data/nginx/proxy_host/*.conf 2>/dev/null' | sort -u
  titre "Certificats SSL"
  docker exec "$NPM" sh -c 'for c in /etc/letsencrypt/live/*/fullchain.pem; do [ -f "$c" ] && openssl x509 -in "$c" -noout -ext subjectAltName -enddate 2>/dev/null | grep -E "DNS:|notAfter"; done'
fi

titre "Ports en écoute"
ss -Hltnu | awk '{print $1, $5}' | sort -u

titre "Serveur Minecraft (vérification seule)"
pgrep -a bedrock_server || echo "aucun processus nommé bedrock_server"
ls -ld /home/debian/bedrock-server/worlds/valbuild
ls -l /home/debian/valbuild-backup.zip /home/debian/valbuild.mcworld

titre "Dossier bedrock-portal existant (noms seulement)"
ls -la /home/debian/bedrock-portal 2>/dev/null | head -30

titre "DNS"
echo "build.guideon.dev -> $(getent ahostsv4 build.guideon.dev | awk 'NR==1{print $1}')"
echo "guideon.dev       -> $(getent ahostsv4 guideon.dev | awk 'NR==1{print $1}')"
ls -d /var/www/guideon-build /home/debian/sites/guideon-build 2>/dev/null
exit 0
