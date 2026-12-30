#!/usr/bin/env python3
"""Publie une sauvegarde du monde sur le portail, sans l'arrêter.

    python3 scripts/publier.py /home/debian/valbuild-backup.zip

La source peut être un .zip ou un .mcworld (c'est le même format).

La sauvegarde d'origine est seulement lue. Le script la contrôle, la copie dans
archive/<date>/, fabrique un .mcworld, puis bascule le portail d'un seul coup.
Il ne touche ni au serveur Minecraft, ni au dossier worlds.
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


def stop(message):
    sys.exit(f"ERREUR : {message}\nRien n'a changé sur le portail.")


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
    if not o.source.is_file():
        stop(f"fichier introuvable : {o.source}")
    o.archive.mkdir(exist_ok=True)

    avant = o.source.stat()
    libre = shutil.disk_usage(o.archive).free
    if libre < avant.st_size * 2.5 + 1e9:
        stop(f"pas assez de place : {libre / 1e9:.1f} Go libres.")

    temporaire = Path(tempfile.mkdtemp(prefix=".publication-", dir=o.archive))
    try:
        print("Copie de la sauvegarde…")
        copie = temporaire / "source.zip"
        shutil.copyfile(o.source, copie)
        apres = o.source.stat()
        if (avant.st_size, avant.st_mtime_ns) != (apres.st_size, apres.st_mtime_ns):
            stop("la sauvegarde a changé pendant la copie. Attends qu'elle soit terminée.")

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
        "sauvegardeLe": datetime.fromtimestamp(avant.st_mtime, timezone.utc).isoformat(),
        "versionMinecraft": version,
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
