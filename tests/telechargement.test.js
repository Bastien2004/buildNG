import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { demarrer, publier, attendre } from './aide.js';

const connecte = async (s, nom = 'alice') => { const c = s.client(); await c.connecter(nom); return c; };
const octets = async (r) => Buffer.from(await r.arrayBuffer());

test('fichier complet, identique, avec taille et nom', async () => {
  const s = await demarrer();
  const c = await connecte(s);
  const r = await c.aller('/telecharger/zip');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-length'), '700000');
  assert.match(r.headers.get('content-disposition'), /filename="valbuild-backup\.zip"/);
  assert.equal(r.headers.get('x-accel-buffering'), 'no');
  assert.ok((await octets(r)).equals(s.contenu));
  assert.match((await c.aller('/telecharger/mcworld')).headers.get('content-disposition'), /valbuild\.mcworld/);
  const tete = await c.aller('/telecharger/zip', { method: 'HEAD' });
  assert.equal(tete.headers.get('content-length'), '700000');
  await s.fermer();
});

test('le .mcworld est le téléchargement principal', async () => {
  const s = await demarrer();
  const html = await (await (await connecte(s)).aller('/telechargement')).text();
  assert.match(html, /class="bouton" href="\/telecharger\/mcworld"[^>]*>Télécharger la map</);
  assert.match(html, /href="\/telecharger\/zip"[^>]*>Télécharger en ZIP</);
  await s.fermer();
});

test('reprise d’un téléchargement (Range)', async () => {
  const s = await demarrer();
  const c = await connecte(s);
  const plage = (range, h = {}) => c.aller('/telecharger/zip', { headers: { range, ...h } });
  let r = await plage('bytes=500000-');
  assert.equal(r.status, 206);
  assert.equal(r.headers.get('content-range'), 'bytes 500000-699999/700000');
  assert.ok((await octets(r)).equals(s.contenu.subarray(500000)));
  assert.ok((await octets(await plage('bytes=0-9'))).equals(s.contenu.subarray(0, 10)));
  assert.ok((await octets(await plage('bytes=-5'))).equals(s.contenu.subarray(-5)));
  assert.equal((await plage('bytes=700000-')).status, 416);
  r = await plage('bytes=10-', { 'if-range': '"ancienne-version"' });
  assert.equal(r.status, 200, 'archive changée : on repart de zéro');
  await octets(r);
  await s.fermer();
});

test('progression, limite par compte, puis coupure à la révocation', async () => {
  const s = await demarrer({ debitMaxMo: 1 }, { taille: 8_000_000 });
  const c = await connecte(s);
  const ouvrir = () => new Promise((ok) => {
    const etat = { recu: 0 };
    const req = http.get(`${s.base}/telecharger/zip`, { headers: { cookie: c.cookie } }, (res) => {
      etat.statut = res.statusCode;
      res.on('data', (d) => { etat.recu += d.length; });
      res.on('error', () => {});
      etat.fin = new Promise((r) => res.on('close', () => { etat.complet = res.complete; r(); }));
      ok(etat);
    });
    req.on('error', () => {});
  });
  const [a, b, trop] = await Promise.all([ouvrir(), ouvrir(), ouvrir()]);
  assert.deepEqual([a, b, trop].map((x) => x.statut).sort(), [200, 200, 429]);
  await attendre(1200);
  const p = await (await c.aller('/api/progression')).json();
  assert.equal(p.statut, 'en_cours');
  assert.ok(p.envoyes > 0 && p.envoyes < p.total);
  s.comptes.revoquer(s.comptes.parIdentifiant('alice').id);
  const t = Date.now();
  await Promise.all([a, b].filter((x) => x.statut === 200).map((x) => x.fin));
  assert.ok(Date.now() - t < 2500, 'coupé rapidement');
  // Le serveur écrit la ligne après sa pause de débit limité, un peu après la coupure.
  const coupe = () => s.comptes.derniersTelechargements().some((l) => l.statut === 'revoque' && l.envoyes < l.total);
  for (let i = 0; i < 20 && !coupe(); i++) await attendre(100);
  assert.ok(coupe());
  await s.fermer();
});

test('débit limité', async () => {
  const s = await demarrer({ debitMaxMo: 2 }, { taille: 2_000_000 });
  const c = await connecte(s);
  const t = Date.now();
  await octets(await c.aller('/telecharger/zip'));
  assert.ok(Date.now() - t >= 900, `${Date.now() - t} ms`);
  await s.fermer();
});

test('nouvelle archive prise en compte sans redémarrage, et absence d’archive', async () => {
  const s = await demarrer({}, { taille: 0 });
  const c = await connecte(s);
  assert.equal((await c.aller('/telecharger/zip')).status, 404);
  assert.match(await (await c.aller('/telechargement')).text(), /La map n’est pas disponible/);
  publier(s.dossierArchive, 1000);
  assert.equal((await octets(await c.aller('/telecharger/zip'))).length, 1000);
  const v2 = publier(s.dossierArchive, 3000, '20261230-120000');
  assert.ok((await octets(await c.aller('/telecharger/zip'))).equals(v2));
  await s.fermer();
});
