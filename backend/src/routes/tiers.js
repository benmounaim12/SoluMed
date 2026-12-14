import { Router } from 'express';
import { q } from '../db.js';
import { wrap, bad, notFound, str, money } from '../util.js';
import { need } from '../perms.js';
import { journaliser } from '../audit.js';

export const tiersRouter = Router();

// Code automatique : CL00001, FR00001…
async function prochainCode(table, prefixe) {
  const r = (await q(`SELECT COALESCE(max(substring(code FROM '^${prefixe}(\\d+)$')::int), 0) + 1 AS n FROM ${table}`)).rows[0];
  return prefixe + String(r.n).padStart(5, '0');
}
const ICE = (v) => { const s = str(v, 20); if (s && !/^\d{15}$/.test(s)) throw bad('L\'ICE doit comporter 15 chiffres.'); return s; };

// ---------------------------------------------------------------- Clients
// Solde = factures validées − avoirs validés − règlements reçus (les tickets sont payés au comptoir).
const CSEL = `SELECT c.*,
   COALESCE((SELECT sum(CASE d.type WHEN 'facture' THEN d.total_ttc ELSE -d.total_ttc END) FROM documents_vente d
             WHERE d.client_id = c.id AND d.statut = 'valide' AND d.type IN ('facture','avoir')), 0)
 - COALESCE((SELECT sum(r.montant) FROM reglements r WHERE r.client_id = c.id AND r.statut <> 'impaye'), 0)
 + COALESCE((SELECT sum(i.montant) FROM imputations i JOIN reglements r ON r.id = i.reglement_id JOIN documents_vente t ON t.id = i.document_vente_id
             WHERE r.client_id = c.id AND r.statut <> 'impaye' AND t.type = 'ticket'), 0) AS solde
 FROM clients c`;

function lireClient(b) {
  const c = {
    type: ['professionnel', 'particulier', 'comptoir'].includes(b?.type) ? b.type : 'professionnel',
    nom: str(b?.nom, 150), ice: ICE(b?.ice), adresse: str(b?.adresse, 300), ville: str(b?.ville, 80), telephone: str(b?.telephone, 50),
    email: str(b?.email, 150), remise_defaut: Number(b?.remise_defaut || 0),
    plafond_credit: b?.plafond_credit === '' || b?.plafond_credit == null ? null : money(b.plafond_credit),
    delai_paiement_j: Number(b?.delai_paiement_j || 0), notes: str(b?.notes, 1000), actif: b?.actif !== false,
  };
  if (!c.nom) throw bad('Indique le nom ou la raison sociale.');
  if (!(c.remise_defaut >= 0 && c.remise_defaut <= 100)) throw bad('Remise invalide.');
  if (c.plafond_credit !== null && !(c.plafond_credit >= 0)) throw bad('Plafond de crédit invalide.');
  if (!(Number.isInteger(c.delai_paiement_j) && c.delai_paiement_j >= 0)) throw bad('Délai de paiement invalide.');
  return c;
}
const CCOLS = ['type', 'nom', 'ice', 'adresse', 'ville', 'telephone', 'email', 'remise_defaut', 'plafond_credit', 'delai_paiement_j', 'notes', 'actif'];

