import { q } from './db.js';
import { forbidden } from './util.js';

// Solution Med : pas de comptoir, de stock ni d'atelier (code conservé, droits retirés)
export const MODULES = ['tableau_de_bord', 'clients', 'fournisseurs', 'ventes', 'reglements',
  'voyages', 'flotte', 'location', 'parc', 'banque', 'caisse', 'rapports', 'prix_achat', 'derogations', 'journal', 'parametres', 'utilisateurs', 'roles'];
export const ACTIONS = ['voir', 'creer', 'modifier', 'valider', 'supprimer', 'exporter'];

// Charge l'utilisateur, son rôle et ses droits à chaque requête :
// un changement de droits ou une désactivation s'applique immédiatement.
export async function loadContext(userId) {
  const u = (await q(`SELECT u.id, u.nom, u.trigramme, u.email, u.actif, r.id AS role_id, r.code AS role_code, r.libelle AS role_libelle
                      FROM utilisateurs u JOIN roles r ON r.id = u.role_id WHERE u.id = $1`, [userId])).rows[0];
  if (!u || !u.actif) return null;
  const permRows = (await q(
    'SELECT p.module, p.action FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = $1', [u.role_id])).rows;
  const perms = {};
  for (const r of permRows) (perms[r.module] ||= []).push(r.action);
  return { id: u.id, nom: u.nom, trigramme: u.trigramme, email: u.email, role: { id: u.role_id, code: u.role_code, libelle: u.role_libelle }, perms };
}

export const can = (ctx, module, action) => !!(ctx.perms[module] && ctx.perms[module].includes(action));
export const canAny = (ctx, pairs) => pairs.some(([m, a]) => can(ctx, m, a));

export function need(module, action) {
  return (req, _res, next) => (can(req.ctx, module, action) ? next() : next(forbidden('Tu n\'as pas le droit d\'effectuer cette action.')));
}
export function needAny(pairs) {
  return (req, _res, next) => (canAny(req.ctx, pairs) ? next() : next(forbidden('Tu n\'as pas le droit d\'effectuer cette action.')));
}

export const permsSubset = (sub, sup) =>
  Object.entries(sub).every(([m, acts]) => acts.every((a) => sup[m] && sup[m].includes(a)));

// Un droit autre que « voir » suppose « voir » ; sans « voir », le module est vidé (sauf « dérogations », sans lecture).
export function normalizePerms(input) {
  const out = {};
  for (const m of MODULES) {
    const acts = Array.isArray(input?.[m]) ? input[m].filter((a) => ACTIONS.includes(a)) : [];
    if (!acts.length) continue;
    out[m] = m === 'derogations' ? acts.filter((a) => a === 'valider') : ACTIONS.filter((a) => a === 'voir' || acts.includes(a));
  }
  return out;
}
