import fs from 'node:fs';
import path from 'node:path';

// Le portail ne lance rien : il dépose une demande vide dans data/. Une tâche du VPS
// (scripts/maj-serveur.sh) la voit, lance le seul script prévu, puis écrit l'état dans
// archive/, que le portail ne peut que lire.
const REPOS_MS = 5 * 60_000;
const heure = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Paris' });

export function creerBedrock(config) {
  const demande = path.join(config.dossierDonnees, 'maj-serveur.demande');
  const fichierEtat = path.join(config.dossierArchive, 'serveur-build.json');

  const etat = () => {
    let e;
    try {
      e = JSON.parse(fs.readFileSync(fichierEtat, 'utf8'));
    } catch {
      return { statut: 'inactif', suivre: false, libre: false, texte: 'Le bouton n’est pas encore activé sur le VPS (scripts/activer-bouton-serveur.sh).' };
    }
    const depose = fs.statSync(demande, { throwIfNoEntry: false })?.mtimeMs;
    const quand = (s) => heure.format(new Date(s * 1000));
    if (e.statut === 'en_cours') return { statut: 'en_cours', suivre: true, libre: false, texte: 'Mise à jour en cours. Le serveur Build est coupé pendant quelques minutes.' };
    if (depose) {
      return { statut: 'attente', suivre: true, libre: false, texte: Date.now() - depose < 150_000
        ? 'Demande envoyée. La mise à jour démarre dans moins d’une minute.'
        : 'La demande n’est pas prise en compte : la tâche du VPS ne tourne pas.' };
    }
    const texte = {
      termine: () => `Dernière mise à jour réussie le ${quand(e.fin)}. Le serveur Build répond.`,
      a_verifier: () => `Le script s’est terminé le ${quand(e.fin)}, mais le serveur Build ne répond pas. Va voir sur le VPS.`,
      erreur: () => `La mise à jour a échoué le ${quand(e.fin)}. Le détail est sur le VPS : archive/maj-serveur.log.`,
      place: () => `Mise à jour refusée le ${quand(e.fin)} : il ne reste pas assez de place sur le VPS.`,
    }[e.statut]?.() ?? 'Aucune mise à jour lancée depuis le site.';
    const repos = e.fin ? e.fin * 1000 + REPOS_MS - Date.now() : 0;
    return { statut: e.statut, suivre: repos > 0, libre: repos <= 0, texte: repos > 0 ? `${texte} Le bouton revient dans 5 minutes.` : texte };
  };

  return {
    etat,
    /** Faux si une mise à jour est déjà demandée, en cours, ou trop récente. */
    demander() {
      if (!etat().libre) return false;
      try {
        fs.writeFileSync(demande, '', { flag: 'wx', mode: 0o600 });
        return true;
      } catch (e) {
        if (e.code === 'EEXIST') return false;
        throw e;
      }
    },
  };
}
