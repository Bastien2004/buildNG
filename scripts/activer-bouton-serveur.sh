#!/usr/bin/env bash
# Active le bouton « Mettre à jour le serveur » de la page de téléchargement (compte admin).
# Ne lance aucune mise à jour. Pour l'enlever : bash scripts/activer-bouton-serveur.sh --arreter
set -euo pipefail
cd "$(dirname "$0")/.."
ICI=$PWD
SCRIPT=${SCRIPT_BEDROCK:-/home/debian/update-bedrock-build.sh}
MARQUE='# guideon-build bouton serveur'
stop() { echo "ERREUR : $*" >&2; exit 1; }
[ "$(id -u)" -ne 0 ] || stop "lance ce script sans sudo."

if ! ACTUEL=$(crontab -l 2>&1); then
  case "$ACTUEL" in *"no crontab for"*) ACTUEL='' ;; *) stop "crontab illisible : $ACTUEL" ;; esac
fi
AUTRES=$(grep -vF "$MARQUE" <<<"$ACTUEL" || true)

if [ "${1:-}" = --arreter ]; then
  printf '%s\n' "$AUTRES" | crontab -
  rm -f archive/serveur-build.json data/maj-serveur.demande
  echo "Bouton désactivé."
  exit 0
fi

[ -f "$SCRIPT" ] || stop "$SCRIPT est introuvable."
bash -n "$SCRIPT" || stop "$SCRIPT contient une erreur."
for c in flock curl; do command -v $c >/dev/null || stop "$c est absent."; done
# Bedrock-Survie ne doit jamais être arrêté : on refuse un script qui pourrait le viser.
SUSPECT=$(grep -nEi 'survie|killall|pkill' "$SCRIPT" | grep -vE '^[0-9]+:[[:space:]]*#' || true)
if [ -n "$SUSPECT" ] && [ "${1:-}" != --verifie ]; then
  echo "Bouton NON activé : ces lignes de $SCRIPT pourraient toucher le serveur Survie." >&2
  echo "$SUSPECT" >&2
  echo "Fais-les vérifier avant de continuer." >&2
  exit 1
fi

rm -f data/maj-serveur.demande
[ -f archive/serveur-build.json ] || (umask 027; echo '{"statut":"pret","debut":0,"fin":null}' > archive/serveur-build.json)
LIGNE="* * * * * cd $ICI && /usr/bin/env bash scripts/maj-serveur.sh > archive/maj-serveur-cron.log 2>&1 $MARQUE"
{ [ -z "$AUTRES" ] || printf '%s\n' "$AUTRES"; printf '%s\n' "$LIGNE"; } | crontab -
echo "Bouton activé : il est sous le téléchargement, avec un compte admin."
