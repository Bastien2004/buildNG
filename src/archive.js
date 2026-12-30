import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Lit archive/actuelle.json, écrit par scripts/publier.py. Ce fichier est remplacé
 * d'un seul coup : le portail voit soit l'ancienne version complète, soit la nouvelle.
 */
export async function archiveActuelle(dossier) {
  let infos;
  try {
    infos = JSON.parse(await fs.readFile(path.join(dossier, 'actuelle.json'), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  if (!/^[0-9]{8}-[0-9]{6}$/.test(infos.dossier)) throw new Error('actuelle.json : dossier invalide');
  for (const f of infos.fichiers) {
    if (!['zip', 'mcworld'].includes(f.id) || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(f.nom) || !/^[0-9a-f]{64}$/.test(f.sha256)) {
      throw new Error('actuelle.json : fichier invalide');
    }
    f.chemin = path.join(dossier, infos.dossier, f.nom);
  }
  return infos;
}
