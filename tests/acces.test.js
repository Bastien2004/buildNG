import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { demarrer, MDP, ORIGINE } from './aide.js';
import { cleIp } from '../src/comptes.js';

test('visiteur : accueil public, tout le reste protégé', async () => {
  const s = await demarrer();
  const c = s.client();
  const accueil = await c.aller('/');
  const html = await accueil.text();
  assert.equal(accueil.status, 200);
  assert.match(html, /GuideON Build – Téléchargement de la map/);
  assert.match(html, /1\.21\.130\.3/);
  assert.match(accueil.headers.get('content-security-policy'), /default-src 'none'/);
  for (const u of ['/telechargement', '/telecharger/zip', '/telecharger/mcworld', '/admin', '/compte']) {
    const r = await c.aller(u);
    assert.equal(r.status, 303, u);
    assert.equal(r.headers.get('location'), '/connexion');
  }
  assert.equal((await c.aller('/api/progression')).status, 401);
  for (const u of ['/valbuild-backup.zip', '/archive/valbuild-backup.zip', '/archive/20261229-120000/valbuild-backup.zip', '/public/../package.json',
    '/public/%2e%2e/src/serveur.js', '/public/..%2f..%2fdata/portail.sqlite', '/data/portail.sqlite', '/.env', '//etc/passwd', '/telecharger/..%2factuelle.json']) {
    assert.equal((await c.aller(u)).status, 404, u);
  }
  assert.equal((await c.aller('/public/style.css')).status, 200);
  await s.fermer();
});

test('connexion, cookie, déconnexion', async () => {
  const s = await demarrer();
  const c = s.client();
  assert.equal((await c.connecter('alice', 'mauvais-mot-de-passe')).status, 401);
  assert.equal((await c.connecter('inconnu')).status, 401);
  const r = await c.connecter('ALICE');
  assert.equal(r.status, 303);
  assert.match(r.headers.get('set-cookie'), /^__Host-.*Secure; HttpOnly; SameSite=Lax/);
  assert.equal((await c.aller('/telechargement')).status, 200);
  assert.equal((await c.aller('/admin')).status, 403);
  const ancien = c.cookie;
  assert.ok(!fs.readFileSync(path.join(s.racine, 'data', 'portail.sqlite-wal')).includes(ancien.split('=')[1]), 'jeton en clair dans la base');
  assert.equal((await c.poster('/deconnexion', { csrf: await c.csrf() })).status, 303);
  c.cookie = ancien;
  assert.equal((await c.aller('/telechargement')).status, 303, 'l’ancien cookie ne marche plus');
  await s.fermer();
});

