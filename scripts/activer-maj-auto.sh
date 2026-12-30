#!/usr/bin/env bash
# Publie la map maintenant, puis toutes les 30 minutes si elle a changé.
# Les autres tâches programmées de l'utilisateur sont conservées.
set -euo pipefail
cd "$(dirname "$0")/.."
ICI=$PWD
MONDE=${MONDE:-/home/debian/bedrock-server/worlds/valbuild}
MARQUE='# guideon-build maj auto'
[ "$(id -u)" -ne 0 ] || { echo "Lance ce script sans sudo." >&2; exit 1; }

if ! ACTUEL=$(crontab -l 2>&1); then
  case "$ACTUEL" in *"no crontab for"*) ACTUEL='' ;; *) echo "ERREUR : crontab illisible : $ACTUEL" >&2; exit 1 ;; esac
fi
AUTRES=$(grep -vF "$MARQUE" <<<"$ACTUEL" || true)

if [ "${1:-}" = --arreter ]; then
  printf '%s\n' "$AUTRES" | crontab -
  echo "Mise à jour automatique arrêtée."
  exit 0
fi

/usr/bin/python3 scripts/publier.py "$MONDE"
LIGNE="*/30 * * * * cd $ICI && { date; /usr/bin/python3 scripts/publier.py $MONDE; } > archive/maj-auto.log 2>&1 $MARQUE"
{ [ -z "$AUTRES" ] || printf '%s\n' "$AUTRES"; printf '%s\n' "$LIGNE"; } | crontab -
echo "Mise à jour automatique activée, toutes les 30 minutes."
