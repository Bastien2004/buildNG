#!/usr/bin/env bash
# Lancé chaque minute par cron. Si un administrateur a cliqué sur « Mettre à jour le serveur »,
# lance update-bedrock-build.sh, et rien d'autre. Le contenu de la demande n'est jamais lu.
# Rien n'est écrit dans data/, où le portail peut écrire : un lien piégé ne mènerait nulle part.
set -euo pipefail
umask 027
export PATH=$PATH:/usr/local/sbin:/usr/local/bin:/usr/sbin:/sbin
cd "$(dirname "$0")/.."
SCRIPT=${SCRIPT_BEDROCK:-/home/debian/update-bedrock-build.sh}
SERVEUR=${SERVEUR_BEDROCK:-/home/debian/bedrock-server}
SERVICE=${SERVICE_BEDROCK:-bedrock}
ATTENTE=${ATTENTE_REPONSE:-40}
PLACE_MIN_KO=${PLACE_MIN_KO:-4000000}
DEMANDE=data/maj-serveur.demande
ETAT=archive/serveur-build.json

exec 9> archive/.verrou-serveur
flock -n 9 || exit 0

ecrire() { # statut
  printf '{"statut":"%s","debut":%s,"fin":%s}\n' "$1" "$DEBUT" "${2:-null}" > "$ETAT.tmp"
  mv -f "$ETAT.tmp" "$ETAT"
}
[ -f "$ETAT" ] || exit 0   # bouton non activé
DEBUT=$(sed -n 's/.*"debut":\([0-9]\{1,12\}\).*/\1/p' "$ETAT")
DEBUT=${DEBUT:-0}
MAINTENANT=$(date +%s)

# Le verrou est libre : une mise à jour encore « en cours » a été interrompue (VPS redémarré).
if grep -q '"en_cours"' "$ETAT"; then ecrire erreur "$MAINTENANT"; fi

[ -f "$DEMANDE" ] && [ ! -L "$DEMANDE" ] || exit 0
DEPOSEE=$(stat -c %Y "$DEMANDE")
rm -f "$DEMANDE"           # avant tout : une demande ne sert qu'une fois
[ $((MAINTENANT - DEPOSEE)) -lt 600 ] || exit 0    # trop vieille : pas de redémarrage surprise
[ $((MAINTENANT - DEBUT)) -ge 300 ] || exit 0      # jamais deux fois en 5 minutes

DEBUT=$MAINTENANT
# Le script garde une sauvegarde à chaque passage.
if [ "$(df --output=avail "$SERVEUR" | tail -1)" -lt "$PLACE_MIN_KO" ]; then ecrire place "$MAINTENANT"; exit 0; fi
ecrire en_cours

# Verrou fermé pour le script : le serveur Minecraft qu'il démarre ne doit pas le garder.
CODE=0
(cd "$(dirname "$SCRIPT")" && exec bash "$SCRIPT") > archive/maj-serveur.log 2>&1 < /dev/null 9>&- || CODE=$?
if [ "$CODE" -ne 0 ]; then echo "Code de sortie : $CODE" >> archive/maj-serveur.log; ecrire erreur "$(date +%s)"; exit 0; fi

PORT=$(sed -n 's/^server-port=\([0-9]*\).*/\1/p' "$SERVEUR/server.properties")
repond() {
  local fin=$((SECONDS + ATTENTE))
  while :; do
    [ -z "$(curl -fs -m 5 "http://127.0.0.1:${PORT:-19132}/v1/join" 2>/dev/null || true)" ] || return 0
    [ "$SECONDS" -lt "$fin" ] || return 1
    sleep 2
  done
}
# Il arrive que Bedrock démarre sans ouvrir son port : personne ne peut entrer. Un simple
# redémarrage suffit. Survie ne risque rien : le service doit lancer l'exécutable de Build.
for essai in 1 2 3; do
  if repond; then ecrire termine "$(date +%s)"; exit 0; fi
  [ "$essai" -lt 3 ] || break
  systemctl show -p ExecStart "$SERVICE" 2>/dev/null | grep -F "$SERVEUR/bedrock_server" > /dev/null || { echo "Le service $SERVICE n'est pas celui de Build : pas de redémarrage."; break; }
  echo "Port ${PORT:-19132} fermé : redémarrage de $SERVICE ($essai sur 2)."
  sudo -n systemctl restart "$SERVICE" < /dev/null || break
done >> archive/maj-serveur.log 2>&1 9>&-
ecrire a_verifier "$(date +%s)"