test('mots de passe : Argon2id, sels différents', async () => {
  const s = await demarrer();
  const [a, b] = s.db.prepare('SELECT hash FROM utilisateurs').all();
  assert.match(a.hash, /^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
  assert.notEqual(a.hash, b.hash);
  await s.fermer();
});

test('essais répétés : blocage, même en parallèle, sans bloquer les autres', async () => {
  const s = await demarrer();
  const pirate = s.client('198.51.100.7');
  const statuts = await Promise.all(Array.from({ length: 12 }, () => pirate.connecter('alice', 'x'.repeat(12)).then((r) => r.status)));
  assert.equal(statuts.filter((x) => x === 401).length, 5);
  assert.equal(statuts.filter((x) => x === 429).length, 7);
  assert.equal((await pirate.connecter('alice')).status, 429, 'même le bon mot de passe est bloqué');
  assert.equal((await s.client('203.0.113.9').connecter('alice')).status, 303, 'autre adresse non bloquée');
  s.comptes.debloquer();
  assert.equal((await pirate.connecter('alice')).status, 303);
  await s.fermer();
});

test('blocage par adresse sur des identifiants variés, et expiration', async () => {
  const s = await demarrer({ echecsParIp: 3 });
  const p = s.client('198.51.100.8');
  for (let i = 0; i < 3; i++) assert.equal((await p.connecter(`nom${i}`)).status, 401);
  assert.equal((await p.connecter('alice')).status, 429);
  s.db.prepare('UPDATE connexions SET le = le - 16 * 60000').run();
  assert.equal((await p.connecter('alice')).status, 303);
  await s.fermer();
});

test('requêtes venues d’ailleurs refusées (CSRF)', async () => {
  const s = await demarrer();
  const c = s.client();
  assert.equal((await c.poster('/connexion', { identifiant: 'chef', mdp: MDP }, { origin: 'https://pirate.example' })).status, 403);
  assert.equal((await c.poster('/connexion', { identifiant: 'chef', mdp: MDP }, { origin: 'null' })).status, 403);
  await c.connecter('chef');
  assert.equal((await c.poster('/admin/ajouter', { identifiant: 'bob', mdp: MDP, role: 'admin' })).status, 403);
  assert.equal((await c.poster('/admin/ajouter', { identifiant: 'bob', mdp: MDP, role: 'admin', csrf: 'faux' })).status, 403);
  assert.equal(s.comptes.parIdentifiant('bob'), undefined);
  assert.equal((await c.aller('/connexion', { method: 'POST', headers: { origin: ORIGINE, 'content-type': 'application/x-www-form-urlencoded' }, body: 'a'.repeat(9000) })).status, 413);
  await s.fermer();
});

test('sessions : durée d’inactivité et durée maximale', async () => {
  const s = await demarrer();
  const c = s.client();
  await c.connecter('alice');
  s.db.prepare('UPDATE sessions SET vue_le = vue_le - 3 * 3600000').run();
  assert.equal((await c.aller('/telechargement')).status, 303);
  await c.connecter('alice');
  s.db.prepare('UPDATE sessions SET cree_le = cree_le - 13 * 3600000').run();
  assert.equal((await c.aller('/telechargement')).status, 303);
  await s.fermer();
});

test('changer son mot de passe ferme toutes ses sessions', async () => {
  const s = await demarrer();
  const [a, b] = [s.client(), s.client()];
  await a.connecter('alice'); await b.connecter('alice');
  const csrf = await a.csrf();
  const nouveau = 'un-tout-nouveau-secret';
  assert.equal((await a.poster('/compte', { csrf, actuel: 'faux-faux-faux', mdp: nouveau, confirmation: nouveau })).status, 422);
  assert.equal((await a.poster('/compte', { csrf, actuel: MDP, mdp: nouveau, confirmation: 'autre' })).status, 422);
  assert.equal((await a.poster('/compte', { csrf, actuel: MDP, mdp: 'court', confirmation: 'court' })).status, 422);
  assert.equal((await a.poster('/compte', { csrf, actuel: MDP, mdp: nouveau, confirmation: nouveau })).status, 303);
  assert.equal((await b.aller('/telechargement')).status, 303);
  assert.equal((await a.connecter('alice')).status, 401);
  assert.equal((await a.connecter('alice', nouveau)).status, 303);
  await s.fermer();
});

test('administration complète', async () => {
  const s = await demarrer();
  const chef = s.client(), bob = s.client('203.0.113.77'), alice = s.client('203.0.113.78');
  await chef.connecter('chef'); await alice.connecter('alice');
  const csrf = await chef.csrf();
  const agir = (action, champs) => chef.poster(`/admin/${action}`, { csrf, ...champs });

  assert.equal((await agir('ajouter', { identifiant: 'bob', mdp: MDP, role: 'membre' })).headers.get('location'), '/admin?ok=ajoute');
  assert.equal((await agir('ajouter', { identifiant: 'BOB', mdp: MDP, role: 'membre' })).status, 422);
  assert.equal((await agir('ajouter', { identifiant: '<script>', mdp: MDP, role: 'membre' })).status, 422);
  assert.equal((await agir('ajouter', { identifiant: 'eve', mdp: 'court', role: 'membre' })).status, 422);
  assert.equal((await agir('ajouter', { identifiant: 'eve', mdp: MDP, role: 'dieu' })).status, 422);
  const id = s.comptes.parIdentifiant('bob').id;

  await bob.connecter('bob');
  assert.equal((await bob.aller('/telechargement')).status, 200);
  await agir('revoquer', { id });
  assert.equal((await bob.aller('/telecharger/zip')).status, 303, 'session coupée tout de suite');
  assert.equal((await bob.connecter('bob')).status, 401);
  await agir('reactiver', { id });
  assert.equal((await bob.connecter('bob')).status, 303);
  await agir('mot-de-passe', { id, mdp: 'encore-un-autre-secret' });
  assert.equal((await bob.aller('/telechargement')).status, 303);
  assert.equal((await bob.connecter('bob', 'encore-un-autre-secret')).status, 303);
  assert.equal((await agir('supprimer', { id })).status, 422, 'confirmation exigée');
  await agir('supprimer', { id, confirme: 'oui' });
  assert.equal((await bob.aller('/telechargement')).status, 303);
  assert.equal((await bob.connecter('bob', 'encore-un-autre-secret')).status, 401);

  const moi = s.comptes.parIdentifiant('chef').id;
  assert.equal((await agir('revoquer', { id: moi })).status, 422);
  assert.equal((await agir('supprimer', { id: moi, confirme: 'oui' })).status, 422);

  const csrfAlice = await alice.csrf();
  assert.equal((await alice.poster('/admin/revoquer', { csrf: csrfAlice, id: moi })).status, 403, 'un membre n’administre pas');

  await alice.aller('/telecharger/zip').then((r) => r.arrayBuffer());
  const html = await (await chef.aller('/admin')).text();
  assert.match(html, /<td>alice<\/td><td>valbuild-backup\.zip<\/td>.*?Terminé.*?203\.0\.113\.78/s);
  assert.match(html, /Refusée/);
  await s.fermer();
});

test('texte malveillant échappé', async () => {
  const s = await demarrer();
  const html = await (await s.client().connecter('"><script>alert(1)</script>')).text();
  assert.ok(!html.includes('<script>alert'));
  await s.fermer();
});

test('ligne de commande : créer, révoquer, refuser', async () => {
  const s = await demarrer();
  const cli = (args, input) => spawnSync(process.execPath, ['src/cli.js', ...args], { input, encoding: 'utf8', env: { ...process.env, DOSSIER_DONNEES: path.join(s.racine, 'data') } });
  assert.equal(cli(['ajouter', 'zoe', 'admin'], `${MDP}\n`).status, 0);
  const z = s.client();
  await z.connecter('zoe');
  assert.equal((await z.aller('/admin')).status, 200);
  assert.equal(cli(['revoquer', 'zoe']).status, 0);
  assert.equal((await z.aller('/admin')).status, 303, 'effet immédiat sur le serveur en marche');
  assert.equal(cli(['revoquer', 'personne']).status, 1);
  assert.match(cli(['lister']).stdout, /zoe\s+admin\s+révoqué/);
  await s.fermer();
});

test('clé d’adresse IPv6 par /64', () => {
  assert.equal(cleIp('2001:db8:0:1::5'), cleIp('2001:0db8::1:aaaa:bbbb:cccc:dddd'));
  assert.notEqual(cleIp('2001:db8:0:1::5'), cleIp('2001:db8:0:2::5'));
  assert.equal(cleIp('192.0.2.1'), '192.0.2.1');
});
