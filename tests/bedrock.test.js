import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { demarrer } from './aide.js';

const secondes = () => Math.floor(Date.now() / 1000);

test('bouton : réservé à l’administrateur, confirmé, une seule demande', async () => {
  const s = await demarrer();
  const etat = (e) => fs.writeFileSync(path.join(s.dossierArchive, 'serveur-build.json'), JSON.stringify(e));
  const demande = path.join(s.racine, 'data/maj-serveur.demande');
  const chef = s.client(), alice = s.client('203.0.113.9');
  await chef.connecter('chef');
  await alice.connecter('alice');
  const lire = async () => (await chef.aller('/api/serveur')).json();
  const csrf = await chef.csrf();
  const cliquer = (champs = { confirme: 'oui' }) => chef.poster('/maj-serveur', { csrf, ...champs });

  assert.equal((await lire()).statut, 'inactif');
  assert.equal((await cliquer()).status, 422, 'refusé tant que le VPS n’est pas prêt');
  etat({ statut: 'pret', debut: 0, fin: null });
  assert.equal((await alice.poster('/maj-serveur', { csrf: await alice.csrf(), confirme: 'oui' })).status, 403);
  assert.equal((await alice.aller('/api/serveur')).status, 403);
  assert.doesNotMatch(await (await alice.aller('/telechargement')).text(), /maj-serveur/, 'le bouton ne se montre qu’à l’administrateur');
  for (const u of ['/', '/telechargement']) assert.match(await (await chef.aller(u)).text(), /action="\/maj-serveur"/);
  assert.equal((await s.client().poster('/maj-serveur', { confirme: 'oui' })).status, 303);
  assert.equal((await chef.poster('/maj-serveur', { confirme: 'oui' })).status, 403, 'sans jeton CSRF');
  assert.equal((await cliquer({})).status, 422, 'sans confirmation');
  assert.ok(!fs.existsSync(demande));
  assert.equal((await cliquer()).status, 303);
  assert.equal(fs.readFileSync(demande, 'utf8'), '');
  assert.equal((await cliquer()).status, 422);
  assert.equal((await lire()).statut, 'attente');
  fs.utimesSync(demande, secondes() - 200, secondes() - 200);
  assert.match((await lire()).texte, /ne tourne pas/);

  fs.rmSync(demande);
  etat({ statut: 'en_cours', debut: secondes(), fin: null });
  assert.equal((await cliquer()).status, 422);
  etat({ statut: 'termine', debut: secondes(), fin: secondes() });
  assert.equal((await lire()).libre, false, 'pause de 5 minutes');
  etat({ statut: 'termine', debut: 1, fin: secondes() - 301 });
  assert.equal((await lire()).libre, true);
  assert.match(await (await chef.aller('/telechargement')).text(), /Le serveur Build répond/);
  await s.fermer();
});

