// Banque et caisse — comptes, opérations (automatiques depuis les règlements encaissés, ou saisies : frais, agios, apports…),
// virements entre comptes, rapprochement avec le relevé de la banque.
import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { q, tx } from '../db.js';
import { wrap, bad, notFound, str, isUuid, isDate, money, round2 } from '../util.js';
import { need } from '../perms.js';
import { journaliser } from '../audit.js';
const dhs = (n) => `${Number(n || 0).toFixed(2)} Dhs`;
const jj = (d) => String(d || '').split('-').reverse().join('/');

export const banqueRouter = Router();

export const NATURES = {
  encaissement_client: ['credit', 'Encaissement client'], versement_especes: ['credit', 'Versement des espèces (comptoir)'], apport: ['credit', 'Apport des associés'],
  emprunt: ['credit', 'Emprunt reçu'], autre_entree: ['credit', 'Autre entrée'],
  reglement_fournisseur: ['debit', 'Règlement fournisseur'], frais_bancaires: ['debit', 'Frais bancaires (tenue de compte, commissions)'], agios: ['debit', 'Agios et intérêts'],
  salaires: ['debit', 'Salaires'], loyer: ['debit', 'Loyer'], remboursement_emprunt: ['debit', 'Remboursement d\'emprunt'], impots: ['debit', 'Impôts et taxes'], cnss: ['debit', 'CNSS'],
  autre_sortie: ['debit', 'Autre sortie'], impaye: [null, 'Chèque ou effet impayé'], virement_interne: [null, 'Virement entre comptes'],
};
const SIGNE = `CASE WHEN o.sens = 'credit' THEN o.montant ELSE -o.montant END`;

// ---------------------------------------------------------------- Comptes
async function comptes(id = null) {
  return (await q(`SELECT c.*,
      round(c.solde_initial + COALESCE(sum(${SIGNE}) FILTER (WHERE NOT o.annulee AND o.date_operation >= c.date_solde_initial), 0), 2)::float AS solde,
      round(c.solde_initial + COALESCE(sum(${SIGNE}) FILTER (WHERE NOT o.annulee AND o.rapproche AND o.date_operation >= c.date_solde_initial), 0), 2)::float AS solde_rapproche,
      count(o.id) FILTER (WHERE NOT o.annulee AND NOT o.rapproche)::int AS a_rapprocher,
      max(o.rapproche_le) AS dernier_rapprochement
    FROM comptes_bancaires c LEFT JOIN operations_bancaires o ON o.compte_id = c.id
    WHERE ($1::uuid IS NULL OR c.id = $1) GROUP BY c.id ORDER BY c.actif DESC, c.type, c.principal DESC, c.nom`, [id])).rows;
}

banqueRouter.get('/banque/comptes', need('banque', 'voir'), wrap(async (_req, res) => res.json(await comptes())));
// Liste courte pour choisir le compte d'un règlement (droit « échéances : valider » suffit)
banqueRouter.get('/banque/comptes/choix', wrap(async (_req, res) => {
  res.json((await q('SELECT id, type, nom, banque, principal FROM comptes_bancaires WHERE actif ORDER BY principal DESC, type, nom')).rows);
}));

