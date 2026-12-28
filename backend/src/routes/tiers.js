import { Router } from 'express';
import { q } from '../db.js';
import { wrap, bad, notFound, str, money, isUuid, isDate } from '../util.js';
import { need, can } from '../perms.js';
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
// Fiche fournisseur : coordonnées, solde, et ce qui le concerne sur la période — chargements à la carrière (voyages),
// achats (bons de commande, factures), règlements, dépenses payées en caisse ou par un chauffeur. Chaque bloc suit les droits du compte.
tiersRouter.get('/fournisseurs/:id/fiche', need('fournisseurs', 'voir'), wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  const du = isDate(req.query.du) ? req.query.du : null, au = isDate(req.query.au) ? req.query.au : null;
  const f = (await q(`SELECT f.*, COALESCE((SELECT sum(total_ttc) FROM documents_achat d WHERE d.fournisseur_id = f.id AND d.type = 'facture_fournisseur' AND d.statut = 'valide'), 0)
      - COALESCE((SELECT sum(montant) FROM reglements r WHERE r.fournisseur_id = f.id AND r.statut <> 'impaye'), 0) AS solde FROM fournisseurs f WHERE f.id = $1`, [req.params.id])).rows[0];
  if (!f) throw notFound();
  const ctx = req.ctx, couts = can(ctx, 'prix_achat', 'voir'), P = [f.id, du, au];
  const DANS = (col) => `($2::date IS NULL OR ${col} >= $2) AND ($3::date IS NULL OR ${col} <= $3)`;
  const out = { fournisseur: f, du, au, couts };
  out.materiaux = (await q(`SELECT id, code, libelle, unite, actif, ${couts ? 'prix_achat_m3::float' : 'NULL::float'} AS prix_achat FROM materiaux WHERE carriere_id = $1 ORDER BY lower(libelle)`, [f.id])).rows;
  if (can(ctx, 'voyages', 'voir')) {
    out.voyages = (await q(`SELECT v.id, v.numero, v.date, v.statut, v.mode, v.quantite::float, v.volume_m3::float, v.poids_t::float, v.bon_carriere, v.chantier,
        m.libelle AS materiau_libelle, m.unite AS materiau_unite, cl.nom AS client_nom, ca.immatriculation AS camion_immat, ch.nom AS chauffeur_nom
        ${couts ? ', v.cout_materiau::float' : ''}
      FROM voyages v JOIN materiaux m ON m.id = v.materiau_id JOIN clients cl ON cl.id = v.client_id LEFT JOIN camions ca ON ca.id = v.camion_id LEFT JOIN chauffeurs ch ON ch.id = v.chauffeur_id
      WHERE v.carriere_id = $1 AND v.statut <> 'annule' AND ${DANS('v.date')} ORDER BY v.date DESC, v.cree_le DESC LIMIT 500`, P)).rows;
    out.par_materiau = (await q(`SELECT m.libelle, m.unite, count(*)::int AS voyages, COALESCE(sum(v.volume_m3), 0)::float AS m3, COALESCE(sum(v.poids_t), 0)::float AS tonnes
        ${couts ? ', COALESCE(sum(v.cout_materiau), 0)::float AS montant' : ''}
      FROM voyages v JOIN materiaux m ON m.id = v.materiau_id WHERE v.carriere_id = $1 AND v.statut <> 'annule' AND ${DANS('v.date')} GROUP BY m.libelle, m.unite ORDER BY 3 DESC`, P)).rows;
  }
  if (can(ctx, 'achats', 'voir')) {
    out.achats = (await q(`SELECT d.id, d.type, d.numero, d.numero_fournisseur, d.date, d.statut, d.total_ttc::float, d.total_ht::float,
        CASE WHEN d.type = 'facture_fournisseur' AND d.statut = 'valide' THEN round(d.total_ttc - COALESCE(v.regle, 0), 2)::float END AS reste
      FROM documents_achat d LEFT JOIN v_factures_achat v ON v.id = d.id WHERE d.fournisseur_id = $1 AND ${DANS('d.date')} ORDER BY d.date DESC, d.cree_le DESC LIMIT 300`, P)).rows;
  }
  if (can(ctx, 'reglements', 'voir')) {
    out.reglements = (await q(`SELECT id, date, mode, reference, statut, montant::float FROM reglements WHERE fournisseur_id = $1 AND ${DANS('date')} ORDER BY date DESC LIMIT 300`, P)).rows;
  }
  if (can(ctx, 'caisse', 'voir')) {
    out.caisse = (await q(`SELECT * FROM (
        SELECT e.id, 'caisse' AS source, e.date_ecriture AS date, e.libelle, e.montant::float, e.reference, m.libelle AS materiau, e.quantite::float, m.unite, NULL::text AS chauffeur
        FROM caisse_ecritures e LEFT JOIN materiaux m ON m.id = e.materiau_id WHERE e.fournisseur_id = $1 AND e.sens = 'depense' AND ${DANS('e.date_ecriture')}
        UNION ALL
        SELECT d.id, 'chauffeur', d.date_depense, d.libelle, d.montant::float, d.reference, m.libelle, d.quantite::float, m.unite, ch.nom
        FROM fonds_chauffeur_depenses d LEFT JOIN materiaux m ON m.id = d.materiau_id JOIN chauffeurs ch ON ch.id = d.chauffeur_id WHERE d.fournisseur_id = $1 AND ${DANS('d.date_depense')}
      ) x ORDER BY date DESC LIMIT 300`, P)).rows;
  }
  const somme = (l, k) => Math.round((l || []).reduce((t, x) => t + (Number(x[k]) || 0), 0) * 100) / 100;
  out.resume = {
    voyages: out.voyages?.length ?? null, m3: out.par_materiau ? somme(out.par_materiau, 'm3') : null, tonnes: out.par_materiau ? somme(out.par_materiau, 'tonnes') : null,
    cout_voyages: couts && out.par_materiau ? somme(out.par_materiau, 'montant') : null,
    factures: out.achats ? somme(out.achats.filter((d) => d.type === 'facture_fournisseur' && d.statut === 'valide'), 'total_ttc') : null,
    reste_factures: out.achats ? somme(out.achats, 'reste') : null,
    regle: out.reglements ? somme(out.reglements.filter((r) => r.statut !== 'impaye'), 'montant') : null,
    paye_comptant: out.caisse ? somme(out.caisse, 'montant') : null,
  };
  res.json(out);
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
