import { Router } from 'express';
import { q, tx } from '../db.js';
import { wrap, bad, notFound, forbidden, str, isUuid } from '../util.js';
import { need, needAny, permsSubset, normalizePerms, MODULES, ACTIONS } from '../perms.js';
import { hash, checkPassword } from '../auth.js';
import { journaliser } from '../audit.js';

export const adminRouter = Router();
const nomRole = async (id) => (await q('SELECT libelle FROM roles WHERE id = $1', [id])).rows[0]?.libelle || '?';
const aplat = (perms) => new Set(Object.entries(perms || {}).flatMap(([m, as]) => as.map((a) => `${m}:${a}`)));

async function rolePerms(roleId, c = { query: q }) {
  const rows = (await c.query('SELECT p.module, p.action FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = $1', [roleId])).rows;
  const out = {};
  for (const r of rows) (out[r.module] ||= []).push(r.action);
  for (const m of Object.keys(out)) out[m] = ACTIONS.filter((a) => out[m].includes(a));
  return out;
}
async function setRolePerms(c, roleId, perms) {
  await c.query('DELETE FROM role_permissions WHERE role_id = $1', [roleId]);
  for (const [m, acts] of Object.entries(perms))
    await c.query('INSERT INTO role_permissions (role_id, permission_id) SELECT $1, id FROM permissions WHERE module = $2 AND action = ANY($3)', [roleId, m, acts]);
}

// ---------------- Rôles ----------------
adminRouter.get('/roles', needAny([['roles', 'voir'], ['utilisateurs', 'voir']]), wrap(async (_req, res) => {
  const roles = (await q(`SELECT r.id, r.code, r.libelle, r.description, r.predefini,
       (SELECT count(*) FROM utilisateurs u WHERE u.role_id = r.id) AS nb_utilisateurs
       FROM roles r ORDER BY r.predefini DESC, r.libelle`)).rows;
  for (const r of roles) r.perms = await rolePerms(r.id);
  const catalogue = (await q('SELECT module, array_agg(action) AS actions FROM permissions GROUP BY module')).rows;
  res.json({ roles, modules: MODULES, actions: ACTIONS, catalogue: Object.fromEntries(catalogue.map((x) => [x.module, x.actions])) });
}));

adminRouter.post('/roles', need('roles', 'creer'), wrap(async (req, res) => {
  const libelle = str(req.body?.libelle, 80); if (!libelle) throw bad('Indique le nom du rôle.');
  if ((await q('SELECT 1 FROM roles WHERE lower(libelle) = lower($1)', [libelle])).rowCount) throw bad('Ce rôle existe déjà.');
  let perms = {};
  if (req.body.copier_de) {
    if (!isUuid(req.body.copier_de)) throw bad('Rôle source invalide.');
    perms = await rolePerms(req.body.copier_de);
    if (!permsSubset(perms, req.ctx.perms)) throw forbidden('Tu ne peux pas copier un rôle qui a plus de droits que toi.');
  }
  const id = await tx(async (c) => {
    const r = (await c.query('INSERT INTO roles (code, libelle, description) VALUES ($1,$2,$3) RETURNING id',
      ['perso_' + Math.random().toString(36).slice(2, 8), libelle, str(req.body.description, 300)])).rows[0];
    await setRolePerms(c, r.id, perms);
    return r.id;
  });
  await journaliser(req.ctx, { action: 'droits', entite: 'role', entiteId: id, libelle: `Création du rôle « ${libelle} »` });
  res.status(201).json({ id });
}));

adminRouter.put('/roles/:id', need('roles', 'modifier'), wrap(async (req, res) => {
  const role = (await q('SELECT id, code FROM roles WHERE id = $1', [req.params.id])).rows[0];
  if (!role) throw notFound();
  if (role.code === 'gerant') throw forbidden('Le rôle gérant est verrouillé : il garde toujours un accès complet.');
  const libelle = str(req.body?.libelle, 80); if (!libelle) throw bad('Indique le nom du rôle.');
  if ((await q('SELECT 1 FROM roles WHERE lower(libelle) = lower($1) AND id <> $2', [libelle, role.id])).rowCount) throw bad('Ce nom est déjà pris.');
  const perms = normalizePerms(req.body.perms);
  if (!permsSubset(perms, req.ctx.perms)) throw forbidden('Tu ne peux pas attribuer des droits que tu n\'as pas toi-même.');
  const avant = aplat(await rolePerms(role.id));
  await tx(async (c) => {
    await c.query('UPDATE roles SET libelle = $2, description = $3 WHERE id = $1', [role.id, libelle, str(req.body.description, 300)]);
    await setRolePerms(c, role.id, perms);
  });
  const apres = aplat(perms), ajoutes = [...apres].filter((x) => !avant.has(x)), retires = [...avant].filter((x) => !apres.has(x));
  if (ajoutes.length || retires.length)
    await journaliser(req.ctx, { action: 'droits', entite: 'role', entiteId: role.id, libelle: `Rôle « ${libelle} » : ${ajoutes.length} droit(s) ajouté(s), ${retires.length} retiré(s)`, details: { ajoutes, retires } });
  res.json({ ok: true });
}));

