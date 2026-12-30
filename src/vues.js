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
    <form method="post" action="/deconnexion">${csrf(session)}<button class="lien">Se déconnecter</button></form>`
    : h`<a href="/connexion">Se connecter</a>`}
  </nav>
</header>
<main id="contenu">${corps}</main>
</body>
</html>`.toString();

  const fiche = (a) => a && h`<p class="detail">${taille(a.fichiers[0].taille)}, ${a.versionMinecraft ? `Bedrock ${a.versionMinecraft}` : 'Bedrock'}, mise à jour le <time datetime="${a.sauvegardeLe}">${dateHeure.format(new Date(a.sauvegardeLe))}</time></p>`;
  const vide = h`<p class="alerte info">La map n’est pas disponible pour le moment. Reviens un peu plus tard.</p>`;

  const telechargement = ({ session, archive, serveur, erreur }) => {
    const [map, zip] = archive ? archive.fichiers : [];
    return page('Télécharger la map', h`
      <section class="etroit">
        <h1>Télécharger la map</h1>
        ${alerte(erreur)}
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
        ${serveur && h`<div id="serveur" ${serveur.suivre && 'data-suivre'}>
          <h2>Serveur Minecraft Build</h2>
          <p id="serveur-texte" role="status">${serveur.texte}</p>
          <form method="post" action="/maj-serveur" ${!serveur.libre && 'hidden'}>${csrf(session)}
            <label class="coche"><input type="checkbox" name="confirme" value="oui" required>Je sais que les joueurs connectés seront coupés</label>
            <button class="bouton">Mettre à jour le serveur</button></form>
        </div>`}
      </section>`, { session, script: true });
  };

  return {
    telechargement,
    accueil: ({ archive }) => page('Télécharger la map', h`
      <section class="etroit">
        <h1>Télécharger la map</h1>
        <a class="bouton" href="/telechargement">Télécharger la map</a>
        ${fiche(archive) || vide}
      </section>`),

    connexion: ({ erreur, identifiant = '' }) => page('Connexion', h`
      <section class="etroit">
        <h1>Connexion</h1>
        <p>Entre l’identifiant et le mot de passe qu’on t’a donnés.</p>
        ${alerte(erreur)}
        <form method="post" action="/connexion" class="pile">
          <label>Identifiant<input name="identifiant" value="${identifiant}" autocomplete="username" autocapitalize="none" spellcheck="false" required maxlength="32" autofocus></label>
          <label>Mot de passe<input type="password" name="mdp" autocomplete="current-password" required maxlength="128"></label>
          <button class="bouton">Se connecter</button>
        </form>
      </section>`),

    erreur: ({ session, titre, texte }) => page(`${titre}`, h`
      <section class="etroit"><h1>${titre}</h1><p>${texte}</p><a class="bouton" href="/">Retour à l’accueil</a></section>`, { session }),
  };
}
