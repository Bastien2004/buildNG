import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { demarrer } from './aide.js';
import { ouvrirBase } from '../src/db.js';

const cli = (s, ...args) => spawnSync(process.execPath, ['src/cli.js', ...args], { encoding: 'utf8', env: { ...process.env, DOSSIER_DONNEES: path.join(s.racine, 'data') } });
const mdpDe = (r) => /Mot de passe : (\S+)/.exec(r.stdout)[1];

test('compte partagé : télécharge, sans pouvoir changer le mot de passe', async () => {
  const s = await demarrer();
  const r = cli(s, 'partager', 'buildmc');
  assert.equal(r.status, 0, r.stderr);
  const mdp = mdpDe(r);
  assert.match(mdp, /^([a-z2-9]{4}-){3}[a-z2-9]{4}$/);
  const a = s.client('203.0.113.1'), b = s.client('203.0.113.2');
  await a.connecter('buildmc', mdp);
  await b.connecter('buildmc', mdp);
  const page = await (await a.aller('/telechargement')).text();
  assert.doesNotMatch(page, /href="\/(compte|admin)"/);
  assert.equal((await a.aller('/compte')).status, 403);
  assert.equal((await a.aller('/admin')).status, 403);
  const csrf = /name="csrf" value="([^"]+)"/.exec(page)[1];
  assert.equal((await a.poster('/compte', { csrf, actuel: mdp, mdp: 'nouveau-mot-de-passe', confirmation: 'nouveau-mot-de-passe' })).status, 403);
  assert.deepEqual(Buffer.from(await (await a.aller('/telecharger/mcworld')).arrayBuffer()), s.contenu);
  assert.equal((await (await a.aller('/api/progression')).json()).fichier, 'valbuild.mcworld');
  assert.equal(await (await b.aller('/api/progression')).json(), null, 'chacun voit sa progression');

  assert.notEqual(mdpDe(cli(s, 'partager', 'buildmc')), mdp);
  assert.equal((await b.aller('/telechargement')).status, 303, 'nouveau mot de passe : sessions fermées');
  assert.equal(cli(s, 'partager', 'alice').status, 1, 'un compte personnel n’est jamais converti');
  await s.fermer();
});

test('compte partagé : limites par visiteur ; compte personnel : limites par compte', async () => {
  const s = await demarrer({ nouveauxTelechargementsParHeure: 1 });
  const mdp = await s.comptes.partager('buildmc');
  const statut = async (nom, m, ip) => {
    const c = s.client(ip);
    await c.connecter(nom, m);
    const r = await c.aller('/telecharger/mcworld');
    await r.arrayBuffer();
    return r.status;
  };
  assert.equal(await statut('buildmc', mdp, '203.0.113.1'), 200);
  assert.equal(await statut('buildmc', mdp, '203.0.113.1'), 429);
  assert.equal(await statut('buildmc', mdp, '203.0.113.2'), 200);
  assert.equal(await statut('alice', undefined, '203.0.113.1'), 200);
  assert.equal(await statut('alice', undefined, '203.0.113.2'), 429);
  await s.fermer();
});

test('une base d’avant les comptes partagés est mise à niveau sans perte', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'guideon-build-'));
  const v = new DatabaseSync(path.join(d, 'portail.sqlite'));
  v.exec(`CREATE TABLE utilisateurs (id INTEGER PRIMARY KEY AUTOINCREMENT, identifiant TEXT NOT NULL UNIQUE COLLATE NOCASE, hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'membre')), actif INTEGER NOT NULL DEFAULT 1, version_acces INTEGER NOT NULL DEFAULT 1, cree_le INTEGER NOT NULL);
    INSERT INTO utilisateurs (identifiant, hash, role, cree_le) VALUES ('bastien', 'h', 'admin', 1)`);
  v.close();
  for (let i = 0; i < 2; i++) {
    const db = ouvrirBase(d);
    const u = db.prepare('SELECT * FROM utilisateurs').get();
    assert.deepEqual([u.identifiant, u.role, u.partage], ['bastien', 'admin', 0]);
    db.close();
  }
  fs.rmSync(d, { recursive: true, force: true });
});
