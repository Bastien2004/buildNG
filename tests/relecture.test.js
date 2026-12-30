// Cas trouvés pendant la relecture de sécurité.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { demarrer, attendre, MDP, ORIGINE } from './aide.js';

test('un administrateur révoqué ne termine pas ses actions en cours', async () => {
  const s = await demarrer();
  await s.comptes.creer('pirate', MDP, 'admin');
  const c = s.client();
  await c.connecter('pirate');
  const csrf = await c.csrf();
  const envois = Array.from({ length: 6 }, (_, i) => c.poster('/admin/ajouter', { csrf, identifiant: `cheval${i}`, mdp: MDP, role: 'admin' }));
  // Et un envoi dont le corps n'arrive qu'après la révocation.
  const corps = new URLSearchParams({ csrf, identifiant: 'lent', mdp: MDP, role: 'admin' }).toString();
  const lent = new Promise((ok) => {
    const req = http.request(`${s.base}/admin/ajouter`, { method: 'POST', headers: { cookie: c.cookie, origin: ORIGINE, 'content-type': 'application/x-www-form-urlencoded', 'content-length': corps.length } }, (r) => { r.resume(); ok(r.statusCode); });
    req.write(corps.slice(0, 10));
    setTimeout(() => req.end(corps.slice(10)), 400);
  });
  await attendre(60);
  const avant = s.comptes.lister().length;
  s.comptes.revoquer(s.comptes.parIdentifiant('pirate').id);
  await Promise.all([...envois, lent]);
  assert.equal(s.comptes.lister().length, avant);
  assert.equal(s.comptes.parIdentifiant('lent'), undefined);
  await s.fermer();
});

test('personne ne peut enfermer un compte dehors depuis d’autres adresses', async () => {
  const s = await demarrer({ echecsParCompte: 6 });
  const habituel = s.client('203.0.113.1');
  assert.equal((await habituel.connecter('chef')).status, 303);
  for (let i = 0; i < 6; i++) await s.client(`198.51.100.${i}`).connecter('chef', 'mauvais-mot-de-passe');
  assert.equal((await s.client('198.51.100.99').connecter('chef')).status, 429);
  assert.equal((await habituel.connecter('chef')).status, 303);
  await s.fermer();
});

test('compte connu et inconnu : mêmes réponses', async () => {
  const s = await demarrer();
  const suite = async (nom, ip) => { const r = []; for (let i = 0; i < 6; i++) r.push((await s.client(ip).connecter(nom, 'mauvais-mot-de-passe')).status); return r; };
  assert.deepEqual(await suite('alice', '198.51.100.1'), await suite('fantome', '198.51.100.2'));
  await s.fermer();
});

test('saturation : pas compté comme échec ; plage IPv6 /48 limitée', async () => {
  const s = await demarrer({ echecsParPlage: 500 });
  const r = await Promise.all(Array.from({ length: 40 }, (_, i) => s.client(`2001:db8:1:${i}::1`).connecter('alice', 'mauvais-mot-de-passe').then((x) => x.status)));
  assert.ok(r.includes(503));
  assert.equal(s.comptes.dernieresConnexions().length, r.filter((x) => x === 401).length);
  await s.fermer();
  const p = await demarrer({ echecsParPlage: 4 });
  for (let i = 0; i < 4; i++) await p.client(`2001:db8:1:${i}::1`).connecter(`nom${i}`);
  assert.equal((await p.client('2001:db8:1:99::1').connecter('alice')).status, 429);
  assert.equal((await p.client('2001:db8:2::1').connecter('alice')).status, 303);
  await p.fermer();
});

test('les reprises restent sur une ligne, « Terminé » exige tout le fichier, nouveaux téléchargements limités', async () => {
  const s = await demarrer({ nouveauxTelechargementsParHeure: 3 });
  const c = s.client();
  await c.connecter('alice');
  const plage = async (range) => { const r = await c.aller('/telecharger/zip', { headers: { range } }); await r.arrayBuffer(); return r.status; };
  await plage('bytes=0-299999');
  await attendre(50);
  assert.equal(s.comptes.derniersTelechargements()[0].statut, 'interrompu');
  await plage('bytes=699999-');
  await attendre(50);
  assert.equal(s.comptes.derniersTelechargements()[0].statut, 'interrompu', 'le dernier octet ne suffit pas');
  await plage('bytes=300000-');
  for (let i = 0; i < 20; i++) await plage('bytes=1-1');
  await attendre(50);
  const l = s.comptes.derniersTelechargements();
  assert.equal(l.length, 1);
  assert.equal(l[0].statut, 'termine');
  assert.equal(await plage('bytes=0-1'), 206);
  assert.equal(await plage('bytes=0-1'), 206);
  assert.equal(await plage('bytes=0-1'), 429);
  await s.fermer();
});

test('seul le proxy est écouté', async () => {
  // Le test se connecte par l'adresse réseau de la machine, donc hors boucle locale.
  const { networkInterfaces } = await import('node:os');
  const ip = Object.values(networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal)?.address;
  if (!ip) return;
  for (const [proxyHote, attendu] of [['192.0.2.1', 403], [ip, 200]]) {
    const s = await demarrer({ proxyHote });
    await new Promise((r) => s.serveur.close(r) && s.serveur.closeAllConnections());
    await new Promise((r) => s.serveur.listen(0, ip, r));
    const r = await fetch(`http://${ip}:${s.serveur.address().port}/`, { headers: { connection: 'close' } });
    assert.equal(r.status, attendu, proxyHote);
    await r.arrayBuffer();
    await s.fermer();
  }
});
