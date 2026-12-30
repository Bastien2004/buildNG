import fs from 'node:fs/promises';
import { cleIp } from './comptes.js';

const MORCEAU = 256 * 1024;

/** null = fichier entier, 'invalide' = 416, sinon [debut, fin] inclus. */
export function lirePlage(entete, taille) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(entete ?? '');
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let debut, fin;
  if (m[1] === '') {
    if (+m[2] === 0) return 'invalide';
    debut = Math.max(0, taille - +m[2]);
    fin = taille - 1;
  } else {
    debut = +m[1];
    fin = m[2] === '' ? taille - 1 : Math.min(+m[2], taille - 1);
    if (m[2] !== '' && +m[2] < debut) return null;
  }
  return debut >= taille ? 'invalide' : [debut, fin];
}

export function creerTelechargements(db, comptes, config) {
  const actifs = new Map();
  let prochainEnvoi = 0;
  db.prepare("UPDATE telechargements SET statut = 'interrompu' WHERE statut = 'en_cours'").run();

  const cadence = async (octets) => {
    if (!config.debitMaxMo) return;
    const t = Date.now();
    prochainEnvoi = Math.max(prochainEnvoi, t) + (octets / (config.debitMaxMo * 1e6)) * 1000;
    const pause = prochainEnvoi - t;
    if (pause > 5) await new Promise((r) => setTimeout(r, pause));
  };
  const ecoule = (res) => new Promise((r) => {
    if (res.destroyed) return r();
    const fini = () => { res.off('drain', fini); res.off('close', fini); r(); };
    res.on('drain', fini); res.on('close', fini);
  });

  return {
    // Sur un compte partagé, chaque visiteur (adresse IP) a ses propres limites et sa propre progression.
    placeLibre({ id, partage }, ip) {
      const lui = (t) => !partage || cleIp(t.ip) === cleIp(ip);
      return actifs.size < config.telechargementsTotal
        && db.prepare('SELECT ip FROM telechargements WHERE utilisateur_id = ? AND le > ?').all(id, Date.now() - 3600_000).filter(lui).length < config.nouveauxTelechargementsParHeure
        && [...actifs.values()].filter((t) => t.utilisateurId === id && lui(t)).length < config.telechargementsParCompte;
    },

    progression({ id, partage }, ip) {
      const l = db.prepare('SELECT * FROM telechargements WHERE utilisateur_id = ?1 AND (?2 = 0 OR ip = ?3) ORDER BY id DESC LIMIT 1').get(id, partage, ip);
      if (!l) return null;
      const enCours = [...actifs.values()].filter((t) => t.ligne === l.id);
      return {
        id: l.id, fichier: l.fichier, statut: enCours.length ? 'en_cours' : l.statut, total: l.total,
        envoyes: Math.min(l.total, enCours.reduce((n, t) => n + t.envoyes, l.envoyes)),
      };
    },

    async envoyer(req, res, utilisateur, fichier, ip) {
      // Place réservée avant toute attente : des demandes simultanées ne dépassent pas la limite.
      const cle = Symbol('transfert');
      const suivi = { utilisateurId: utilisateur.id, ip, envoyes: 0, statut: 'interrompu', ligne: null };
      actifs.set(cle, suivi);
      let fd, minuteur;
      try {
        fd = await fs.open(fichier.chemin, 'r');
        const { size } = await fd.stat();
        const etag = `"${fichier.sha256}"`;
        const si = req.headers['if-range'];
        const plage = !si || si === etag ? lirePlage(req.headers.range, size) : null;
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('ETag', etag);
        if (plage === 'invalide') {
          res.setHeader('Content-Range', `bytes */${size}`);
          res.writeHead(416).end();
          return;
        }
        const [debut, fin] = plage ?? [0, size - 1];
        if (plage) res.setHeader('Content-Range', `bytes ${debut}-${fin}/${size}`);
        res.setHeader('Content-Type', fichier.id === 'zip' ? 'application/zip' : 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename="${fichier.nom}"`);
        res.setHeader('Content-Length', fin - debut + 1);
        res.setHeader('X-Accel-Buffering', 'no'); // Nginx relaie sans tout copier sur son disque
        res.writeHead(plage ? 206 : 200);
        if (req.method === 'HEAD') { res.end(); return; }

        // Une reprise complète la ligne du téléchargement d'origine au lieu d'en créer une autre.
        const reprise = debut > 0 && db.prepare(`SELECT id FROM telechargements
          WHERE utilisateur_id = ? AND version = ? AND fichier = ? AND ip = ? ORDER BY id DESC LIMIT 1`).get(utilisateur.id, fichier.sha256, fichier.nom, ip);
        suivi.ligne = reprise ? reprise.id : Number(db.prepare('INSERT INTO telechargements (utilisateur_id, identifiant, fichier, version, ip, total, le) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(utilisateur.id, utilisateur.identifiant, fichier.nom, fichier.sha256, ip, size, Date.now()).lastInsertRowid);

        // Un accès révoqué coupe le transfert en moins d'une seconde, même depuis la ligne de commande.
        minuteur = setInterval(() => {
          try {
            if (comptes.accesValide(utilisateur.id, utilisateur.version_acces)) return;
          } catch (e) { console.error('Vérification de l’accès impossible :', e.message); }
          suivi.statut = 'revoque';
          res.destroy();
        }, 1000);
        res.setTimeout(120_000, () => res.destroy());

        let position = debut;
        while (position <= fin && !res.destroyed) {
          const tampon = Buffer.allocUnsafe(Math.min(MORCEAU, fin - position + 1));
          const { bytesRead } = await fd.read(tampon, 0, tampon.length, position);
          if (!bytesRead) throw new Error(`${fichier.nom} est plus court que prévu`);
          await cadence(bytesRead);
          if (res.destroyed) break;
          position += bytesRead;
          if (!res.write(tampon.subarray(0, bytesRead))) await ecoule(res);
          if (!res.destroyed) suivi.envoyes = position - debut;
        }
        if (!res.destroyed) {
          await new Promise((r) => { res.on('close', r); res.end(() => { suivi.statut = 'termine'; r(); }); });
        }
      } finally {
        clearInterval(minuteur);
        actifs.delete(cle);
        await fd?.close();
        if (suivi.ligne) {
          // « Terminé » seulement si tout le fichier est parti, en une ou plusieurs fois.
          db.prepare(`UPDATE telechargements SET envoyes = envoyes + ?1,
            statut = CASE WHEN envoyes + ?1 >= total THEN 'termine' ELSE ?2 END WHERE id = ?3`)
            .run(suivi.envoyes, suivi.statut === 'termine' ? 'interrompu' : suivi.statut, suivi.ligne);
        }
      }
    },
  };
}
