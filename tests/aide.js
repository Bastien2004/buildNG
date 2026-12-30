import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { creerServeur } from '../src/serveur.js';
import { lireConfig } from '../src/config.js';

export const ORIGINE = 'https://build.guideon.dev';
export const MDP = 'mot-de-passe-de-test';

export function publier(dossier, taille, nom = '20261229-120000') {
  fs.mkdirSync(path.join(dossier, nom), { recursive: true });
  const contenu = crypto.randomBytes(taille);
  const fichiers = [['mcworld', 'valbuild.mcworld'], ['zip', 'valbuild-backup.zip']].map(([id, n]) => {
    fs.writeFileSync(path.join(dossier, nom, n), contenu);
    return { id, nom: n, taille, sha256: crypto.createHash('sha256').update(contenu).digest('hex') };
  });
  fs.writeFileSync(path.join(dossier, 'actuelle.json'), JSON.stringify({ dossier: nom, sauvegardeLe: '2026-12-28T18:00:00Z', versionMinecraft: '1.21.130.3', fichiers }));
  return contenu;
}

export async function demarrer(surcharge = {}, { taille = 700_000 } = {}) {
  const racine = fs.mkdtempSync(path.join(os.tmpdir(), 'guideon-build-'));
  const dossierArchive = path.join(racine, 'archive');
  fs.mkdirSync(dossierArchive);
  const contenu = taille ? publier(dossierArchive, taille) : null;
  const p = creerServeur(lireConfig({ dossierDonnees: path.join(racine, 'data'), dossierArchive, debitMaxMo: 0, ...surcharge }));
  await new Promise((r) => p.serveur.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${p.serveur.address().port}`;
  await p.comptes.creer('chef', MDP, 'admin');
  await p.comptes.creer('alice', MDP, 'membre');

  return {
    ...p, base, racine, dossierArchive, contenu,
    async fermer() {
      p.serveur.closeAllConnections();
      await new Promise((r) => p.serveur.close(r));
      await new Promise((r) => setTimeout(r, 150));
      p.db.close();
      fs.rmSync(racine, { recursive: true, force: true });
    },
    client(ip = '203.0.113.5') {
      let cookie = '';
      const c = {
        get cookie() { return cookie; },
        set cookie(v) { cookie = v; },
        async aller(url, o = {}) {
          const r = await fetch(base + url, { redirect: 'manual', ...o, headers: { 'X-Real-IP': ip, ...(cookie && { cookie }), ...o.headers } });
          const pose = r.headers.get('set-cookie');
          if (pose) cookie = /Max-Age=0/.test(pose) ? '' : pose.split(';')[0];
          return r;
        },
        poster: (url, champs, headers = {}) => c.aller(url, { method: 'POST', body: new URLSearchParams(champs), headers: { origin: ORIGINE, ...headers } }),
        connecter: (identifiant, mdp = MDP) => c.poster('/connexion', { identifiant, mdp }),
        async csrf() { return /name="csrf" value="([^"]+)"/.exec(await (await c.aller('/telechargement')).text())[1]; },
      };
      return c;
    },
  };
}
export const attendre = (ms) => new Promise((r) => setTimeout(r, ms));