function lireCompte(b) {
  const nom = str(b.nom, 120); if (!nom) throw bad('Indiquez le nom du compte (ex. Attijariwafa — compte courant).');
  const rib = str(b.rib, 40)?.replace(/\s/g, '') || null;
  if (rib && !/^\d{24}$/.test(rib)) throw bad('Le RIB compte 24 chiffres.');
  const solde = b.solde_initial === '' || b.solde_initial == null ? 0 : money(b.solde_initial);
  if (!Number.isFinite(solde)) throw bad('Solde initial invalide.');
  const date = isDate(b.date_solde_initial) ? b.date_solde_initial : new Date().toISOString().slice(0, 10);
  return { type: b.type === 'caisse' ? 'caisse' : 'banque', nom, banque: str(b.banque, 80), agence: str(b.agence, 80), rib, solde_initial: solde, date_solde_initial: date,
    principal: b.principal === true, actif: b.actif !== false };
}
banqueRouter.post('/banque/comptes', need('banque', 'creer'), wrap(async (req, res) => {
  const c = lireCompte(req.body || {});
  const id = await tx(async (cl) => {
    if (c.principal) await cl.query('UPDATE comptes_bancaires SET principal = false WHERE principal');
    const cols = Object.keys(c);
    return (await cl.query(`INSERT INTO comptes_bancaires (${cols.join(', ')}) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING id`, Object.values(c))).rows[0].id;
  });
  await journaliser(req.ctx, { action: 'creation', entite: 'compte_bancaire', entiteId: id, libelle: `Compte ${c.nom} ouvert (solde initial ${dhs(c.solde_initial)} au ${jj(c.date_solde_initial)})` });
  res.status(201).json((await comptes(id))[0]);
}));
banqueRouter.put('/banque/comptes/:id', need('banque', 'modifier'), wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  const c = lireCompte(req.body || {});
  await tx(async (cl) => {
    if (c.principal) await cl.query('UPDATE comptes_bancaires SET principal = false WHERE principal AND id <> $1', [req.params.id]);
    const r = await cl.query(`UPDATE comptes_bancaires SET ${Object.keys(c).map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [req.params.id, ...Object.values(c)]);
    if (!r.rowCount) throw notFound();
  });
  res.json((await comptes(req.params.id))[0]);
}));

// ---------------------------------------------------------------- Opérations
banqueRouter.get('/banque/operations', need('banque', 'voir'), wrap(async (req, res) => {
  if (!isUuid(req.query.compte)) throw bad('Choisissez un compte.');
  const cpt = (await comptes(req.query.compte))[0];
  if (!cpt) throw notFound();
  const du = isDate(req.query.du) ? req.query.du : null, au = isDate(req.query.au) ? req.query.au : null;
  const p = [cpt.id, du, au], w = ['o.compte_id = $1', '($2::date IS NULL OR o.date_operation >= $2)', '($3::date IS NULL OR o.date_operation <= $3)'];
  if (req.query.rapproche === '0') w.push('NOT o.rapproche AND NOT o.annulee');
  if (req.query.rapproche === '1') w.push('o.rapproche');
  if (req.query.annulees !== '1') w.push('NOT o.annulee');
  const t = str(req.query.q, 80);
  if (t) { p.push(t); w.push(`(o.libelle ILIKE '%' || $${p.length} || '%' OR o.reference ILIKE '%' || $${p.length} || '%' OR o.tiers ILIKE '%' || $${p.length} || '%')`); }
  // Solde au début de la période, puis solde courant ligne à ligne
  const avant = du ? Number((await q(`SELECT COALESCE(sum(${SIGNE}), 0) AS s FROM operations_bancaires o WHERE o.compte_id = $1 AND NOT o.annulee
      AND o.date_operation >= $2 AND o.date_operation < $3`, [cpt.id, cpt.date_solde_initial, du])).rows[0].s) : 0;
  const rows = (await q(`SELECT o.*, cl.nom AS client_nom, f.nom AS fournisseur_nom, u.nom AS auteur_nom,
      (SELECT c2.nom FROM operations_bancaires o2 JOIN comptes_bancaires c2 ON c2.id = o2.compte_id WHERE o2.virement_id = o.virement_id AND o2.id <> o.id) AS compte_lie
    FROM operations_bancaires o LEFT JOIN clients cl ON cl.id = o.client_id LEFT JOIN fournisseurs f ON f.id = o.fournisseur_id
    LEFT JOIN utilisateurs u ON u.id = o.cree_par
    WHERE ${w.join(' AND ')} ORDER BY o.date_operation, o.cree_le LIMIT 3000`, p)).rows;
  let solde = round2(Number(cpt.solde_initial) + avant);
  const ouverture = solde;
  for (const o of rows) { if (!o.annulee && o.date_operation >= cpt.date_solde_initial) solde = round2(solde + (o.sens === 'credit' ? 1 : -1) * Number(o.montant)); o.solde = solde; }
  const entrees = round2(rows.filter((o) => !o.annulee && o.sens === 'credit').reduce((s, o) => s + Number(o.montant), 0));
  const sorties = round2(rows.filter((o) => !o.annulee && o.sens === 'debit').reduce((s, o) => s + Number(o.montant), 0));
  const filtre = req.query.rapproche || t;
  res.json({ compte: cpt, operations: rows, ouverture: filtre ? null : ouverture, entrees, sorties, cloture: filtre ? null : solde });
}));

function lireOperation(b) {
  if (!isUuid(b.compte_id)) throw bad('Choisissez le compte.');
  if (!NATURES[b.nature]) throw bad('Nature d\'opération invalide.');
  const montant = money(b.montant);
  if (!(montant > 0)) throw bad('Montant invalide.');
  if (!isDate(b.date_operation)) throw bad('Date invalide.');
  const sens = NATURES[b.nature][0] || (['credit', 'debit'].includes(b.sens) ? b.sens : null);
  if (!sens && b.nature !== 'virement_interne') throw bad('Indiquez s\'il s\'agit d\'une entrée ou d\'une sortie.');
  const opt = (k) => (b[k] ? (isUuid(b[k]) ? b[k] : (() => { throw bad('Identifiant invalide.'); })()) : null);
  return { compte_id: b.compte_id, date_operation: b.date_operation, date_valeur: isDate(b.date_valeur) ? b.date_valeur : null, sens, montant, nature: b.nature,
    libelle: str(b.libelle, 200) || NATURES[b.nature][1], mode: str(b.mode, 30), reference: str(b.reference, 60), tiers: str(b.tiers, 200),
    client_id: opt('client_id'), fournisseur_id: opt('fournisseur_id') };
}

// Saisie : frais bancaires, agios, apport, emprunt, impôts… ; virement entre comptes (deux opérations liées)
banqueRouter.post('/banque/operations', need('banque', 'creer'), wrap(async (req, res) => {
  const b = req.body || {};
  const o = lireOperation(b);
  const ids = await tx(async (cl) => {
    const src = (await cl.query('SELECT * FROM comptes_bancaires WHERE id = $1 AND actif', [o.compte_id])).rows[0];
    if (!src) throw bad('Compte introuvable.');
    if (o.nature === 'virement_interne') {
      if (!isUuid(b.compte_destination_id) || b.compte_destination_id === o.compte_id) throw bad('Choisissez le compte qui reçoit le virement.');
      const dst = (await cl.query('SELECT * FROM comptes_bancaires WHERE id = $1 AND actif', [b.compte_destination_id])).rows[0];
      if (!dst) throw bad('Compte destinataire introuvable.');
      const v = randomUUID();
      const lib = o.libelle !== NATURES.virement_interne[1] ? o.libelle : null;
      const ins = async (compte, sens, libelle) => (await cl.query(`INSERT INTO operations_bancaires (compte_id, date_operation, date_valeur, sens, montant, nature, libelle, mode, reference, virement_id, cree_par)
        VALUES ($1,$2,$3,$4,$5,'virement_interne',$6,$7,$8,$9,$10) RETURNING id`, [compte, o.date_operation, o.date_valeur, sens, o.montant, libelle, o.mode, o.reference, v, req.ctx.id])).rows[0].id;
      return [await ins(src.id, 'debit', lib || `Virement vers ${dst.nom}`), await ins(dst.id, 'credit', lib || `Virement de ${src.nom}`)];
    }
    const cols = Object.keys(o);
    return [(await cl.query(`INSERT INTO operations_bancaires (${cols.join(', ')}, cree_par) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(',')}, $${cols.length + 1}) RETURNING id`,
      [...Object.values(o), req.ctx.id])).rows[0].id];
  });
  await journaliser(req.ctx, { action: 'creation', entite: 'operation_bancaire', entiteId: ids[0], libelle: `${NATURES[o.nature][1]} : ${o.libelle} ${dhs(o.montant)} le ${jj(o.date_operation)}` });
  res.status(201).json({ ids });
}));

async function operationModifiable(cl, id) {
  if (!isUuid(id)) throw notFound();
  const o = (await cl.query('SELECT * FROM operations_bancaires WHERE id = $1 FOR UPDATE', [id])).rows[0];
  if (!o || o.annulee) throw notFound();
  if (o.reglement_id) throw bad('Cette opération vient d\'un règlement : modifiez-le ou supprimez-le depuis les règlements.');
  if (o.rapproche) throw bad('Opération rapprochée avec le relevé : retirez d\'abord le rapprochement.');
  return o;
}
banqueRouter.put('/banque/operations/:id', need('banque', 'modifier'), wrap(async (req, res) => {
  await tx(async (cl) => {
    const cur = await operationModifiable(cl, req.params.id);
    if (cur.virement_id) {   // virement : date, montant, libellé et référence sur les deux jambes
      const b = req.body || {}; const montant = money(b.montant);
      if (!(montant > 0) || !isDate(b.date_operation)) throw bad('Montant ou date invalide.');
      await cl.query('UPDATE operations_bancaires SET date_operation = $2, montant = $3, reference = $4 WHERE virement_id = $1', [cur.virement_id, b.date_operation, montant, str(b.reference, 60)]);
      return;
    }
    const o = lireOperation({ ...req.body, compte_id: cur.compte_id });
    if (o.nature === 'virement_interne') throw bad('Un virement entre comptes se saisit comme nouvelle opération.');
    await cl.query(`UPDATE operations_bancaires SET ${Object.keys(o).map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [cur.id, ...Object.values(o)]);
  });
  res.json({ ok: true });
}));
banqueRouter.delete('/banque/operations/:id', need('banque', 'supprimer'), wrap(async (req, res) => {
  const cur = await tx(async (cl) => {
    const o = await operationModifiable(cl, req.params.id);
    await cl.query(`UPDATE operations_bancaires SET annulee = true WHERE id = $1 OR (virement_id IS NOT NULL AND virement_id = $2)`, [o.id, o.virement_id]);
    return o;
  });
  await journaliser(req.ctx, { action: 'suppression', entite: 'operation_bancaire', entiteId: cur.id, libelle: `Opération annulée : ${cur.libelle} ${dhs(cur.montant)} du ${jj(cur.date_operation)}` });
  res.json({ ok: true });
}));

