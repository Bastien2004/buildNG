// Génère un mot de passe et l'affiche, pour que l'administrateur puisse le transmettre.
for (const bouton of document.querySelectorAll('[data-generer]')) {
  bouton.addEventListener('click', () => {
    const lettres = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 56 signes
    let mdp = '';
    while (mdp.length < 20) {
      for (const n of crypto.getRandomValues(new Uint8Array(32))) if (n < 224 && mdp.length < 20) mdp += lettres[n % 56];
    }
    const champ = bouton.form.elements.mdp;
    champ.type = 'text';
    champ.value = mdp;
    champ.select();
  });
}

// La progression vient du serveur : le fichier est enregistré directement par le
// navigateur, sans passer par la mémoire de la page (la map peut peser plusieurs Go).
const suivi = document.querySelector('#suivi');
if (suivi) {
  const barre = suivi.querySelector('progress');
  const titre = suivi.querySelector('#suivi-titre');
  const texte = suivi.querySelector('#suivi-texte');
  const format = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });
  const taille = (o) => (o >= 1e9 ? `${format.format(o / 1e9)} Go` : `${format.format(o / 1e6)} Mo`);
  const TITRES = {
    en_cours: 'Téléchargement en cours', termine: 'Map envoyée',
    interrompu: 'Téléchargement interrompu', revoque: 'Téléchargement coupé : ton accès a été retiré',
  };
  let minuterie;
  let dernierId = 0;

  const lire = async () => {
    const r = await fetch('/api/progression');
    if (!r.ok) throw new Error(String(r.status));
    return r.json();
  };
  const afficher = (t) => {
    const p = Math.floor((t.envoyes / t.total) * 100);
    const apparait = suivi.hidden;
    suivi.hidden = false;
    titre.textContent = TITRES[t.statut];
    barre.value = p;
    const etat = `${p} % : ${taille(t.envoyes)} sur ${taille(t.total)}`;
    texte.textContent = t.statut === 'termine' ? `${etat}. Ton navigateur termine l’enregistrement.`
      : t.statut === 'interrompu' ? `${etat}. Reprends-le depuis la liste des téléchargements de ton navigateur, ou relance-le ici.` : etat;
    if (apparait) suivi.scrollIntoView({ block: 'center' });
  };
  const suivre = (essais = 0) => {
    clearTimeout(minuterie);
    minuterie = setTimeout(async () => {
      try {
        const t = await lire();
        const nouveau = t && t.id > dernierId;
        if (nouveau) afficher(t);
        if (nouveau ? t.statut === 'en_cours' : essais < 20) suivre(essais + 1);
      } catch {
        if (essais < 20) suivre(essais + 1);
      }
    }, 700);
  };

  lire().then((t) => {
    if (!t) return;
    dernierId = t.id;
    if (t.statut === 'en_cours') { dernierId = t.id - 1; afficher(t); suivre(); }
  }).catch(() => {});
  for (const lien of document.querySelectorAll('[data-telecharger]')) lien.addEventListener('click', () => suivre());
}

// État de la mise à jour du serveur Minecraft, relu tant qu'elle n'est pas finie.
const serveur = document.querySelector('#serveur[data-suivre]');
if (serveur) {
  const relire = async () => {
    try {
      const r = await fetch('/api/serveur');
      if (!r.ok) return;
      const e = await r.json();
      serveur.querySelector('#serveur-texte').textContent = e.texte;
      serveur.querySelector('form').hidden = !e.libre;
      if (!e.suivre) return;
    } catch { /* coupure passagère : on réessaie */ }
    setTimeout(relire, 5000);
  };
  setTimeout(relire, 5000);
}
