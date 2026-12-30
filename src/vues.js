class Brut { constructor(s) { this.s = s; } toString() { return this.s; } }
const REMPLACE = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const rendre = (v) => {
  if (v === null || v === undefined || v === false) return '';
  if (Array.isArray(v)) return v.map(rendre).join('');
  if (v instanceof Brut) return v.s;
  return String(v).replace(/[&<>"']/g, (c) => REMPLACE[c]);
};
// Tout ce qui est inséré est échappé, sauf le HTML produit par h lui-même.
const h = (morceaux, ...v) => new Brut(morceaux.reduce((a, m, i) => a + rendre(v[i - 1]) + m));

const dateHeure = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/Paris' });
const dateCourte = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Paris' });
const nombre = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });
export function taille(o) {
  const unites = ['octets', 'Ko', 'Mo', 'Go'];
  let i = 0;
  while (o >= 1000 && i < 3) { o /= 1000; i++; }
  return `${nombre.format(o)} ${unites[i]}`;
}

const csrf = (s) => h`<input type="hidden" name="csrf" value="${s.csrf}">`;
const alerte = (m, type = 'erreur') => m && h`<p class="alerte ${type}" role="${type === 'erreur' ? 'alert' : 'status'}">${m}</p>`;

export function creerVues(actifs) {
  const page = (titre, corps, { session, classe = '', script = false } = {}) => h`<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#16181d">
<title>${titre}</title>
<link rel="stylesheet" href="${actifs['style.css']}">
${script && h`<script src="${actifs['app.js']}" defer></script>`}
</head>
<body class="${classe}">
<a class="evitement" href="#contenu">Aller au contenu</a>
<header>
  <a class="marque" href="/">Map Build</a>
  <nav aria-label="Navigation principale">
  ${session ? h`
    ${session.utilisateur.role === 'admin' && h`<a href="/admin">Administration</a>`}
    ${!session.utilisateur.partage && h`<a href="/compte">Mon compte</a>`}
    <form method="post" action="/deconnexion">${csrf(session)}<button class="lien">Se déconnecter</button></form>`
    : h`<a href="/connexion">Se connecter</a>`}
  </nav>
</header>
<main id="contenu">${corps}</main>
</body>
</html>`.toString();

  const fiche = (a) => a && h`<p class="detail">${taille(a.fichiers[0].taille)}, ${a.versionMinecraft ? `Bedrock ${a.versionMinecraft}` : 'Bedrock'}, mise à jour le <time datetime="${a.sauvegardeLe}">${dateHeure.format(new Date(a.sauvegardeLe))}</time></p>`;
  const vide = h`<p class="alerte info">La map n’est pas disponible pour le moment. Reviens un peu plus tard.</p>`;

  const telechargement = ({ session, archive }) => {
    const [map, zip] = archive ? archive.fichiers : [];
    return page('Télécharger la map', h`
      <section class="etroit">
        <h1>Télécharger la map</h1>
        ${!archive ? vide : h`
        <a class="bouton" href="/telecharger/${map.id}" data-telecharger>Télécharger la map</a>
        ${fiche(archive)}
        <p>Ouvre ensuite le fichier : Minecraft ajoute la map à tes mondes.</p>
        <div id="suivi" hidden>
          <h2 id="suivi-titre">Téléchargement en cours</h2>
          <progress max="100" value="0" aria-labelledby="suivi-titre"></progress>
          <p id="suivi-texte" aria-live="polite"></p>
        </div>
        ${zip && h`<p class="detail"><a href="/telecharger/${zip.id}" data-telecharger>Télécharger en ZIP</a> pour un serveur Bedrock.</p>`}`}
      </section>`, { session, script: true });
  };

  return {
    telechargement,
    accueil: ({ session, archive }) => session ? telechargement({ session, archive }) : page('Télécharger la map', h`
      <section class="etroit">
        <h1>Télécharger la map</h1>
        <a class="bouton" href="/telechargement">Télécharger la map</a>
        ${fiche(archive) || vide}
      </section>`),

    connexion: ({ erreur, identifiant = '', message }) => page('Connexion', h`
      <section class="etroit">
        <h1>Connexion</h1>
        <p>Entre l’identifiant et le mot de passe qu’on t’a donnés.</p>
        ${alerte(message, 'info')}${alerte(erreur)}
        <form method="post" action="/connexion" class="pile">
          <label>Identifiant<input name="identifiant" value="${identifiant}" autocomplete="username" autocapitalize="none" spellcheck="false" required maxlength="32" autofocus></label>
          <label>Mot de passe<input type="password" name="mdp" autocomplete="current-password" required maxlength="128"></label>
          <button class="bouton">Se connecter</button>
        </form>
      </section>`),

    compte: ({ session, erreur }) => page('Mon compte', h`
      <section class="etroit">
        <h1>Mon compte</h1>
        <p>Tu es connecté avec l’identifiant <strong>${session.utilisateur.identifiant}</strong>. Changer ton mot de passe ferme toutes tes sessions.</p>
        ${alerte(erreur)}
        <form method="post" action="/compte" class="pile">${csrf(session)}
          <label>Mot de passe actuel<input type="password" name="actuel" autocomplete="current-password" required maxlength="128"></label>
          <label>Nouveau mot de passe<input type="password" name="mdp" autocomplete="new-password" required minlength="12" maxlength="128"><small>12 caractères minimum</small></label>
          <label>Nouveau mot de passe, encore une fois<input type="password" name="confirmation" autocomplete="new-password" required minlength="12" maxlength="128"></label>
          <button class="bouton">Changer le mot de passe</button>
        </form>
      </section>`, { session }),

    admin: ({ session, utilisateurs, connexions, telechargements, serveur, erreur, message }) => {
      const STATUTS = { en_cours: 'En cours', termine: 'Terminé', interrompu: 'Incomplet', revoque: 'Coupé (accès retiré)' };
      const moi = session.utilisateur.id;
      const champMdp = h`<label>Mot de passe<input type="password" name="mdp" autocomplete="new-password" required minlength="12" maxlength="128"><small>12 caractères minimum</small></label>
        <button type="button" class="bouton second" data-generer>Générer</button>`;
      return page('Administration', h`
      <h1>Administration</h1>
      ${alerte(message, 'info')}${alerte(erreur)}
      <section id="serveur" ${serveur.suivre && 'data-suivre'}>
        <h2>Serveur Minecraft Build</h2>
        <p id="serveur-texte" role="status">${serveur.texte}</p>
        <form method="post" action="/admin/serveur" class="ligne" ${!serveur.libre && 'hidden'}>${csrf(session)}
          <label class="coche"><input type="checkbox" name="confirme" value="oui" required>Je sais que les joueurs connectés seront coupés</label>
          <button class="bouton">Mettre à jour le serveur</button></form>
      </section>
      <section>
        <h2>Comptes</h2>
        <ul class="comptes">
        ${utilisateurs.map((u) => h`<li>
          <div class="resume"><strong>${u.identifiant}</strong>
            <span>${u.role === 'admin' ? 'Administrateur' : u.partage ? 'Compte partagé' : 'Membre'}</span>
            <span class="${u.actif ? 'ok' : 'ko'}">${u.actif ? 'Accès actif' : 'Accès révoqué'}</span>
            <span>${u.derniere ? `Vu le ${dateCourte.format(u.derniere)}` : 'Jamais connecté'}</span></div>
          ${u.id === moi ? h`<p class="detail">C’est ton compte. Ton mot de passe se change dans « Mon compte ».</p>` : h`<details><summary>Gérer ${u.identifiant}</summary>
            <form method="post" action="/admin/mot-de-passe" class="ligne">${csrf(session)}<input type="hidden" name="id" value="${u.id}">${champMdp}<button class="bouton">Changer le mot de passe</button></form>
            <form method="post" action="/admin/${u.actif ? 'revoquer' : 'reactiver'}" class="ligne">${csrf(session)}<input type="hidden" name="id" value="${u.id}">
              <button class="bouton second">${u.actif ? 'Révoquer l’accès' : 'Réactiver l’accès'}</button></form>
            <form method="post" action="/admin/supprimer" class="ligne">${csrf(session)}<input type="hidden" name="id" value="${u.id}">
              <label class="coche"><input type="checkbox" name="confirme" value="oui" required>Supprimer définitivement ce compte</label><button class="bouton danger">Supprimer</button></form>
          </details>`}
        </li>`)}
        </ul>
      </section>
      <section>
        <h2>Ajouter un compte</h2>
        <form method="post" action="/admin/ajouter" class="ligne">${csrf(session)}
          <label>Identifiant<input name="identifiant" autocomplete="off" autocapitalize="none" spellcheck="false" required minlength="3" maxlength="32" pattern="[A-Za-z0-9._\\-]+"></label>
          <label>Rôle<select name="role"><option value="membre">Membre</option><option value="admin">Administrateur</option></select></label>
          ${champMdp}<button class="bouton">Ajouter le compte</button>
        </form>
      </section>
      <section>
        <h2>Derniers téléchargements</h2>
        ${!telechargements.length ? h`<p>Personne n’a encore téléchargé la map.</p>` : h`<div class="tableau" tabindex="0" role="region" aria-label="Derniers téléchargements"><table>
          <thead><tr><th>Date</th><th>Compte</th><th>Fichier</th><th>Envoyé</th><th>État</th><th>Adresse IP</th></tr></thead>
          <tbody>${telechargements.map((t) => h`<tr><td>${dateCourte.format(t.le)}</td><td>${t.identifiant}</td><td>${t.fichier}</td><td>${taille(t.envoyes)} sur ${taille(t.total)}</td><td>${STATUTS[t.statut]}</td><td>${t.ip}</td></tr>`)}</tbody></table></div>`}
      </section>
      <section>
        <h2>Dernières connexions</h2>
        <div class="tableau" tabindex="0" role="region" aria-label="Dernières connexions"><table>
          <thead><tr><th>Date</th><th>Compte</th><th>Résultat</th><th>Adresse IP</th></tr></thead>
          <tbody>${connexions.map((c) => h`<tr><td>${dateCourte.format(c.le)}</td><td>${c.identifiant}</td><td class="${c.reussie ? 'ok' : 'ko'}">${c.reussie ? 'Réussie' : 'Refusée'}</td><td>${c.ip}</td></tr>`)}</tbody></table></div>
      </section>`, { session, script: true });
    },

    erreur: ({ session, titre, texte }) => page(`${titre}`, h`
      <section class="etroit"><h1>${titre}</h1><p>${texte}</p><a class="bouton" href="/">Retour à l’accueil</a></section>`, { session }),
  };
}