// Rapprochement : opérations cochées comme vues sur le relevé (ou décochées)
banqueRouter.post('/banque/rapprocher', need('banque', 'valider'), wrap(async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter(isUuid) : [];
  if (!ids.length) throw bad('Cochez au moins une opération.');
  const oui = req.body.rapproche !== false;
  const date = isDate(req.body.date) ? req.body.date : new Date().toISOString().slice(0, 10);
  const r = await q(`UPDATE operations_bancaires SET rapproche = $2, rapproche_le = CASE WHEN $2 THEN $3::date END, releve = CASE WHEN $2 THEN $4 END
    WHERE id = ANY($1) AND NOT annulee`, [ids, oui, date, str(req.body.releve, 60)]);
  await journaliser(req.ctx, { action: 'validation', entite: 'operation_bancaire', libelle: `${r.rowCount} opération(s) ${oui ? 'rapprochée(s) avec le relevé' : 'retirée(s) du rapprochement'}${req.body.releve ? ' — ' + str(req.body.releve, 60) : ''}` });
  res.json({ ok: true, n: r.rowCount });
}));

banqueRouter.get('/banque/natures', need('banque', 'voir'), wrap(async (_req, res) => {
  res.json(Object.entries(NATURES).map(([code, [sens, libelle]]) => ({ code, sens, libelle })));
}));

