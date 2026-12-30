import path from 'node:path';

const entier = (nom, defaut) => {
  const v = process.env[nom];
  if (v === undefined || v === '') return defaut;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${nom} doit être un nombre positif`);
  return n;
};

export function lireConfig(surcharge = {}) {
  return {
    port: entier('PORT', 3000),
    origine: process.env.ORIGINE || 'https://build.guideon.dev',
    dossierDonnees: path.resolve(process.env.DOSSIER_DONNEES || 'data'),
    dossierArchive: path.resolve(process.env.DOSSIER_ARCHIVE || 'archive'),
    // Débit total partagé par tous les téléchargements, pour laisser de la bande
    // passante au serveur Minecraft. 0 = illimité.
    debitMaxMo: entier('DEBIT_MAX_MO', 20),
    telechargementsParCompte: entier('TELECHARGEMENTS_PAR_COMPTE', 2),
    telechargementsTotal: entier('TELECHARGEMENTS_TOTAL', 6),
    sessionMaxMs: 12 * 3600_000,
    sessionInactiveMs: 2 * 3600_000,
    fenetreEchecsMs: 15 * 60_000,
    echecsParCompteEtIp: 5,
    echecsParIp: 20,
    echecsParPlage: 60, // IPv6 : un même /48 regroupe 65 536 /64
    echecsParCompte: 50,
    nouveauxTelechargementsParHeure: 20,
    // Seule machine dont l'en-tête X-Real-IP est cru ; les autres sont refusées.
    proxyHote: process.env.PROXY_HOTE || '',
    conservationJours: entier('CONSERVATION_JOURNAUX_JOURS', 90),
    ...surcharge,
  };
}