adminRouter.delete('/roles/:id', need('roles', 'supprimer'), wrap(async (req, res) => {
  const role = (await q('SELECT id, code, libelle FROM roles WHERE id = $1', [req.params.id])).rows[0];
  if (!role) throw notFound();
  if (role.code === 'gerant') throw forbidden('Le rôle gérant ne peut pas être supprimé.');
  const n = (await q('SELECT count(*)::int AS n FROM utilisateurs WHERE role_id = $1', [role.id])).rows[0].n;
  if (n) throw bad(`Ce rôle est attribué à ${n} utilisateur(s). Change leur rôle avant de le supprimer.`);
  await q('DELETE FROM roles WHERE id = $1', [role.id]);
  await journaliser(req.ctx, { action: 'suppression', entite: 'role', entiteId: role.id, libelle: `Suppression du rôle « ${role.libelle} »` });
  res.json({ ok: true });
}));

// ---------------- Utilisateurs ----------------
const USEL = `SELECT u.id, u.nom, u.trigramme, u.email, u.actif, u.role_id, r.code AS role_code, r.libelle AS role_libelle
              FROM utilisateurs u JOIN roles r ON r.id = u.role_id`;

async function lireTrigramme(v, exceptId = null) {
  const t = String(v ?? '').trim().toUpperCase();
  if (!t) return null;
  if (!/^[A-Z0-9]{3}$/.test(t)) throw bad('Le trigramme doit comporter exactement 3 lettres ou chiffres.');
  const autre = (await q('SELECT nom FROM utilisateurs WHERE upper(trigramme) = $1 AND id IS DISTINCT FROM $2', [t, exceptId])).rows[0];
  if (autre) throw bad(`Le trigramme ${t} est déjà utilisé par ${autre.nom}.`);
  return t;
}
async function checkGrant(ctx, roleId) {
  if (!isUuid(roleId) || !(await q('SELECT 1 FROM roles WHERE id = $1', [roleId])).rowCount) throw bad('Choisis un rôle.');
  if (!permsSubset(await rolePerms(roleId), ctx.perms)) throw forbidden('Tu ne peux pas attribuer un rôle qui a plus de droits que le tien.');
}
const dernierGerant = async (excludeId) => (await q(`SELECT count(*)::int AS n FROM utilisateurs u JOIN roles r ON r.id = u.role_id
  WHERE r.code = 'gerant' AND u.actif AND u.id <> $1`, [excludeId])).rows[0].n === 0;

adminRouter.get('/utilisateurs', need('utilisateurs', 'voir'), wrap(async (_req, res) => res.json((await q(`${USEL} ORDER BY u.nom`)).rows)));

adminRouter.post('/utilisateurs', need('utilisateurs', 'creer'), wrap(async (req, res) => {
  const b = req.body || {};
  const nom = str(b.nom, 100), email = str(b.email, 150)?.toLowerCase();
  if (!nom || !email || !/^\S+@\S+\.\S+$/.test(email)) throw bad('Indique un nom et un email valides.');
  const err = checkPassword(b.mot_de_passe); if (err) throw bad(err);
  if ((await q('SELECT 1 FROM utilisateurs WHERE lower(email) = $1', [email])).rowCount) throw bad('Cet email est déjà utilisé.');
  await checkGrant(req.ctx, b.role_id);
  const u = (await q('INSERT INTO utilisateurs (nom, email, mot_de_passe, trigramme, role_id) VALUES ($1,$2,$3,$4,$5) RETURNING id',
    [nom, email, await hash(b.mot_de_passe), await lireTrigramme(b.trigramme), b.role_id])).rows[0];
  await journaliser(req.ctx, { action: 'droits', entite: 'utilisateur', entiteId: u.id, libelle: `Création de l'utilisateur ${nom} — rôle « ${await nomRole(b.role_id)} »` });
  res.status(201).json((await q(`${USEL} WHERE u.id = $1`, [u.id])).rows[0]);
}));

