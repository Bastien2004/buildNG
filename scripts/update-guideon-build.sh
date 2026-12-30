#!/usr/bin/env bash
# Met à jour le portail depuis GitHub. À lancer sans sudo.
set -euo pipefail
[ "$(id -u)" -ne 0 ] || { echo "Lance ce script sans sudo." >&2; exit 1; }
cd /var/www/guideon-build
git pull --ff-only
bash scripts/installer.sh
