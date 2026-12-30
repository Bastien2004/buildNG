import readline from 'node:readline';
import { Writable } from 'node:stream';
import { lireConfig } from './config.js';
import { ouvrirBase } from './db.js';
import { creerComptes, ErreurSaisie } from './comptes.js';

const AIDE = `Commandes :
  lister
  ajouter <identifiant> [admin]     crée un compte (membre par défaut)
  partager <identifiant>            compte pour tout le monde, mot de passe généré (relancer = nouveau mot de passe)
  mot-de-passe <identifiant>        change le mot de passe et ferme les sessions
  revoquer <identifiant>            coupe l'accès immédiatement
  reactiver <identifiant>
  supprimer <identifiant>
  journal                           derniers téléchargements et dernières connexions
  debloquer                         lève les blocages dus aux échecs de connexion`;

// Le mot de passe est demandé sans s'afficher, jamais passé en argument (il resterait dans l'historique).
async function demander() {
  if (!process.stdin.isTTY) {
    for await (const ligne of readline.createInterface({ input: process.stdin })) return ligne;
    return '';
  }
  const muet = new Writable({ write: (_c, _e, suite) => suite() });
  const rl = readline.createInterface({ input: process.stdin, output: muet, terminal: true });
  const question = (texte) => new Promise((r) => { process.stdout.write(texte); rl.question('', (v) => { process.stdout.write('\n'); r(v); }); });
  const a = await question('Mot de passe (12 caractères minimum, rien ne s’affiche) : ');
  const b = await question('Encore une fois : ');
  rl.close();
  if (a !== b) throw new ErreurSaisie('Les deux mots de passe sont différents.');
  return a;
}

const [commande, identifiant, role] = process.argv.slice(2);
const config = lireConfig();
const db = ouvrirBase(config.dossierDonnees);
const comptes = creerComptes(db, config);
const compte = () => {
  const u = comptes.parIdentifiant(identifiant ?? '');
  if (!u) throw new ErreurSaisie(`Compte introuvable : ${identifiant ?? '(aucun)'}`);
  return u;
};

try {
  switch (commande) {
    case 'lister':
      for (const u of comptes.lister()) console.log(`${u.identifiant.padEnd(33)}${u.role.padEnd(8)}${u.actif ? 'actif' : 'révoqué'}`);
      break;
    case 'ajouter': await comptes.creer(identifiant ?? '', await demander(), role ?? 'membre'); console.log('Compte ajouté.'); break;
    case 'partager': { const mdp = await comptes.partager(identifiant ?? ''); console.log(`Compte partagé prêt.\n  Identifiant  : ${identifiant}\n  Mot de passe : ${mdp}`); break; }
    case 'mot-de-passe': { const u = compte(); await comptes.changerMotDePasse(u.id, await demander()); console.log('Mot de passe changé.'); break; }
    case 'revoquer': comptes.revoquer(compte().id); console.log('Accès révoqué.'); break;
    case 'reactiver': comptes.reactiver(compte().id); console.log('Accès réactivé.'); break;
    case 'supprimer': comptes.supprimer(compte().id); console.log('Compte supprimé.'); break;
    case 'journal': {
      const date = (t) => new Date(t).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' });
      for (const t of comptes.derniersTelechargements().slice(0, 30)) console.log(`${date(t.le)}  téléchargement  ${t.identifiant}  ${t.ip}  ${t.fichier}  ${t.statut}`);
      for (const c of comptes.dernieresConnexions().slice(0, 30)) console.log(`${date(c.le)}  connexion  ${c.identifiant}  ${c.ip}  ${c.reussie ? 'réussie' : 'refusée'}`);
      break;
    }
    case 'debloquer': comptes.debloquer(); console.log('Blocages levés.'); break;
    default: console.log(AIDE); process.exitCode = commande ? 1 : 0;
  }
} catch (e) {
  if (!(e instanceof ErreurSaisie)) throw e;
  console.error(e.message);
  process.exitCode = 1;
} finally {
  db.close();
}
