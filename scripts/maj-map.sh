#!/usr/bin/env bash
# Met à jour tout de suite la map proposée sur le site, sans arrêter le serveur Minecraft.
#     bash scripts/maj-map.sh
set -euo pipefail
cd "$(dirname "$0")/.."
MONDE=${MONDE:-/home/debian/bedrock-server/worlds/valbuild}
[ "$(id -u)" -ne 0 ] || { echo "Lance ce script sans sudo." >&2; exit 1; }

/usr/bin/python3 scripts/publier.py "$MONDE"
echo "La map du site est à jour."
