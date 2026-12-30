import crypto from 'node:crypto';
import { promisify } from 'node:util';

// Argon2id natif de Node (OpenSSL), au format PHC standard.
const argon2 = promisify(crypto.argon2);
const REGLAGES = { memory: 65536, passes: 3, parallelism: 1 };
const b64 = (b) => b.toString('base64').replace(/=+$/, '');

// 64 Mo par calcul : on en limite le nombre simultané pour protéger la mémoire du VPS.
let actifs = 0;
const attente = [];
async function avecPlace(tache) {
  if (actifs >= 2) {
    if (attente.length >= 20) throw Object.assign(new Error('Trop de connexions en cours'), { statut: 503 });
    await new Promise((r) => attente.push(r)); // la place est transmise directement
  } else actifs++;
  try {
    return await tache();
  } finally {
    const suivant = attente.shift();
    if (suivant) suivant();
    else actifs--;
  }
}

export async function hacher(mdp) {
  const sel = crypto.randomBytes(16);
  const { memory, passes, parallelism } = REGLAGES;
  const h = await avecPlace(() => argon2('argon2id', { message: mdp, nonce: sel, tagLength: 32, ...REGLAGES }));
  return `$argon2id$v=19$m=${memory},t=${passes},p=${parallelism}$${b64(sel)}$${b64(h)}`;
}

export async function verifier(mdp, phc) {
  const m = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([^$]+)\$([^$]+)$/.exec(phc);
  if (!m) return false;
  const attendu = Buffer.from(m[5], 'base64');
  const h = await avecPlace(() => argon2('argon2id', {
    message: mdp, nonce: Buffer.from(m[4], 'base64'), tagLength: attendu.length,
    memory: +m[1], passes: +m[2], parallelism: +m[3],
  }));
  return crypto.timingSafeEqual(h, attendu);
}

// Vérifié quand le compte n'existe pas : le temps de réponse reste le même.
export const HASH_FACTICE = await hacher(crypto.randomBytes(24).toString('hex'));