// La tâche du VPS, jouée avec un faux script de mise à jour et un faux serveur.
test('tâche du VPS : lance le script une fois, et rend compte', { timeout: 60_000 }, async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'guideon-build-'));
  const u = (p) => p.replaceAll('\\', '/');
  for (const n of ['scripts', 'data', 'archive', 'bin', 'serveur']) fs.mkdirSync(path.join(d, n));
  fs.copyFileSync('scripts/maj-serveur.sh', path.join(d, 'scripts/maj-serveur.sh'));
  if (process.platform === 'win32') fs.writeFileSync(path.join(d, 'bin/flock'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  // Faux systemctl et sudo : « relances » note chaque redémarrage demandé.
  let service = u(path.join(d, 'serveur/bedrock_server'));
  const relances = path.join(d, 'relances');
  const nbRelances = () => (fs.existsSync(relances) ? fs.readFileSync(relances, 'utf8').trim().split('\n') : []);
  fs.writeFileSync(path.join(d, 'bin/systemctl'), '#!/bin/sh\necho "ExecStart={ path=$FAUX_SERVICE ; }"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(d, 'bin/sudo'), `#!/bin/sh\necho "$*" >> "${u(relances)}"\n`, { mode: 0o755 });
  let reponse = '{"levelName":"valbuild"}';
  const faux = http.createServer((q, r) => r.end(typeof reponse === 'function' ? reponse() : reponse));
  await new Promise((r) => faux.listen(0, '127.0.0.1', r));
  fs.writeFileSync(path.join(d, 'serveur/server.properties'), `server-name=x\r\nserver-port=${faux.address().port}\r\nserver-portv6=1\r\n`);
  const script = path.join(d, 'maj.sh'), etat = path.join(d, 'archive/serveur-build.json'), demande = path.join(d, 'data/maj-serveur.demande');
  const poser = (e) => fs.writeFileSync(etat, JSON.stringify(e));
  const passages = () => (fs.existsSync(path.join(d, 'passages')) ? fs.readFileSync(path.join(d, 'passages'), 'utf8').trim().split('\n').length : 0);
  const tache = (env = {}) => new Promise((ok) => {
    const p = spawn('bash', [u(path.join(d, 'scripts/maj-serveur.sh'))], { env: { ...process.env, PATH: `${path.join(d, 'bin')}${path.delimiter}${process.env.PATH}`, SCRIPT_BEDROCK: u(script), SERVEUR_BEDROCK: u(path.join(d, 'serveur')), ATTENTE_REPONSE: '1', PLACE_MIN_KO: '1', FAUX_SERVICE: service, ...env } });
    let err = '';
    p.stderr.on('data', (x) => { err += x; });
    p.on('close', (code) => { assert.equal(code, 0, err); ok(fs.existsSync(etat) ? JSON.parse(fs.readFileSync(etat, 'utf8')).statut : null); });
  });
  const cliquer = () => { poser({ statut: 'pret', debut: 0, fin: null }); fs.writeFileSync(demande, 'touch pirate; $(touch pirate)'); };
  fs.writeFileSync(script, 'echo x >> passages; echo bonjour; grep -q en_cours archive/serveur-build.json\n');

  fs.writeFileSync(demande, '');
  assert.equal(await tache(), null, 'bouton non activé : rien');
  fs.rmSync(demande);
  poser({ statut: 'pret', debut: 0, fin: null });
  assert.equal(await tache(), 'pret');
  assert.equal(passages(), 0, 'sans demande : rien');

  cliquer();
  assert.equal(await tache(), 'termine');
  assert.equal(passages(), 1);
  assert.ok(!fs.existsSync(demande) && !fs.existsSync(path.join(d, 'pirate')));
  assert.match(fs.readFileSync(path.join(d, 'archive/maj-serveur.log'), 'utf8'), /bonjour/);
  fs.writeFileSync(demande, '');
  await tache();
  assert.equal(passages(), 1, 'pas deux fois en 5 minutes');

  cliquer();
  fs.utimesSync(demande, secondes() - 700, secondes() - 700);
  await tache();
  assert.equal(passages(), 1, 'vieille demande oubliée');
  cliquer();
  assert.equal(await tache({ PLACE_MIN_KO: '999999999999' }), 'place');
  assert.equal(passages(), 1);

  assert.deepEqual(nbRelances(), [], 'aucun redémarrage si le serveur répond');

  reponse = () => (nbRelances().length ? '{}' : '');
  cliquer();
  assert.equal(await tache(), 'termine', 'port fermé : réparé par un redémarrage');
  assert.deepEqual(nbRelances(), ['-n systemctl restart bedrock']);
  fs.rmSync(relances);
  reponse = '';
  cliquer();
  assert.equal(await tache(), 'a_verifier');
  assert.equal(nbRelances().length, 2, 'deux redémarrages au plus');
  fs.rmSync(relances);
  service = '/home/debian/bedrock-survie/bedrock_server';
  cliquer();
  assert.equal(await tache(), 'a_verifier');
  assert.deepEqual(nbRelances(), [], 'jamais un autre serveur que Build');
  fs.writeFileSync(script, 'exit 3\n');
  cliquer();
  assert.equal(await tache(), 'erreur');
  poser({ statut: 'en_cours', debut: 1, fin: null });
  assert.equal(await tache(), 'erreur', 'interrompue par un redémarrage du VPS');
  faux.close();
  fs.rmSync(d, { recursive: true, force: true });
});
