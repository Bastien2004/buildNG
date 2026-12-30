# GuideON Build : portail de téléchargement de la map

Site : https://build.guideon.dev. Un seul conteneur (`guideon-build`), sans dépendance npm.

```
Navigateur ─HTTPS─> nginx-proxy-manager ─réseau Docker─> guideon-build:3000
                                                          ├─ ./data     comptes et journaux (SQLite)
                                                          └─ ./archive  map publiée, lecture seule
```

Le conteneur ne voit ni `worlds`, ni le reste du VPS, n'ouvre aucun port, et ne tourne pas en root.
Toutes les commandes se lancent dans `/var/www/guideon-build`, **sans sudo**.

## Installer

```bash
sudo mkdir -p /var/www/guideon-build
sudo chown debian:debian /var/www/guideon-build
git clone https://github.com/Bastien2004/buildNG.git /var/www/guideon-build
cd /var/www/guideon-build
bash scripts/diagnostic-vps.sh    # lecture seule
bash scripts/installer.sh         # crée .env, construit et lance le conteneur guideon-build
cp scripts/update-guideon-build.sh /home/debian/
```

Il n'y a ni PHP, ni composer, ni conteneur nginx : le proxy parle directement à `guideon-build`, port 3000.

## Mettre à jour après un commit

```bash
bash /home/debian/update-guideon-build.sh
```

`data/`, `archive/` et `.env` ne sont pas dans Git : les comptes et la map sont conservés.

## Map toujours à jour

```bash
bash scripts/activer-maj-auto.sh
```

Toutes les 30 minutes, la map du serveur Build est lue et publiée si elle a changé. Le serveur Minecraft
n'est ni arrêté, ni modifié. Journal : `archive/maj-auto.log`. Pour arrêter : `bash scripts/activer-maj-auto.sh --arreter`.

Pour mettre la map à jour tout de suite, sans attendre : `bash scripts/maj-map.sh`.

## Bouton « Mettre à jour le serveur »

```bash
bash scripts/activer-bouton-serveur.sh
```

Sous le téléchargement, visible seulement avec un compte `admin`, le bouton dépose une demande dans `data/`. Chaque minute, `scripts/maj-serveur.sh` (cron du VPS)
la lit et lance seulement `/home/debian/update-bedrock-build.sh`. Le portail n'a accès ni au VPS, ni à Docker, ni au
serveur Minecraft. Journal : `archive/maj-serveur.log`. Pour l'enlever : `bash scripts/activer-bouton-serveur.sh --arreter`.

## Publier une sauvegarde à la main

```bash
python3 scripts/publier.py /home/debian/valbuild-backup.zip
```

La source peut aussi être un `.mcworld`. Elle est contrôlée, le `.mcworld` proposé en téléchargement principal est préparé, puis le portail bascule d'un coup, sans redémarrage.
En cas de problème, l'ancienne version reste en ligne. Les deux dernières versions sont gardées.

Une sauvegarde copiée pendant que le serveur écrit peut être incohérente, même si le ZIP est valide.
Méthode sûre, dans la console Bedrock : `save hold`, `save query` jusqu'à « Data saved », copie, puis `save resume`.

## Comptes

La révocation ferme les sessions et coupe les téléchargements en cours en une seconde environ.
Un fichier déjà téléchargé ne peut pas être repris.

Depuis le VPS (il n'y a pas de page d'administration) :

```bash
docker exec -it guideon-build node src/cli.js ajouter NOM          # membre
docker exec -it guideon-build node src/cli.js ajouter NOM admin
docker exec -it guideon-build node src/cli.js mot-de-passe NOM
docker exec guideon-build node src/cli.js revoquer NOM
docker exec guideon-build node src/cli.js reactiver NOM
docker exec guideon-build node src/cli.js supprimer NOM
docker exec guideon-build node src/cli.js lister
docker exec guideon-build node src/cli.js debloquer                # après trop d'échecs
docker exec guideon-build node src/cli.js journal                  # derniers téléchargements et connexions
docker exec guideon-build node src/cli.js partager NOM             # compte commun, téléchargement seulement
```

## Proxy (nginx-proxy-manager)

Proxy Host : domaine `build.guideon.dev`, schéma `http`, hôte `guideon-build`, port `3000`,
« Block Common Exploits » activé, « Cache Assets » désactivé. Onglet SSL : nouveau certificat Let's Encrypt, « Force SSL », « HTTP/2 ».
Il faut d'abord un enregistrement DNS `A` : `build` vers l'adresse du VPS.

## Sécurité

- Mots de passe en Argon2id (64 Mo, 3 passes) ; jetons de session stockés sous forme d'empreinte.
- Sessions : 2 h d'inactivité, 12 h au maximum.
- Sur 15 minutes : 5 échecs par compte et adresse, 20 par adresse, 60 par plage IPv6 /48, 50 par compte (sauf depuis une adresse déjà connue de ce compte).
- Seul le conteneur du proxy (`PROXY_HOTE` dans `.env`) peut parler au portail.
- Journaux (avec adresses IP) effacés après 90 jours.
- Débit total limité à 20 Mo/s (`DEBIT_MAX_MO` dans `.env`) pour préserver le serveur Minecraft.

Si `node src/cli.js journal` montre la même adresse IP privée pour tout le monde, le proxy ne reçoit pas
les vraies adresses : les limites par adresse deviennent communes à tous les visiteurs.

## Développement

```bash
npm test                          # Node 24.7 ou plus
python3 tests/publier_test.py
```

## Tout retirer

`docker compose down` dans ce dossier, puis supprimer le Proxy Host. Rien d'autre n'a été modifié.