tiersRouter.get('/clients', need('clients', 'voir'), wrap(async (req, res) => {
  const t = str(req.query.q, 100);
  res.json((await q(`${CSEL} WHERE ($1::text IS NULL OR c.nom ILIKE '%' || $1 || '%' OR c.code ILIKE $1 || '%' OR c.telephone LIKE '%' || $1 || '%' OR c.ice = $1)
    AND (c.actif OR $2) ORDER BY c.type = 'comptoir' DESC, c.nom LIMIT 500`, [t, req.query.inactifs === '1'])).rows);
}));
tiersRouter.get('/clients/:id', need('clients', 'voir'), wrap(async (req, res) => {
  const c = (await q(`${CSEL} WHERE c.id = $1`, [req.params.id])).rows[0]; if (!c) throw notFound(); res.json(c);
}));
tiersRouter.post('/clients', need('clients', 'creer'), wrap(async (req, res) => {
  const c = lireClient(req.body), code = await prochainCode('clients', 'CL');
  const r = (await q(`INSERT INTO clients (code, ${CCOLS.join(', ')}) VALUES ($1, ${CCOLS.map((_, i) => '$' + (i + 2)).join(', ')}) RETURNING id`,
    [code, ...CCOLS.map((k) => c[k])])).rows[0];
  await journaliser(req.ctx, { action: 'creation', entite: 'client', entiteId: r.id, libelle: `Client ${code} — ${c.nom}` });
  res.status(201).json((await q(`${CSEL} WHERE c.id = $1`, [r.id])).rows[0]);
}));
tiersRouter.put('/clients/:id', need('clients', 'modifier'), wrap(async (req, res) => {
  const cur = (await q('SELECT type FROM clients WHERE id = $1', [req.params.id])).rows[0]; if (!cur) throw notFound();
  const c = lireClient(req.body);
  if (cur.type === 'comptoir') { c.type = 'comptoir'; c.actif = true; }      // le client comptoir reste en place
  await q(`UPDATE clients SET ${CCOLS.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [req.params.id, ...CCOLS.map((k) => c[k])]);
  await journaliser(req.ctx, { action: 'modification', entite: 'client', entiteId: req.params.id, libelle: `Client ${c.nom} modifié` });
  res.json((await q(`${CSEL} WHERE c.id = $1`, [req.params.id])).rows[0]);
}));
tiersRouter.delete('/clients/:id', need('clients', 'supprimer'), wrap(async (req, res) => {
  const c = (await q('SELECT nom, type FROM clients WHERE id = $1', [req.params.id])).rows[0]; if (!c) throw notFound();
  if (c.type === 'comptoir') throw bad('Le client comptoir ne peut pas être supprimé.');
  try { await q('DELETE FROM clients WHERE id = $1', [req.params.id]); }
  catch (e) { if (e.code === '23503') throw bad('Ce client a des documents : désactive-le plutôt que de le supprimer.'); throw e; }
  await journaliser(req.ctx, { action: 'suppression', entite: 'client', entiteId: req.params.id, libelle: `Suppression du client ${c.nom}` });
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- Fournisseurs
const FCOLS = ['nom', 'ice', 'adresse', 'ville', 'pays', 'telephone', 'email', 'delai_paiement_j', 'notes', 'actif'];
function lireFournisseur(b) {
  const f = { nom: str(b?.nom, 150), ice: str(b?.ice, 30), adresse: str(b?.adresse, 300), ville: str(b?.ville, 80), pays: str(b?.pays, 60) || 'Maroc',
    telephone: str(b?.telephone, 50), email: str(b?.email, 150), delai_paiement_j: Number(b?.delai_paiement_j || 0), notes: str(b?.notes, 1000), actif: b?.actif !== false };
  if (!f.nom) throw bad('Indique la raison sociale.');
  if (!(Number.isInteger(f.delai_paiement_j) && f.delai_paiement_j >= 0)) throw bad('Délai de paiement invalide.');
  return f;
}
tiersRouter.get('/fournisseurs', need('fournisseurs', 'voir'), wrap(async (req, res) => {
  const t = str(req.query.q, 100);
  res.json((await q(`SELECT f.*, COALESCE((SELECT sum(total_ttc) FROM documents_achat d WHERE d.fournisseur_id = f.id AND d.type = 'facture_fournisseur' AND d.statut = 'valide'), 0)
      - COALESCE((SELECT sum(montant) FROM reglements r WHERE r.fournisseur_id = f.id AND r.statut <> 'impaye'), 0) AS solde FROM fournisseurs f WHERE ($1::text IS NULL OR f.nom ILIKE '%' || $1 || '%' OR f.code ILIKE $1 || '%') AND (f.actif OR $2) ORDER BY f.nom LIMIT 500`,
    [t, req.query.inactifs === '1'])).rows);
}));
tiersRouter.post('/fournisseurs', need('fournisseurs', 'creer'), wrap(async (req, res) => {
  const f = lireFournisseur(req.body), code = await prochainCode('fournisseurs', 'FR');
  const r = (await q(`INSERT INTO fournisseurs (code, ${FCOLS.join(', ')}) VALUES ($1, ${FCOLS.map((_, i) => '$' + (i + 2)).join(', ')}) RETURNING *`,
    [code, ...FCOLS.map((k) => f[k])])).rows[0];
  await journaliser(req.ctx, { action: 'creation', entite: 'fournisseur', entiteId: r.id, libelle: `Fournisseur ${code} — ${f.nom}` });
  res.status(201).json(r);
}));
tiersRouter.put('/fournisseurs/:id', need('fournisseurs', 'modifier'), wrap(async (req, res) => {
  const f = lireFournisseur(req.body);
  const r = (await q(`UPDATE fournisseurs SET ${FCOLS.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`, [req.params.id, ...FCOLS.map((k) => f[k])])).rows[0];
  if (!r) throw notFound();
  await journaliser(req.ctx, { action: 'modification', entite: 'fournisseur', entiteId: r.id, libelle: `Fournisseur ${f.nom} modifié` });
  res.json(r);
}));
tiersRouter.delete('/fournisseurs/:id', need('fournisseurs', 'supprimer'), wrap(async (req, res) => {
  const f = (await q('SELECT nom FROM fournisseurs WHERE id = $1', [req.params.id])).rows[0]; if (!f) throw notFound();
  try { await q('DELETE FROM fournisseurs WHERE id = $1', [req.params.id]); }
  catch (e) { if (e.code === '23503') throw bad('Ce fournisseur a des documents : désactive-le plutôt que de le supprimer.'); throw e; }
  await journaliser(req.ctx, { action: 'suppression', entite: 'fournisseur', entiteId: req.params.id, libelle: `Suppression du fournisseur ${f.nom}` });
  res.json({ ok: true });
}));
