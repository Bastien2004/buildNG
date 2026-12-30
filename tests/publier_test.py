import json, struct, subprocess, sys, tempfile, unittest, zipfile
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "publier.py"


def nbt():
    t = lambda s: struct.pack("<H", len(s)) + s.encode()
    c = b"\x0a" + t("") + b"\x08" + t("LevelName") + t("valbuild") + b"\x04" + t("LastPlayed") + struct.pack("<q", 1)
    c += b"\x09" + t("lastOpenedWithVersion") + b"\x03" + struct.pack("<i5i", 5, 1, 21, 130, 3, 0) + b"\x00"
    return struct.pack("<ii", 10, len(c)) + c


def monde(p):
    return {p + "level.dat": nbt(), p + "levelname.txt": b"valbuild", p + "db/CURRENT": b"MANIFEST-000004\n",
            p + "db/MANIFEST-000004": b"m", p + "db/000005.ldb": bytes(range(256)) * 400}


class Publier(unittest.TestCase):
    def setUp(self):
        self.t = tempfile.TemporaryDirectory()
        self.d = Path(self.t.name)
        self.src = self.d / "valbuild-backup.zip"

    def tearDown(self):
        self.t.cleanup()

    def lancer(self, fichiers, *args):
        with zipfile.ZipFile(self.src, "w") as z:
            for n, c in fichiers.items():
                z.writestr(n, c)
        return self.executer(*args)

    def executer(self, *args):
        return subprocess.run([sys.executable, "-X", "utf8", str(SCRIPT), str(self.src), "--archive", str(self.d / "archive"), *args],
                              capture_output=True, text=True, encoding="utf8")

    def infos(self):
        i = json.loads((self.d / "archive/actuelle.json").read_text("utf8"))
        return i, self.d / "archive" / i["dossier"]

    def test_dossier_dans_le_zip(self):
        for p in ("valbuild/", "home/debian/bedrock-server/worlds/valbuild/"):
            r = self.lancer(monde(p))
            self.assertEqual(r.returncode, 0, r.stderr)
            i, d = self.infos()
            self.assertEqual(i["versionMinecraft"], "1.21.130.3")
            self.assertEqual((d / "valbuild-backup.zip").read_bytes(), self.src.read_bytes())
            with zipfile.ZipFile(d / "valbuild.mcworld") as z:
                self.assertEqual({n: z.read(n) for n in z.namelist()}, monde(""))

    def test_source_mcworld(self):
        self.src = self.d / "valbuild.mcworld"
        self.assertEqual(self.lancer(monde("")).returncode, 0)
        i, d = self.infos()
        self.assertEqual([f["id"] for f in i["fichiers"]], ["mcworld", "zip"])
        self.assertEqual((d / "valbuild.mcworld").read_bytes(), self.src.read_bytes())

    def test_monde_a_la_racine(self):
        self.assertEqual(self.lancer(monde("")).returncode, 0)
        _, d = self.infos()
        self.assertEqual((d / "valbuild.mcworld").read_bytes(), self.src.read_bytes())

    def test_fichiers_du_serveur_retires(self):
        r = self.lancer({**monde("bedrock-server/worlds/valbuild/"), "bedrock-server/server.properties": b"secret", "bedrock-server/": b""})
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("server.properties", r.stdout)
        with zipfile.ZipFile(self.infos()[1] / "valbuild-backup.zip") as z:
            self.assertEqual(set(z.namelist()), set(monde("bedrock-server/worlds/valbuild/")))

    def test_fichiers_en_trop_a_la_racine(self):
        r = self.lancer({**monde(""), "server.properties": b"secret", "world_icon.jpeg": b"i"})
        self.assertEqual(r.returncode, 0, r.stderr)
        for f in ("valbuild-backup.zip", "valbuild.mcworld"):
            with zipfile.ZipFile(self.infos()[1] / f) as z:
                self.assertEqual(set(z.namelist()), set(monde("")) | {"world_icon.jpeg"})

    def test_refus_sans_toucher_a_la_version_en_ligne(self):
        self.assertEqual(self.lancer(monde("valbuild/")).returncode, 0)
        avant = self.infos()[0]
        sans_db = {k: v for k, v in monde("v/").items() if "MANIFEST" not in k}
        cas = [{"x.txt": b"x"}, sans_db, {**monde("a/"), **monde("b/")}, {**monde("v/"), "../x": b"x"}, {**monde("v/"), "v/level.dat": b"\0" * 12}]
        for c in cas:
            r = self.lancer(c)
            self.assertNotEqual(r.returncode, 0)
            self.assertIn("ERREUR", r.stderr)
            self.assertNotIn("Traceback", r.stderr)
        self.src.write_bytes(self.src.read_bytes()[:-40])
        self.assertIn("ERREUR", self.executer().stderr)
        self.assertEqual(self.infos()[0], avant)
        self.assertEqual(len(list((self.d / "archive").glob(".publication-*"))), 0)
        self.assertEqual(self.lancer({**monde("a/"), **monde("b/")}, "--monde", "a").returncode, 0)

    def test_deux_versions_gardees(self):
        (self.d / "archive/20200101-000000").mkdir(parents=True)
        (self.d / "archive/20200102-000000").mkdir()
        (self.d / "archive/notes").mkdir()
        self.lancer(monde("v/"))
        self.assertEqual(sorted(x.name for x in (self.d / "archive").iterdir() if x.is_dir())[0], "20200102-000000")
        self.assertTrue((self.d / "archive/notes").exists())


    def creer_monde(self):
        self.src = self.d / "worlds" / "valbuild"
        for n, c in monde("").items():
            (self.src / n).parent.mkdir(parents=True, exist_ok=True)
            (self.src / n).write_bytes(c)
        (self.src / "db/LOCK").write_bytes(b"")
        (self.src / "db/000006.log").write_bytes(b"journal")

    def test_monde_vivant(self):
        self.creer_monde()
        r = self.executer()
        self.assertEqual(r.returncode, 0, r.stderr)
        i, d = self.infos()
        with zipfile.ZipFile(d / "valbuild.mcworld") as z:
            self.assertEqual({n: z.read(n) for n in z.namelist()}, {**monde(""), "db/000006.log": b"journal"})
        self.assertIn("pas changé", self.executer().stdout)
        self.assertEqual(self.infos()[0], i)
        (self.src / "db/000007.ldb").write_bytes(b"nouveau")
        self.assertEqual(self.executer().returncode, 0)
        self.assertNotEqual(self.infos()[0]["dossier"], i["dossier"])

    def test_nom_de_fichier_pas_en_utf8(self):
        self.creer_monde()
        d = self.src / "behavior_packs/OnePieceWG"
        d.mkdir(parents=True)
        (d / "Miss+\udcc1es.json").write_bytes(b"{}")  # octet C1 seul, comme sur le VPS
        (d / "Missões.json").write_bytes(b"[]")
        r = self.executer()
        self.assertEqual(r.returncode, 0, r.stderr)
        for f, p in (("valbuild.mcworld", ""), ("valbuild-backup.zip", "valbuild/")):
            with zipfile.ZipFile(self.infos()[1] / f) as z:
                self.assertEqual(z.read(p + "behavior_packs/OnePieceWG/Miss+┴es.json"), b"{}")
                self.assertEqual(z.read(p + "behavior_packs/OnePieceWG/Missões.json"), b"[]")
        self.assertIn("pas changé", self.executer().stdout)

    def test_ecritures_pendant_la_copie(self):
        sys.path.insert(0, str(SCRIPT.parent))
        import publier
        self.creer_monde()
        vrai, appels = publier.etat_du_monde, []

        def espion(dossier):
            etat = vrai(dossier)
            appels.append(1)
            if len(appels) == 1:  # compactage juste après le premier relevé
                (dossier / "db/000005.ldb").unlink()
                (dossier / "db/000008.ldb").write_bytes(b"fusion")
                (dossier / "db/MANIFEST-000004").write_bytes(b"mm")
            if len(appels) == 2:  # simple ajout au journal
                with open(dossier / "db/000006.log", "ab") as f:
                    f.write(b" suite")
            return etat

        publier.etat_du_monde = espion
        try:
            publier.copier_monde(self.src, self.d / "c.zip", pause=0)
        finally:
            publier.etat_du_monde = vrai
        with zipfile.ZipFile(self.d / "c.zip") as z:
            self.assertEqual(z.read("valbuild/db/MANIFEST-000004"), b"mm")
            self.assertIn("valbuild/db/000008.ldb", z.namelist())
            self.assertNotIn("valbuild/db/000005.ldb", z.namelist())
            self.assertEqual(z.read("valbuild/db/000006.log"), b"journal")


if __name__ == "__main__":
    unittest.main()