// ---------------------------------------------------------------- Lien avec les règlements
// Règlement encaissé (virement, carte, espèces, chèque ou LCN remis) : une opération sur le compte choisi.
export async function passerEnBanque(c, reglementId, compteId, ctx, date = null) {
  if (!compteId) return;
  if (!isUuid(compteId)) throw bad('Compte invalide.');
  const cpt = (await c.query('SELECT id FROM comptes_bancaires WHERE id = $1 AND actif', [compteId])).rows[0];
  if (!cpt) throw bad('Compte bancaire introuvable.');
  const r = (await c.query(`SELECT r.*, COALESCE(cl.nom, f.nom) AS tiers FROM reglements r LEFT JOIN clients cl ON cl.id = r.client_id LEFT JOIN fournisseurs f ON f.id = r.fournisseur_id WHERE r.id = $1`, [reglementId])).rows[0];
  const deja = (await c.query(`SELECT 1 FROM operations_bancaires WHERE reglement_id = $1 AND NOT annulee AND nature IN ('encaissement_client', 'reglement_fournisseur')`, [reglementId])).rows[0];
  if (deja) return;
  const client = r.sens === 'client';
  const MODE = { especes: 'espèces', cheque: 'chèque', lcn: 'LCN', virement: 'virement', carte: 'carte' };
  await c.query(`INSERT INTO operations_bancaires (compte_id, date_operation, sens, montant, nature, libelle, mode, reference, tiers, client_id, fournisseur_id, reglement_id, cree_par)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [compteId, date || (r.mode === 'lcn' && r.echeance ? r.echeance : r.date), client ? 'credit' : 'debit', r.montant, client ? 'encaissement_client' : 'reglement_fournisseur',
      `${client ? 'Règlement' : 'Paiement'} ${MODE[r.mode]}${r.reference ? ' n° ' + r.reference : ''} — ${r.tiers}`, MODE[r.mode], r.reference, r.tiers,
      r.client_id, r.fournisseur_id, r.id, ctx.id]);
  await c.query('UPDATE reglements SET compte_id = $2 WHERE id = $1', [reglementId, compteId]);
}
// Retour arrière : opération annulée (si pas encore vue sur le relevé) ; chèque impayé après remise : écriture inverse
export async function retirerDeBanque(c, reglementId, { impaye = false, ctx } = {}) {
  const ops = (await c.query(`SELECT * FROM operations_bancaires WHERE reglement_id = $1 AND NOT annulee AND nature IN ('encaissement_client', 'reglement_fournisseur')`, [reglementId])).rows;
  for (const o of ops) {
    if (impaye || o.rapproche) {
      await c.query(`INSERT INTO operations_bancaires (compte_id, date_operation, sens, montant, nature, libelle, mode, reference, tiers, client_id, fournisseur_id, reglement_id, cree_par)
        VALUES ($1, current_date, $2, $3, 'impaye', $4, $5, $6, $7, $8, $9, $10, $11)`,
        [o.compte_id, o.sens === 'credit' ? 'debit' : 'credit', o.montant, `Impayé : ${o.libelle}`, o.mode, o.reference, o.tiers, o.client_id, o.fournisseur_id, reglementId, ctx.id]);
    } else await c.query('UPDATE operations_bancaires SET annulee = true WHERE id = $1', [o.id]);
  }
}
