import crypto from 'node:crypto';
import { hacher, verifier, HASH_FACTICE } from './motdepasse.js';

export class ErreurSaisie extends Error {}

const empreinte = (jeton) => crypto.createHash('sha256').update(jeton).digest('hex');

// En IPv6 un abonné possède tout un /64 : on limite par préfixe.
export function cleIp(ip, blocs = 4) {
  if (!ip.includes(':')) return ip;
  if (ip.toLowerCase().startsWith('::ffff:')) return ip.slice(7);
  const [debut, fin] = ip.split('::');
  const a = debut ? debut.split(':') : [];
  const b = fin ? fin.split(':') : [];
  const complet = ip.includes('::') ? [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b] : a;
  return complet.slice(0, blocs).map((x) => x.replace(/^0+(?=.)/, '').toLowerCase()).join(':') + `::/${blocs * 16}`;
}

export function creerComptes(db, config) {
  const un = (sql, ...p) => db.prepare(sql).get(...p);
  const tous = (sql, ...p) => db.prepare(sql).all(...p);
  const faire = (sql, ...p) => db.prepare(sql).run(...p);

  // Un identifiant saisi est compté sous forme d'empreinte à clé : inconnu ou non, le blocage
  // est le même, et un mot de passe tapé dans ce champ n'est pas lisible dans la base.
  const secret = un("SELECT valeur FROM reglages WHERE nom = 'cle_journal'").valeur;
  const cleCompte = (i) => crypto.createHmac('sha256', secret).update(i.toLowerCase()).digest('hex');

  function verifierIdentifiant(identifiant) {
    if (!/^[A-Za-z0-9._-]{3,32}$/.test(identifiant)) {
      throw new ErreurSaisie('L’identifiant doit faire 3 à 32 caractères : lettres sans accent, chiffres, point, tiret ou souligné.');
    }
  }
  function verifierMotDePasse(mdp) {
    if (mdp.length < 12 || mdp.length > 128) throw new ErreurSaisie('Le mot de passe doit faire entre 12 et 128 caractères.');
  }

  const api = {
    parId: (id) => un('SELECT * FROM utilisateurs WHERE id = ?', id),
    parIdentifiant: (i) => un('SELECT * FROM utilisateurs WHERE identifiant = ?', i),
    lister: () => tous(`SELECT u.*, (SELECT MAX(le) FROM connexions c WHERE c.utilisateur_id = u.id AND c.reussie = 1) AS derniere
      FROM utilisateurs u ORDER BY u.role, u.identifiant COLLATE NOCASE`),

    // « garde » est rappelée après le calcul du hash, juste avant l'écriture : elle lève une
    // erreur si l'auteur de l'action a perdu ses droits entre-temps.
    async creer(identifiant, mdp, role, garde = () => {}) {
      verifierIdentifiant(identifiant);
      verifierMotDePasse(mdp);
      if (!['admin', 'membre'].includes(role)) throw new ErreurSaisie('Rôle inconnu.');
      const hash = await hacher(mdp);
      garde();
      try {
        faire('INSERT INTO utilisateurs (identifiant, hash, role, cree_le) VALUES (?, ?, ?, ?)', identifiant, hash, role, Date.now());
      } catch (e) {
        if (/UNIQUE/.test(e.message)) throw new ErreurSaisie('Cet identifiant existe déjà.');
        throw e;
      }
    },

    // Un compte partagé sert à tout le monde : il ne peut que télécharger, et seul un
    // administrateur change son mot de passe. Relancé sur le même compte, le mot de passe est renouvelé.
    async partager(identifiant) {
      const lettres = 'abcdefghjkmnpqrstuvwxyz23456789';
      const mdp = Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => lettres[crypto.randomInt(lettres.length)]).join('')).join('-');
      const u = api.parIdentifiant(identifiant);
      if (u && !u.partage) throw new ErreurSaisie('Cet identifiant est déjà pris par un compte personnel.');
      if (u) await api.changerMotDePasse(u.id, mdp);
      else {
        await api.creer(identifiant, mdp, 'membre');
        faire('UPDATE utilisateurs SET partage = 1 WHERE identifiant = ?', identifiant);
      }
      return mdp;
    },

    // Changer version_acces ferme les sessions et coupe les téléchargements en cours.
    async changerMotDePasse(id, mdp, garde = () => {}) {
      verifierMotDePasse(mdp);
      const hash = await hacher(mdp);
      garde();
      faire('UPDATE utilisateurs SET hash = ?, version_acces = version_acces + 1 WHERE id = ?', hash, id);
      faire('DELETE FROM sessions WHERE utilisateur_id = ?', id);
    },
    revoquer(id) {
      faire('UPDATE utilisateurs SET actif = 0, version_acces = version_acces + 1 WHERE id = ?', id);
      faire('DELETE FROM sessions WHERE utilisateur_id = ?', id);
    },
    reactiver: (id) => faire('UPDATE utilisateurs SET actif = 1 WHERE id = ?', id),
    supprimer: (id) => faire('DELETE FROM utilisateurs WHERE id = ?', id),
    verifierMdp: (u, mdp) => verifier(mdp, u.hash),
    accesValide: (id, version) => {
      const u = api.parId(id);
      return Boolean(u && u.actif && u.version_acces === version);
    },
    debloquer: () => faire('UPDATE connexions SET compte = 0 WHERE reussie = 0'),

    /** Renvoie { utilisateur } | { refus: 'bloque' | 'invalide' } */
    async connecter(identifiant, mdp, ip) {
      const u = api.parIdentifiant(identifiant);
      const cle = cleIp(ip);
      const plage = cleIp(ip, 3);
      const compte = cleCompte(identifiant);
      const maintenant = Date.now();
      const depuis = maintenant - config.fenetreEchecsMs;
      const echecs = (condition, ...p) =>
        un(`SELECT COUNT(*) n FROM connexions WHERE reussie = 0 AND compte = 1 AND le > ? AND ${condition}`, depuis, ...p).n;
      const bloque = echecs('cle_ip = ?', cle) >= config.echecsParIp
        || echecs('cle_plage = ?', plage) >= config.echecsParPlage
        || echecs('cle_ip = ? AND cle_compte = ?', cle, compte) >= config.echecsParCompteEtIp
        // Une adresse déjà connue pour ce compte échappe au blocage général : personne ne peut
        // enfermer un administrateur dehors en se trompant exprès à sa place.
        || (echecs('cle_compte = ?', compte) >= config.echecsParCompte
          && !un('SELECT 1 FROM connexions WHERE cle_compte = ? AND cle_ip = ? AND reussie = 1 LIMIT 1', compte, cle));
      if (bloque) return { refus: 'bloque' };

      // Inscrit comme échec AVANT le calcul : des essais lancés en parallèle comptent tous.
      // Un identifiant inconnu n'est pas recopié (ce peut être un mot de passe tapé au mauvais endroit).
      const { lastInsertRowid: essai } = faire(
        'INSERT INTO connexions (utilisateur_id, identifiant, ip, cle_ip, cle_plage, cle_compte, le) VALUES (?, ?, ?, ?, ?, ?, ?)',
        u?.id ?? null, u?.identifiant ?? '(compte inconnu)', ip, cle, plage, compte, maintenant);
      let bon;
      try {
        bon = await verifier(mdp.slice(0, 128), u?.hash ?? HASH_FACTICE);
      } catch (e) {
        faire('DELETE FROM connexions WHERE id = ?', essai); // serveur saturé : ce n'est pas un échec
        throw e;
      }
      const frais = u && api.parId(u.id); // le compte a pu être révoqué pendant le calcul
      if (!bon || !frais?.actif || frais.version_acces !== u.version_acces) return { refus: 'invalide' };
      faire('UPDATE connexions SET reussie = 1 WHERE id = ?', essai);
      faire('UPDATE connexions SET compte = 0 WHERE utilisateur_id = ? AND cle_ip = ? AND reussie = 0', u.id, cle);
      return { utilisateur: frais };
    },

    ouvrirSession({ id, version_acces: version }) {
      const jeton = crypto.randomBytes(32).toString('base64url');
      const t = Date.now();
      faire('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?)', empreinte(jeton), id, crypto.randomBytes(24).toString('base64url'), version, t, t);
      return jeton;
    },
    lireSession(jeton) {
      if (!jeton) return null;
      const cle = empreinte(jeton);
      const s = un('SELECT * FROM sessions WHERE jeton_hash = ?', cle);
      if (!s) return null;
      const t = Date.now();
      const u = api.parId(s.utilisateur_id);
      if (!u?.actif || u.version_acces !== s.version_acces || t - s.cree_le > config.sessionMaxMs || t - s.vue_le > config.sessionInactiveMs) {
        faire('DELETE FROM sessions WHERE jeton_hash = ?', cle);
        return null;
      }
      if (t - s.vue_le > 30_000) faire('UPDATE sessions SET vue_le = ? WHERE jeton_hash = ?', t, cle);
      return { utilisateur: u, csrf: s.csrf };
    },
    fermerSession: (jeton) => faire('DELETE FROM sessions WHERE jeton_hash = ?', empreinte(jeton)),

    dernieresConnexions: () => tous('SELECT * FROM connexions ORDER BY id DESC LIMIT 100'),
    derniersTelechargements: () => tous('SELECT * FROM telechargements ORDER BY id DESC LIMIT 100'),
    purger() {
      const limite = Date.now() - config.conservationJours * 86400_000;
      faire('DELETE FROM connexions WHERE le < ?', limite);
      faire("DELETE FROM telechargements WHERE le < ? AND statut <> 'en_cours'", limite);
      faire('DELETE FROM sessions WHERE cree_le < ?', Date.now() - config.sessionMaxMs);
    },
  };
  return api;
}
