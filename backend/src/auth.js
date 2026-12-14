import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { loadContext } from './perms.js';
import { HttpError } from './util.js';

const SECRET = process.env.JWT_SECRET || (process.env.NODE_ENV === 'production' ? null : 'dev-secret-a-changer');
if (!SECRET) throw new Error('JWT_SECRET est obligatoire en production.');
const COOKIE = 'gest_token';
// Inactivité : la session expire après SESSION_IDLE_MIN minutes sans requête (30 par défaut : poste comptoir). Chaque requête prolonge la session ;
// le cookie est un cookie de session (supprimé à la fermeture du navigateur).
export const IDLE_MIN = Number(process.env.SESSION_IDLE_MIN) > 0 ? Number(process.env.SESSION_IDLE_MIN) : 30;
const RENOUVELLEMENT_S = 20;

export const hash = (pw) => bcrypt.hash(pw, 10);
export const verify = (pw, h) => bcrypt.compare(pw, h);

export function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) return 'Le mot de passe doit contenir au moins 8 caractères.';
  return null;
}

export function setSession(res, userId) {
  const token = jwt.sign({ sub: userId }, SECRET, { expiresIn: IDLE_MIN * 60 });
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : process.env.NODE_ENV === 'production', path: '/' });
}
export const clearSession = (res) => res.clearCookie(COOKIE, { path: '/' });

export async function requireAuth(req, res, next) {
  try {
    const token = req.cookies?.[COOKIE];
    if (!token) throw new HttpError(401, 'Connexion requise.');
    let payload;
    try { payload = jwt.verify(token, SECRET); } catch { throw new HttpError(401, 'Session expirée.'); }
    const ctx = await loadContext(payload.sub);
    if (!ctx) throw new HttpError(401, 'Compte inactif ou introuvable.');
    // session glissante : on la prolonge dès qu'elle a plus de quelques secondes
    if (Date.now() / 1000 - (payload.iat || 0) > RENOUVELLEMENT_S) setSession(res, payload.sub);
    req.ctx = ctx;
    next();
  } catch (e) { next(e); }
}

// Défense CSRF : les requêtes qui modifient des données doivent porter un en-tête
// personnalisé, qu'un formulaire d'un autre site ne peut pas envoyer.
export function csrfGuard(req, _res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('x-requested-with') !== 'fetch') return next(new HttpError(403, 'Requête refusée.'));
  next();
}
