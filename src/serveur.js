import dns from 'node:dns/promises';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lireConfig } from './config.js';
import { ouvrirBase } from './db.js';
import { creerComptes, ErreurSaisie } from './comptes.js';
import { creerTelechargements } from './telechargement.js';
import { archiveActuelle } from './archive.js';
import { creerBedrock } from './bedrock.js';
import { creerVues } from './vues.js';

const COOKIE = '__Host-guideon_build';
const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const TYPES = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };

// Seuls ces fichiers sont servis : l'adresse demandée n'est jamais transformée en chemin de disque.
const statiques = new Map();
const actifs = {};
for (const nom of ['app.js', 'style.css']) {
  const contenu = fs.readFileSync(path.join(PUBLIC, nom));
  const v = crypto.createHash('sha256').update(contenu).digest('hex').slice(0, 10);
  statiques.set(`/public/${nom}`, { contenu, type: TYPES[path.extname(nom)] });
  actifs[nom] = `/public/${nom}?v=${v}`;
}

const MESSAGES = {
  serveur: 'La mise à jour du serveur Build est demandée.',
  ajoute: 'Le compte est ajouté.', mdp: 'Le mot de passe est changé. Les sessions de ce compte sont fermées.',
  revoque: 'L’accès est révoqué. Les sessions et téléchargements de ce compte sont coupés.',
  reactive: 'L’accès est réactivé.', supprime: 'Le compte est supprimé.',
  'mdp-change': 'Ton mot de passe est changé. Connecte-toi avec le nouveau.',
};

class ErreurHttp extends Error {
  constructor(statut, titre, texte) { super(titre); Object.assign(this, { statut, titre, texte }); }
}

async function lireFormulaire(req) {
  if (!/^application\/x-www-form-urlencoded\b/i.test(req.headers['content-type'] ?? '')) throw new ErreurHttp(415, 'Formulaire illisible', 'Recharge la page puis recommence.');
  const morceaux = [];
  let total = 0;
  for await (const m of req) {
    total += m.length;
    if (total > 8192) throw new ErreurHttp(413, 'Formulaire trop long', 'Raccourcis ta saisie puis recommence.');
    morceaux.push(m);
  }
  return new URLSearchParams(Buffer.concat(morceaux).toString('utf8'));
}

