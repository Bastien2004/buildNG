import { PRESENTATION } from './contenu.js';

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

// Un « chunk » en perspective isométrique, dessiné une fois au démarrage.
const TERRAIN = (() => {
  const hauteurs = ['1122211', '1223321', '2234432', '2345532', '2334431', '1223321', '1112211'];
  const L = 34, H = 17, E = 26;
  let s = '';
  for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) {
    const n = +hauteurs[y][x];
    const cx = 250 + (x - y) * L, haut = 150 + (x + y) * H - n * E, bas = n * E + 22;
    const dessus = ['', '#2347b8', '#2b57dc', '#356bff', '#5c8aff', '#93b2ff'][n];
    s += `<path fill="${dessus}" d="M${cx} ${haut}l${L} ${H}l-${L} ${H}l-${L}-${H}z"/>`
      + `<path fill="#1a3796" d="M${cx - L} ${haut + H}l${L} ${H}v${bas}l-${L}-${H}z"/>`
      + `<path fill="#132a78" d="M${cx + L} ${haut + H}l-${L} ${H}v${bas}l${L}-${H}z"/>`;
  }
  return new Brut(`<svg viewBox="0 0 500 430" aria-hidden="true">${s}</svg>`);
})();

const csrf = (s) => h`<input type="hidden" name="csrf" value="${s.csrf}">`;
const alerte = (m, type = 'erreur') => m && h`<p class="alerte ${type}" role="${type === 'erreur' ? 'alert' : 'status'}">${m}</p>`;

export function creerVues(actifs) {
  const page = (titre, corps, { session, classe = '', script = false } = {}) => h`<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#0c1638">
<title>${titre}</title>
<link rel="icon" href="${actifs['favicon.png']}">
<link rel="stylesheet" href="${actifs['style.css']}">
${script && h`<script src="${actifs['app.js']}" defer></script>`}
</head>
<body class="${classe}">
<a class="evitement" href="#contenu">Aller au contenu</a>
<header>
  <a class="marque" href="/"><img src="${actifs['logo.webp']}" alt="" width="54" height="40"><span>GuideON Build</span></a>
  <nav aria-label="Navigation principale">
  ${session ? h`
    <a href="/telechargement">Télécharger</a>
    ${session.utilisateur.role === 'admin' && h`<a href="/admin">Administration</a>`}
    <a href="/compte">Mon compte</a>
    <form method="post" action="/deconnexion">${csrf(session)}<button class="lien">Se déconnecter</button></form>`
    : h`<a href="/connexion">Se connecter</a>`}
  </nav>
</header>
<main id="contenu">${corps}</main>
<footer>GuideON Build est un service non officiel, sans lien avec Mojang ni Microsoft.</footer>
</body>
</html>`.toString();

  const fiche = (archive) => archive && h`<dl class="fiche">
    <div><dt>Version de Minecraft</dt><dd>${archive.versionMinecraft ? `Bedrock ${archive.versionMinecraft}` : 'Bedrock'}</dd></div>
    <div><dt>Taille du fichier</dt><dd>${taille(archive.fichiers[0].taille)}</dd></div>
    <div><dt>Dernière mise à jour</dt><dd><time datetime="${archive.sauvegardeLe}">${dateHeure.format(new Date(archive.sauvegardeLe))}</time></dd></div>
  </dl>`;
  const vide = h`<p class="alerte info">Aucune archive n’est disponible pour le moment. Reviens un peu plus tard.</p>`;

  return {
    accueil: ({ session, archive }) => page('GuideON Build – Téléchargement de la map', h`
      <section class="hero">
        <div>
          <h1>GuideON Build – Téléchargement de la map</h1>
          ${PRESENTATION.map((p) => h`<p>${p}</p>`)}
          <a class="bouton" href="/telechargement">Télécharger la map</a>
          ${fiche(archive) || vide}
        </div>
        <div class="ile">${TERRAIN}<img src="${actifs['logo.webp']}" alt="Mascotte GuideON" width="640" height="475"></div>
      </section>`, { session, classe: 'accueil' }),

    connexion: ({ erreur, identifiant = '', message }) => page('Connexion – GuideON Build', h`
      <section class="etroit">
        <h1>Connexion</h1>
        <p>Utilise le compte qui t’a été donné par l’équipe GuideON.</p>
        ${alerte(message, 'info')}${alerte(erreur)}
        <form method="post" action="/connexion" class="pile">
          <label>Identifiant<input name="identifiant" value="${identifiant}" autocomplete="username" autocapitalize="none" spellcheck="false" required maxlength="32" autofocus></label>
          <label>Mot de passe<input type="password" name="mdp" autocomplete="current-password" required maxlength="128"></label>
          <button class="bouton">Se connecter</button>
        </form>
      </section>`),

    telechargement: ({ session, archive }) => page('Télécharger la map – GuideON Build', h`
      <h1>Télécharger la map</h1>
      ${!archive ? vide : h`
      ${fiche(archive)}
      <div class="choix">
      ${archive.fichiers.map((f) => h`<section>
        <h2>${f.id === 'mcworld' ? 'La map pour Minecraft' : 'Archive ZIP'}</h2>
        <p>${f.id === 'mcworld'
          ? 'Ouvre le fichier .mcworld une fois téléchargé : Minecraft Bedrock ajoute la map à ta liste de mondes.'
          : 'Le fichier ZIP du monde, pour un serveur Bedrock ou une installation à la main.'}</p>
        <a class="bouton ${f.id === 'mcworld' ? '' : 'second'}" href="/telecharger/${f.id}" data-telecharger>${f.id === 'mcworld' ? 'Télécharger la map' : 'Télécharger en ZIP'}</a>
        <p class="detail">${f.nom}, ${taille(f.taille)}</p>
        <details><summary>Vérifier le fichier (SHA-256)</summary><code>${f.sha256}</code></details>
      </section>`)}
      </div>
      <section id="suivi" hidden>
        <h2 id="suivi-titre">Téléchargement en cours</h2>
        <div class="mur" role="progressbar" aria-labelledby="suivi-titre" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">${Array.from({ length: 100 }, () => h`<i></i>`)}</div>
        <p id="suivi-texte" aria-live="polite"></p>
      </section>`}`, { session, script: true }),

    compte: ({ session, erreur }) => page('Mon compte – GuideON Build', h`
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

    admin: ({ session, utilisateurs, connexions, telechargements, erreur, message }) => {
      const STATUTS = { en_cours: 'En cours', termine: 'Terminé', interrompu: 'Incomplet', revoque: 'Coupé (accès retiré)' };
      const moi = session.utilisateur.id;
      const champMdp = h`<label>Mot de passe<input type="password" name="mdp" autocomplete="new-password" required minlength="12" maxlength="128"><small>12 caractères minimum</small></label>
        <button type="button" class="bouton second" data-generer>Générer</button>`;
      return page('Administration – GuideON Build', h`
      <h1>Administration</h1>
      ${alerte(message, 'info')}${alerte(erreur)}
      <section>
        <h2>Comptes</h2>
        <ul class="comptes">
        ${utilisateurs.map((u) => h`<li>
          <div class="resume"><strong>${u.identifiant}</strong>
            <span>${u.role === 'admin' ? 'Administrateur' : 'Membre'}</span>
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

    erreur: ({ session, titre, texte }) => page(`${titre} – GuideON Build`, h`
      <section class="etroit"><h1>${titre}</h1><p>${texte}</p><a class="bouton" href="/">Retour à l’accueil</a></section>`, { session }),
  };
}
