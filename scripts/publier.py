#!/usr/bin/env python3
"""Publie une sauvegarde du monde sur le portail, sans l'arrêter.

    python3 scripts/publier.py /home/debian/valbuild-backup.zip

La source peut être un .zip, un .mcworld (c'est le même format), ou directement le
dossier du monde, serveur allumé :

    python3 scripts/publier.py /home/debian/bedrock-server/worlds/valbuild

La sauvegarde d'origine est seulement lue. Le script la contrôle, la copie dans
archive/<date>/, fabrique un .mcworld, puis bascule le portail d'un seul coup.
Il ne fait que lire : ni le serveur Minecraft, ni le dossier worlds ne sont modifiés.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import struct
import sys
import tempfile
import time
import zipfile
from datetime import datetime, timezone
from pathlib import Path

NOM_ZIP = "valbuild-backup.zip"
NOM_MCWORLD = "valbuild.mcworld"
VERSIONS_GARDEES = 2
ESSAIS = 10


def stop(message):
    sys.exit(f"ERREUR : {message}\nRien n'a changé sur le portail.")


def etat_du_monde(dossier):
    """{chemin relatif: (taille, date)} de tous les fichiers du monde."""
    etat = {}
    for racine, _, fichiers in os.walk(dossier):
        for nom in fichiers:
            c = Path(racine) / nom
            if c.is_symlink() or nom == "LOCK":
                continue
            s = c.stat()
            etat[c.relative_to(dossier).as_posix()] = (s.st_size, s.st_mtime_ns)
    return etat


def empreinte(etat):
    return hashlib.sha256(json.dumps(sorted(etat.items())).encode()).hexdigest()


def stable(avant, apres):
    """Vrai si rien n'a bougé pendant la copie, à part un journal db/*.log qui s'allonge.

    Les .ldb de LevelDB ne sont jamais modifiés après écriture et tout changement de leur
    liste passe par MANIFEST. Si MANIFEST n'a pas bougé, la copie équivaut à l'état du
    monde après une coupure de courant, que Minecraft sait rouvrir.
    """
    if avant.keys() != apres.keys():
        return False
    for nom, vu in avant.items():
        if nom.startswith("db/") and nom.endswith(".log"):
            if apres[nom][0] < vu[0]:
                return False
        elif apres[nom] != vu:
            return False
    return True


def nom_zip(nom):
    """Certains packs ont des noms de fichiers qui ne sont pas en UTF-8, refusés par zipfile.

    On les lit en CP437, comme le fait tout lecteur de ZIP avec une archive de la commande zip.
    """
    octets = nom.encode("utf8", "surrogateescape")
    try:
        return octets.decode("utf8")
    except UnicodeDecodeError:
        return octets.decode("cp437")


def copier_monde(dossier, cible, pause=3):
    """Photo du monde dans un ZIP, serveur allumé. Recommence si le serveur écrit au même moment."""
    for essai in range(ESSAIS):
        if essai:
            time.sleep(pause)
        try:
            avant = etat_du_monde(dossier)
            with zipfile.ZipFile(cible, "w", zipfile.ZIP_DEFLATED, compresslevel=1, strict_timestamps=False) as z:
                for nom, (taille, _) in sorted(avant.items()):
                    with open(dossier / nom, "rb") as f:
                        z.writestr(nom_zip(f"{dossier.name}/{nom}"), f.read(taille))
            if stable(avant, etat_du_monde(dossier)):
                return empreinte(avant)
        except FileNotFoundError:
            pass  # fichier remplacé par le serveur pendant la lecture
    stop("le serveur écrit sans arrêt dans la map, copie impossible pour le moment.")


def verrouiller(archive):
    """Une seule publication à la fois (tâche automatique et lancement à la main)."""
    try:
        import fcntl
    except ImportError:
        return None
    f = open(archive / ".verrou", "w")
    try:
        fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        stop("une publication est déjà en cours.")
    return f


def lire_nbt(donnees):
    """Valeurs du premier niveau de level.dat (NBT petit-boutiste, en-tête de 8 octets)."""
    pos = 8

    def prendre(fmt):
        nonlocal pos
        v = struct.unpack_from("<" + fmt, donnees, pos)[0]
        pos += struct.calcsize("<" + fmt)
        return v

    def texte():
        nonlocal pos
        n = prendre("H")
        v = donnees[pos:pos + n].decode("utf8", "replace")
        pos += n
        return v

    def valeur(t):
        nonlocal pos
        if t in (1, 2, 3, 4, 5, 6):
            return prendre({1: "b", 2: "h", 3: "i", 4: "q", 5: "f", 6: "d"}[t])
        if t in (7, 11, 12):
            n = prendre("i")
            pos += n * {7: 1, 11: 4, 12: 8}[t]
            return None
        if t == 8:
            return texte()
        if t == 9:
            sous, n = prendre("b"), prendre("i")
            return [valeur(sous) for _ in range(n)]
        if t == 10:
            d = {}
            while (st := prendre("b")) != 0:
                nom = texte()
                d[nom] = valeur(st)
            return d
        raise ValueError(f"type NBT inconnu : {t}")

    t = prendre("b")
    texte()
    return valeur(t)


def trouver_monde(z, demande):
    for i in z.infolist():
        if i.flag_bits & 1:
            stop("l'archive est protégée par un mot de passe ZIP.")
        if i.filename.startswith("/") or ".." in i.filename.split("/"):
            stop(f"chemin dangereux dans l'archive : {i.filename}")
    noms = set(z.namelist())
    mondes = sorted(n[: -len("level.dat")] for n in noms if n.split("/")[-1] == "level.dat")
    if demande is not None:
        prefixe = demande.strip("/") + "/" if demande.strip("/") else ""
        mondes = [m for m in mondes if m == prefixe]
    if not mondes:
        stop("aucun monde Bedrock (level.dat) trouvé dans l'archive.")
    if len(mondes) > 1:
        stop("plusieurs mondes dans l'archive, précise --monde parmi :\n  " + "\n  ".join(mondes))
    p = mondes[0]
    if f"{p}db/CURRENT" not in noms:
        stop("la base du monde (db/CURRENT) est absente : la sauvegarde est incomplète.")
    manifeste = z.read(f"{p}db/CURRENT").decode("ascii", "replace").strip()
    if f"{p}db/{manifeste}" not in noms:
        stop(f"db/{manifeste} est absent : la sauvegarde a sans doute été faite pendant une écriture. Refais-la.")
    return p


def appartient_au_monde(nom, prefixe):
    if not nom.startswith(prefixe):
        return prefixe.startswith(nom)  # dossier parent
    r = nom[len(prefixe):]
    return r == "" or r.startswith(("db/", "level.dat", "levelname.txt", "world_", "behavior_packs/", "resource_packs/"))


def extraire(z, prefixe, cible, garder_dossier):
    """Nouveau ZIP ne contenant que le monde."""
    with zipfile.ZipFile(cible, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as sortie:
        for i in z.infolist():
            if i.is_dir() or not appartient_au_monde(i.filename, prefixe):
                continue
            nom = i.filename if garder_dossier else i.filename[len(prefixe):]
            info = zipfile.ZipInfo(nom, i.date_time)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            info.file_size = i.file_size
            with z.open(i) as src, sortie.open(info, "w") as dst:
                shutil.copyfileobj(src, dst, 1 << 20)


def decrire(ident, chemin):
    h = hashlib.sha256()
    with open(chemin, "rb") as f:
        while bloc := f.read(1 << 20):
            h.update(bloc)
    chemin.chmod(0o640)
    return {"id": ident, "nom": chemin.name, "taille": chemin.stat().st_size, "sha256": h.hexdigest()}


def main():
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("source", type=Path)
    a.add_argument("--monde", help="dossier du monde dans le ZIP, s'il y en a plusieurs")
    a.add_argument("--archive", type=Path, default=Path(__file__).resolve().parent.parent / "archive")
    o = a.parse_args()

    if hasattr(os, "geteuid"):
        if os.geteuid() == 0:
            stop("lance ce script sans sudo, sinon le portail ne pourra pas lire les fichiers.")
        os.umask(0o027)
        os.nice(10)  # le serveur Minecraft reste prioritaire
    vivant = o.source.is_dir()
    if vivant and not (o.source / "level.dat").is_file():
        stop(f"{o.source} n'est pas le dossier d'un monde (level.dat absent).")
    if not vivant and not o.source.is_file():
        stop(f"fichier introuvable : {o.source}")
    o.archive.mkdir(exist_ok=True)
    verrou = verrouiller(o.archive)  # gardé ouvert jusqu'à la fin

    signature = None
    if vivant:
        o.source = o.source.resolve()
        etat = etat_du_monde(o.source)
        poids = sum(t for t, _ in etat.values())
        try:
            deja = json.loads((o.archive / "actuelle.json").read_text("utf8")).get("empreinte")
        except (FileNotFoundError, ValueError):
            deja = None
        if deja == empreinte(etat):
            print("La map n'a pas changé, rien à publier.")
            return
    else:
        avant = o.source.stat()
        poids = avant.st_size
    libre = shutil.disk_usage(o.archive).free
    if libre < poids * 2.5 + 1e9:
        stop(f"pas assez de place : {libre / 1e9:.1f} Go libres.")

    temporaire = Path(tempfile.mkdtemp(prefix=".publication-", dir=o.archive))
    try:
        copie = temporaire / "source.zip"
        if vivant:
            print("Copie de la map…")
            signature = copier_monde(o.source, copie)
            date = time.time()
        else:
            print("Copie de la sauvegarde…")
            shutil.copyfile(o.source, copie)
            apres = o.source.stat()
            if (avant.st_size, avant.st_mtime_ns) != (apres.st_size, apres.st_mtime_ns):
                stop("la sauvegarde a changé pendant la copie. Attends qu'elle soit terminée.")
            date = avant.st_mtime

        try:
            z = zipfile.ZipFile(copie)
        except zipfile.BadZipFile:
            stop("ce fichier n'est pas un ZIP valide, ou il est incomplet.")
        with z:
            prefixe = trouver_monde(z, o.monde)
            print("Contrôle de tous les fichiers du ZIP…")
            if abime := z.testzip():
                stop(f"fichier abîmé dans l'archive : {abime}")

            try:
                niveau = lire_nbt(z.read(prefixe + "level.dat"))
            except (struct.error, ValueError, IndexError) as e:
                stop(f"level.dat est illisible ({e}).")
            v = niveau.get("lastOpenedWithVersion") or []
            version = ".".join(str(n) for n in v[:4]) if v else None

            noms = set(z.namelist())
            for genre in ("behavior", "resource"):
                liste = f"{prefixe}world_{genre}_packs.json"
                if liste in noms and z.read(liste).strip() not in (b"", b"[]") \
                        and not any(n.startswith(f"{prefixe}{genre}_packs/") for n in noms):
                    print(f"ATTENTION : le monde utilise des packs ({genre}) absents de la sauvegarde.")

            etrangers = [n for n in noms if not appartient_au_monde(n, prefixe)]
            print("Préparation du .mcworld…")
            if prefixe or etrangers:
                extraire(z, prefixe, temporaire / NOM_MCWORLD, garder_dossier=False)
            else:
                shutil.copyfile(copie, temporaire / NOM_MCWORLD)
            if etrangers:
                print(f"ATTENTION : {len(etrangers)} fichier(s) hors du monde retirés du ZIP publié, par exemple {sorted(etrangers)[0]}")
                extraire(z, prefixe, temporaire / NOM_ZIP, garder_dossier=True)
        if etrangers:
            copie.unlink()
        else:
            copie.rename(temporaire / NOM_ZIP)

        # Le premier est le téléchargement principal du portail.
        fichiers = [decrire("mcworld", temporaire / NOM_MCWORLD), decrire("zip", temporaire / NOM_ZIP)]
        while (o.archive / (dossier := datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S"))).exists():
            time.sleep(0.2)
        temporaire.chmod(0o750)
        temporaire.rename(o.archive / dossier)
    finally:
        if temporaire.exists():
            shutil.rmtree(temporaire)

    infos = {
        "dossier": dossier,
        "sauvegardeLe": datetime.fromtimestamp(date, timezone.utc).isoformat(),
        "versionMinecraft": version,
        "empreinte": signature,
        "fichiers": fichiers,
    }
    nouveau = o.archive / "actuelle.json.tmp"
    nouveau.write_text(json.dumps(infos, indent=2), encoding="utf8")
    os.replace(nouveau, o.archive / "actuelle.json")

    # Un téléchargement en cours garde son fichier ouvert : retirer une vieille version ne le coupe pas.
    versions = sorted(d for d in o.archive.iterdir() if d.is_dir() and re.fullmatch(r"\d{8}-\d{6}", d.name))
    for vieille in versions[:-VERSIONS_GARDEES]:
        shutil.rmtree(vieille)

    print(f"\nPublié : {niveau.get('LevelName', 'monde')} (Bedrock {version or 'version inconnue'})")
    for f in fichiers:
        print(f"  {f['nom']}  {f['taille'] / 1e6:.1f} Mo")


if __name__ == "__main__":
    main()
