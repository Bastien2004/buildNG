import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function ouvrirBase(dossier) {
  fs.mkdirSync(dossier, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(dossier, 'portail.sqlite'));
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS utilisateurs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      identifiant TEXT NOT NULL UNIQUE COLLATE NOCASE,
      hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'membre')),
      actif INTEGER NOT NULL DEFAULT 1,
      version_acces INTEGER NOT NULL DEFAULT 1,
      cree_le INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      jeton_hash TEXT PRIMARY KEY,
      utilisateur_id INTEGER NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
      csrf TEXT NOT NULL,
      version_acces INTEGER NOT NULL,
      cree_le INTEGER NOT NULL,
      vue_le INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS connexions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      utilisateur_id INTEGER,
      identifiant TEXT NOT NULL,
      ip TEXT NOT NULL,
      cle_ip TEXT NOT NULL,
      cle_plage TEXT NOT NULL,
      cle_compte TEXT NOT NULL,
      reussie INTEGER NOT NULL DEFAULT 0,
      compte INTEGER NOT NULL DEFAULT 1,
      le INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS connexions_ip ON connexions (cle_ip, le);
    CREATE INDEX IF NOT EXISTS connexions_compte ON connexions (cle_compte, le);
    CREATE INDEX IF NOT EXISTS connexions_plage ON connexions (cle_plage, le);
    CREATE TABLE IF NOT EXISTS reglages (nom TEXT PRIMARY KEY, valeur TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS telechargements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      utilisateur_id INTEGER NOT NULL,
      identifiant TEXT NOT NULL,
      fichier TEXT NOT NULL,
      ip TEXT NOT NULL,
      version TEXT NOT NULL,
      envoyes INTEGER NOT NULL DEFAULT 0,
      total INTEGER NOT NULL,
      statut TEXT NOT NULL DEFAULT 'en_cours',
      le INTEGER NOT NULL
    );
  `);
  // Colonne ajoutée après la première mise en ligne : les bases existantes la reçoivent ici.
  if (!db.prepare('PRAGMA table_info(utilisateurs)').all().some((c) => c.name === 'partage')) {
    db.exec('ALTER TABLE utilisateurs ADD COLUMN partage INTEGER NOT NULL DEFAULT 0');
  }
  db.prepare("INSERT OR IGNORE INTO reglages VALUES ('cle_journal', ?)").run(crypto.randomBytes(32).toString('hex'));
  return db;
}