const memeTexte = (a, b) => {
  const [x, y] = [Buffer.from(a ?? ''), Buffer.from(b)];
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export function creerServeur(config = lireConfig()) {
  const db = ouvrirBase(config.dossierDonnees);
  const comptes = creerComptes(db, config);
  const telechargements = creerTelechargements(db, comptes, config);
  const bedrock = creerBedrock(config);
  const vues = creerVues(actifs);
  comptes.purger();
  const purge = setInterval(() => { try { comptes.purger(); } catch (e) { console.error(e); } }, 3600_000);
  purge.unref();

  // D'autres sites partagent le réseau Docker du proxy : seul le proxy a le droit de nous parler,
  // sinon un voisin pourrait inventer l'adresse du visiteur.
  let adressesProxy = new Set();
  let resolution = null, resoluLe = 0;
  const vientDuProxy = async (req) => {
    if (!config.proxyHote) return true;
    const source = (req.socket.remoteAddress ?? '').replace(/^::ffff:/i, '');
    if (source === '127.0.0.1' || source === '::1') return true; // contrôle de santé du conteneur
    const age = Date.now() - resoluLe;
    if (age > 30_000 || (!adressesProxy.has(source) && age > 1000)) {
      resolution ??= dns.lookup(config.proxyHote, { all: true })
        .then((l) => { adressesProxy = new Set(l.map((x) => x.address)); })
        .catch((e) => { adressesProxy = new Set(); console.error(`Proxy ${config.proxyHote} introuvable : ${e.code}`); })
        .finally(() => { resoluLe = Date.now(); resolution = null; });
    }
    if (resolution) await resolution;
    return adressesProxy.has(source);
  };
  const adresse = (req) => {
    const ip = req.headers['x-real-ip'];
    return (typeof ip === 'string' && /^[0-9a-fA-F.:]{2,45}$/.test(ip) ? ip : req.socket.remoteAddress ?? 'inconnue').replace(/^::ffff:/i, '');
  };
  const jetonDe = (req) => {
    for (const c of (req.headers.cookie ?? '').split(';')) {
      const [nom, valeur] = c.trim().split('=');
      if (nom === COOKIE) return valeur;
    }
    return null;
  };
  const poserCookie = (res, valeur, duree) =>
    res.setHeader('Set-Cookie', `${COOKIE}=${valeur}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${duree}`);
  const envoyerHtml = (req, res, html, statut = 200) => {
    res.writeHead(statut, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html) });
    res.end(req.method === 'HEAD' ? undefined : html);
  };
  const rediriger = (res, vers) => res.writeHead(303, { Location: vers }).end();

  const exigerSession = (ctx) => { if (!ctx.session) throw new ErreurHttp(401); };
  const exigerPersonnel = (ctx) => {
    exigerSession(ctx);
    if (ctx.session.utilisateur.partage) throw new ErreurHttp(403, 'Compte partagé', 'Ce compte sert à tout le monde : son mot de passe ne se change pas ici.');
  };
  const exigerAdmin = (ctx) => {
    exigerSession(ctx);
    if (ctx.session.utilisateur.role !== 'admin') throw new ErreurHttp(403, 'Accès réservé', 'Cette page est réservée aux administrateurs.');
  };
  const pageAdmin = (ctx, extra = {}, statut = 200) => envoyerHtml(ctx.req, ctx.res, vues.admin({
    session: ctx.session, utilisateurs: comptes.lister(), connexions: comptes.dernieresConnexions(),
    telechargements: comptes.derniersTelechargements(), serveur: bedrock.etat(), message: MESSAGES[ctx.url.searchParams.get('ok')], ...extra,
  }), statut);
  const actionAdmin = (ok, action) => async (ctx) => {
    exigerAdmin(ctx);
    try {
      await action(ctx.form, ctx);
      rediriger(ctx.res, `/admin?ok=${ok}`);
    } catch (e) {
      if (!(e instanceof ErreurSaisie)) throw e;
      pageAdmin(ctx, { erreur: e.message }, 422);
    }
  };
  // À rappeler juste avant d'écrire, après toute attente.
  const encoreAdmin = (ctx) => () => {
    if (comptes.lireSession(ctx.jeton)?.utilisateur.role !== 'admin') throw new ErreurHttp(401);
  };
  const autreCompte = (form, ctx) => {
    const u = comptes.parId(Number(form.get('id')) || 0);
    if (!u) throw new ErreurSaisie('Ce compte n’existe plus.');
    if (u.id === ctx.session.utilisateur.id) throw new ErreurSaisie('Tu ne peux pas faire cette action sur ton propre compte.');
    return u;
  };
  const telecharger = (id) => async (ctx) => {
    exigerSession(ctx);
    const { utilisateur } = ctx.session;
    const fichier = (await archiveActuelle(config.dossierArchive))?.fichiers.find((f) => f.id === id);
    if (!fichier) throw new ErreurHttp(404, 'Archive absente', 'Aucune archive n’est disponible pour le moment.');
    if (ctx.req.method === 'GET' && !telechargements.placeLibre(utilisateur, ctx.ip)) {
      throw new ErreurHttp(429, 'Trop de téléchargements', 'Attends la fin d’un téléchargement en cours, ou réessaie dans une heure.');
    }
    await telechargements.envoyer(ctx.req, ctx.res, utilisateur, fichier, ctx.ip);
  };

  const routes = {
    'GET /sante': async ({ res }) => { db.prepare('SELECT 1').get(); res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok'); },
    'GET /': async (ctx) => envoyerHtml(ctx.req, ctx.res, vues.accueil({ session: ctx.session, archive: await archiveActuelle(config.dossierArchive) })),
    'GET /connexion': async (ctx) => (ctx.session ? rediriger(ctx.res, '/telechargement')
      : envoyerHtml(ctx.req, ctx.res, vues.connexion({ message: MESSAGES[ctx.url.searchParams.get('ok')] }))),
    'POST /connexion': async (ctx) => {
      const identifiant = (ctx.form.get('identifiant') ?? '').trim();
      const r = await comptes.connecter(identifiant, ctx.form.get('mdp') ?? '', ctx.ip);
      if (r.utilisateur) {
        if (ctx.jeton) comptes.fermerSession(ctx.jeton);
        poserCookie(ctx.res, comptes.ouvrirSession(r.utilisateur), config.sessionMaxMs / 1000);
        return rediriger(ctx.res, '/telechargement');
      }
      if (r.refus === 'bloque') {
        ctx.res.setHeader('Retry-After', config.fenetreEchecsMs / 1000);
        return envoyerHtml(ctx.req, ctx.res, vues.connexion({ identifiant, erreur: 'Trop de tentatives. Réessaie dans 15 minutes.' }), 429);
      }
      envoyerHtml(ctx.req, ctx.res, vues.connexion({ identifiant, erreur: 'Identifiant ou mot de passe incorrect, ou accès révoqué.' }), 401);
    },
    'POST /deconnexion': async (ctx) => {
      if (ctx.jeton) comptes.fermerSession(ctx.jeton);
      poserCookie(ctx.res, '', 0);
      rediriger(ctx.res, '/');
    },
    'GET /telechargement': async (ctx) => {
      exigerSession(ctx);
      envoyerHtml(ctx.req, ctx.res, vues.telechargement({ session: ctx.session, archive: await archiveActuelle(config.dossierArchive) }));
    },
    'GET /telecharger/zip': telecharger('zip'),
    'GET /telecharger/mcworld': telecharger('mcworld'),
    'GET /api/progression': async (ctx) => {
      const corps = ctx.session ? JSON.stringify(telechargements.progression(ctx.session.utilisateur, ctx.ip)) : '{"erreur":"session"}';
      ctx.res.writeHead(ctx.session ? 200 : 401, { 'Content-Type': 'application/json' }).end(corps);
    },
    'GET /compte': async (ctx) => { exigerPersonnel(ctx); envoyerHtml(ctx.req, ctx.res, vues.compte({ session: ctx.session })); },
    'POST /compte': async (ctx) => {
      exigerPersonnel(ctx);
      const { utilisateur } = ctx.session;
      const mdp = ctx.form.get('mdp') ?? '';
      try {
        if (mdp !== ctx.form.get('confirmation')) throw new ErreurSaisie('Les deux nouveaux mots de passe sont différents.');
        // Passe par la même limite d'essais que la connexion.
        const r = await comptes.connecter(utilisateur.identifiant, ctx.form.get('actuel') ?? '', ctx.ip);
        if (r.refus) throw new ErreurSaisie(r.refus === 'bloque' ? 'Trop de tentatives. Réessaie dans 15 minutes.' : 'Le mot de passe actuel est incorrect.');
        await comptes.changerMotDePasse(utilisateur.id, mdp, () => { if (!comptes.lireSession(ctx.jeton)) throw new ErreurHttp(401); });
      } catch (e) {
        if (!(e instanceof ErreurSaisie)) throw e;
        return envoyerHtml(ctx.req, ctx.res, vues.compte({ session: ctx.session, erreur: e.message }), 422);
      }
      poserCookie(ctx.res, '', 0);
      rediriger(ctx.res, '/connexion?ok=mdp-change');
    },
    'GET /admin': async (ctx) => { exigerAdmin(ctx); pageAdmin(ctx); },
    'GET /api/serveur': async (ctx) => {
      const admin = ctx.session?.utilisateur.role === 'admin';
      ctx.res.writeHead(admin ? 200 : 403, { 'Content-Type': 'application/json' }).end(admin ? JSON.stringify(bedrock.etat()) : '{}');
    },
    'POST /admin/serveur': actionAdmin('serveur', (f, ctx) => {
      if (f.get('confirme') !== 'oui') throw new ErreurSaisie('Coche la case pour confirmer la mise à jour du serveur.');
      if (!bedrock.demander()) throw new ErreurSaisie('Une mise à jour est déjà demandée, en cours ou trop récente.');
      console.log(`Mise à jour du serveur Build demandée par ${ctx.session.utilisateur.identifiant} (${ctx.ip})`);
    }),
    'POST /admin/ajouter': actionAdmin('ajoute', (f, ctx) => comptes.creer((f.get('identifiant') ?? '').trim(), f.get('mdp') ?? '', f.get('role'), encoreAdmin(ctx))),
    'POST /admin/mot-de-passe': actionAdmin('mdp', (f, ctx) => comptes.changerMotDePasse(autreCompte(f, ctx).id, f.get('mdp') ?? '', encoreAdmin(ctx))),
    'POST /admin/revoquer': actionAdmin('revoque', (f, ctx) => comptes.revoquer(autreCompte(f, ctx).id)),
    'POST /admin/reactiver': actionAdmin('reactive', (f, ctx) => comptes.reactiver(autreCompte(f, ctx).id)),
    'POST /admin/supprimer': actionAdmin('supprime', (f, ctx) => {
      if (f.get('confirme') !== 'oui') throw new ErreurSaisie('Coche la case pour confirmer la suppression.');
      comptes.supprimer(autreCompte(f, ctx).id);
    }),
  };

  const serveur = http.createServer(async (req, res) => {
    const ctx = { req, res, session: null };
    try {
      res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'self'; font-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'same-origin');
      res.setHeader('Strict-Transport-Security', 'max-age=31536000');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
      res.setHeader('Cache-Control', 'no-store');

      if (!req.url.startsWith('/') || !URL.canParse(`http://portail${req.url}`)) throw new ErreurHttp(400, 'Adresse invalide', 'Vérifie l’adresse de la page.');
      ctx.url = new URL(`http://portail${req.url}`);
      const methode = req.method === 'HEAD' ? 'GET' : req.method;

      const statique = methode === 'GET' && statiques.get(ctx.url.pathname);
      if (statique) {
        res.writeHead(200, { 'Content-Type': statique.type, 'Content-Length': statique.contenu.length, 'Cache-Control': 'public, max-age=31536000, immutable' });
        return res.end(req.method === 'HEAD' ? undefined : statique.contenu);
      }

      if (!await vientDuProxy(req)) throw new ErreurHttp(403, 'Accès refusé', 'Passe par l’adresse publique du portail.');
      ctx.ip = adresse(req);
      ctx.jeton = jetonDe(req);
      ctx.session = comptes.lireSession(ctx.jeton);
      const route = routes[`${methode} ${ctx.url.pathname}`];
      if (!route) throw new ErreurHttp(404, 'Page introuvable', 'Cette adresse ne correspond à aucune page.');

      if (methode === 'POST') {
        // Une requête envoyée depuis un autre site est refusée, page de connexion comprise.
        if (req.headers.origin !== config.origine) throw new ErreurHttp(403, 'Demande refusée', 'Recharge la page puis recommence.');
        ctx.form = await lireFormulaire(req);
        ctx.session = comptes.lireSession(ctx.jeton); // l'accès a pu être retiré pendant l'envoi
        if (ctx.session && ctx.url.pathname !== '/connexion' && !memeTexte(ctx.form.get('csrf'), ctx.session.csrf)) {
          throw new ErreurHttp(403, 'Page expirée', 'Recharge la page puis recommence.');
        }
      }
      await route(ctx);
    } catch (e) {
      if (res.headersSent) { console.error(e); return res.destroy(); }
      if (e instanceof ErreurHttp && e.statut === 401) return rediriger(res, '/connexion');
      const statut = e.statut ?? 500;
      if (statut === 500) console.error(e);
      if (!req.complete) res.setHeader('Connection', 'close');
      envoyerHtml(req, res, vues.erreur({
        session: ctx.session, titre: e.titre ?? (statut === 503 ? 'Trop de connexions en cours' : 'Le portail a rencontré un problème'),
        texte: e.texte ?? 'Réessaie dans quelques instants.',
      }), statut);
    }
  });
  serveur.on('close', () => { clearInterval(purge); });
  return { serveur, comptes, db };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const config = lireConfig();
  const { serveur, db } = creerServeur(config);
  serveur.listen(config.port, () => console.log(`Portail prêt sur le port ${config.port} (${config.origine})`));
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => {
      serveur.close(() => { db.close(); process.exit(0); });
      serveur.closeIdleConnections();
      setTimeout(() => { serveur.closeAllConnections(); }, 5000).unref();
    });
  }
}