adminRouter.put('/utilisateurs/:id', need('utilisateurs', 'modifier'), wrap(async (req, res) => {
  const id = req.params.id, b = req.body || {};
  const cur = (await q(`${USEL} WHERE u.id = $1`, [id])).rows[0];
  if (!cur) throw notFound();
  const nom = str(b.nom, 100), email = str(b.email, 150)?.toLowerCase();
  if (!nom || !email || !/^\S+@\S+\.\S+$/.test(email)) throw bad('Indique un nom et un email valides.');
  if ((await q('SELECT 1 FROM utilisateurs WHERE lower(email) = $1 AND id <> $2', [email, id])).rowCount) throw bad('Cet email est déjà utilisé.');
  const actif = b.actif !== false;
  if (id === req.ctx.id && !actif) throw bad('Tu ne peux pas désactiver ton propre compte.');
  await checkGrant(req.ctx, b.role_id);
  const nouveau = (await q('SELECT code FROM roles WHERE id = $1', [b.role_id])).rows[0];
  if (cur.role_code === 'gerant' && (nouveau.code !== 'gerant' || !actif) && await dernierGerant(id)) throw bad('Il doit toujours rester au moins un gérant actif.');
  if (b.mot_de_passe) { const err = checkPassword(b.mot_de_passe); if (err) throw bad(err); }
  const trigramme = (await lireTrigramme(b.trigramme, id)) || cur.trigramme;
  await tx(async (c) => {
    await c.query('UPDATE utilisateurs SET nom=$2, email=$3, actif=$4, trigramme=$5, role_id=$6 WHERE id=$1', [id, nom, email, actif, trigramme, b.role_id]);
    if (b.mot_de_passe) await c.query('UPDATE utilisateurs SET mot_de_passe=$2 WHERE id=$1', [id, await hash(b.mot_de_passe)]);
  });
  const notes = [];
  if (cur.actif !== actif) notes.push(actif ? 'compte réactivé' : 'compte désactivé');
  if (cur.role_id !== b.role_id) notes.push(`rôle « ${cur.role_libelle} » → « ${await nomRole(b.role_id)} »`);
  if (b.mot_de_passe) notes.push('mot de passe réinitialisé');
  if (notes.length) await journaliser(req.ctx, { action: 'droits', entite: 'utilisateur', entiteId: id, libelle: `Utilisateur ${cur.nom} : ${notes.join(', ')}` });
  res.json((await q(`${USEL} WHERE u.id = $1`, [id])).rows[0]);
}));

adminRouter.delete('/utilisateurs/:id', need('utilisateurs', 'supprimer'), wrap(async (req, res) => {
  const id = req.params.id;
  if (id === req.ctx.id) throw bad('Tu ne peux pas supprimer ton propre compte.');
  const cur = (await q(`${USEL} WHERE u.id = $1`, [id])).rows[0];
  if (!cur) throw notFound();
  if (cur.role_code === 'gerant' && await dernierGerant(id)) throw bad('Il doit toujours rester au moins un gérant actif.');
  try { await q('DELETE FROM utilisateurs WHERE id = $1', [id]); }
  catch (e) { if (e.code === '23503') throw bad('Cet utilisateur a saisi des opérations : désactive-le plutôt que de le supprimer.'); throw e; }
  await journaliser(req.ctx, { action: 'suppression', entite: 'utilisateur', entiteId: id, libelle: `Suppression de l'utilisateur ${cur.nom} (${cur.email})` });
  res.json({ ok: true });
}));

// ---------------- Journal d'activité ----------------
adminRouter.get('/journal', need('journal', 'voir'), wrap(async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 200, 1000);
  res.json((await q('SELECT id, date, utilisateur_nom, utilisateur_trigramme, action, entite, entite_id, libelle FROM journal_activite ORDER BY date DESC LIMIT $1', [limit])).rows);
}));

// ---------------- Paramètres de la société ----------------
const PARAMS = { raison_sociale: 150, activite: 200, adresse: 300, ville: 80, telephone: 50, email: 150, ice: 30, identifiant_fiscal: 30,
  rc: 30, patente: 30, cnss: 30, banque: 100, rib: 40, pied_document: 500 };

adminRouter.get('/parametres', wrap(async (_req, res) => res.json((await q('SELECT * FROM parametres_societe WHERE id = 1')).rows[0])));

adminRouter.put('/parametres', need('parametres', 'modifier'), wrap(async (req, res) => {
  const b = req.body || {};
  if (!str(b.raison_sociale, 150)) throw bad('Indique la raison sociale.');
  const tva = Number(b.tva_defaut ?? 20), validite = Number(b.validite_devis_j ?? 15);
  if (!(tva >= 0 && tva <= 100)) throw bad('Taux de TVA invalide.');
  if (!(Number.isInteger(validite) && validite > 0 && validite <= 365)) throw bad('Durée de validité des devis invalide.');
  const taux = Number(b.taux_horaire_atelier ?? 0), coutH = Number(b.cout_horaire_atelier ?? 0);
  if (!(taux >= 0) || !(coutH >= 0)) throw bad('Taux horaire de l\'atelier invalide.');
  const cols = Object.keys(PARAMS);
  await q(`UPDATE parametres_societe SET ${cols.map((k, i) => `${k} = $${i + 1}`).join(', ')},
           tva_defaut = $${cols.length + 1}, vente_sans_stock = $${cols.length + 2}, validite_devis_j = $${cols.length + 3},
           taux_horaire_atelier = $${cols.length + 4}, cout_horaire_atelier = $${cols.length + 5} WHERE id = 1`,
    [...cols.map((k) => str(b[k], PARAMS[k])), tva, !!b.vente_sans_stock, validite, taux, coutH]);
  await journaliser(req.ctx, { action: 'modification', entite: 'parametres', libelle: 'Paramètres de la société modifiés' });
  res.json((await q('SELECT * FROM parametres_societe WHERE id = 1')).rows[0]);
}));
