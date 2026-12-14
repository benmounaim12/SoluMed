import { Router } from 'express';
import { passerEnBanque, retirerDeBanque } from './banque.js';
import { q, tx } from '../db.js';
import { wrap, bad, notFound, str, isUuid, isDate, money, round2 } from '../util.js';
import { need, needAny } from '../perms.js';
import { journaliser } from '../audit.js';

export const reglementsRouter = Router();
const MODES = ['especes', 'cheque', 'lcn', 'virement', 'carte'];
const LIB = { especes: 'Espèces', cheque: 'Chèque', lcn: 'LCN', virement: 'Virement', carte: 'Carte' };

const RSEL = `SELECT r.*, COALESCE(c.nom, f.nom) AS tiers_nom, COALESCE(c.code, f.code) AS tiers_code, u.trigramme, cb.nom AS compte_nom,
   COALESCE((SELECT sum(i.montant) FROM imputations i WHERE i.reglement_id = r.id), 0) AS impute,
   (SELECT string_agg(COALESCE(dv.numero, da.numero_fournisseur, da.numero), ', ') FROM imputations i
      LEFT JOIN documents_vente dv ON dv.id = i.document_vente_id LEFT JOIN documents_achat da ON da.id = i.document_achat_id WHERE i.reglement_id = r.id) AS documents
 FROM reglements r LEFT JOIN clients c ON c.id = r.client_id LEFT JOIN fournisseurs f ON f.id = r.fournisseur_id LEFT JOIN utilisateurs u ON u.id = r.cree_par LEFT JOIN comptes_bancaires cb ON cb.id = r.compte_id`;

reglementsRouter.get('/reglements', need('reglements', 'voir'), wrap(async (req, res) => {
  const p = [], w = [];
  p.push(req.query.sens === 'fournisseur' ? 'fournisseur' : 'client'); w.push(`r.sens = $${p.length}`);
  if (isUuid(req.query.tiers)) { p.push(req.query.tiers); w.push(`(r.client_id = $${p.length} OR r.fournisseur_id = $${p.length})`); }
  if (['en_portefeuille', 'encaisse', 'impaye'].includes(req.query.statut)) { p.push(req.query.statut); w.push(`r.statut = $${p.length}`); }
  if (MODES.includes(req.query.mode)) { p.push(req.query.mode); w.push(`r.mode = $${p.length}`); }
  if (isDate(req.query.du)) { p.push(req.query.du); w.push(`r.date >= $${p.length}`); }
  if (isDate(req.query.au)) { p.push(req.query.au); w.push(`r.date <= $${p.length}`); }
  const order = req.query.statut === 'en_portefeuille' ? 'r.echeance NULLS LAST, r.date' : 'r.date DESC, r.cree_le DESC';
  res.json((await q(`${RSEL} WHERE ${w.join(' AND ')} ORDER BY ${order} LIMIT 500`, p)).rows);
}));

// Factures ouvertes d'un tiers, de la plus ancienne à la plus récente
async function facturesOuvertes(c, sens, tiersId) {
  return sens === 'client'
    ? (await c.query(`SELECT id, numero, date, echeance, total_ttc, round(total_ttc - avoirs - regle, 2) AS reste FROM v_factures_vente
                      WHERE client_id = $1 AND total_ttc - avoirs - regle > 0.004 ORDER BY date, numero`, [tiersId])).rows
    : (await c.query(`SELECT id, COALESCE(numero_fournisseur, numero) AS numero, date, echeance, total_ttc, round(total_ttc - regle, 2) AS reste FROM v_factures_achat
                      WHERE fournisseur_id = $1 AND total_ttc - regle > 0.004 ORDER BY date, numero`, [tiersId])).rows;
}

reglementsRouter.get('/reglements/factures-ouvertes', needAny([['reglements', 'voir'], ['ventes', 'voir'], ['achats', 'voir']]), wrap(async (req, res) => {
  if (!isUuid(req.query.tiers)) throw bad('Tiers manquant.');
  res.json(await facturesOuvertes({ query: q }, req.query.sens === 'fournisseur' ? 'fournisseur' : 'client', req.query.tiers));
}));

// Nouveau règlement, imputé sur les factures choisies ou, à défaut, sur les plus anciennes. L'excédent reste en acompte.
reglementsRouter.post('/reglements', need('reglements', 'creer'), wrap(async (req, res) => {
  const b = req.body || {};
  const sens = b.sens === 'fournisseur' ? 'fournisseur' : 'client';
  const tiersId = sens === 'client' ? b.client_id : b.fournisseur_id;
  if (!isUuid(tiersId)) throw bad(sens === 'client' ? 'Choisis un client.' : 'Choisis un fournisseur.');
  const montant = money(b.montant);
  if (!(montant > 0)) throw bad('Montant invalide.');
  if (!MODES.includes(b.mode)) throw bad('Mode de paiement invalide.');
  const date = isDate(b.date) ? b.date : new Date().toISOString().slice(0, 10);
  const echeance = isDate(b.echeance) ? b.echeance : null;
  if (['cheque', 'lcn'].includes(b.mode) && !str(b.reference, 60)) throw bad('Indique le numéro du chèque ou de l\'effet.');
  if (b.mode === 'lcn' && !echeance) throw bad('Indique l\'échéance de la LCN.');
  const statut = ['cheque', 'lcn'].includes(b.mode) ? 'en_portefeuille' : 'encaisse';
  const r = await tx(async (c) => {
    const ouvertes = await facturesOuvertes(c, sens, tiersId);
    let imputs;
    if (Array.isArray(b.imputations) && b.imputations.length) {
      imputs = b.imputations.map((i) => ({ id: i.document_id, montant: money(i.montant) })).filter((i) => i.montant > 0);
      for (const i of imputs) {
        const f = ouvertes.find((o) => o.id === i.id);
        if (!f) throw bad('Une facture choisie n\'est pas ouverte pour ce tiers.');
        if (i.montant > Number(f.reste) + 0.001) throw bad(`Le montant imputé sur ${f.numero} dépasse son reste (${Number(f.reste).toFixed(2)} Dhs).`);
      }
      if (round2(imputs.reduce((s, i) => s + i.montant, 0)) > montant + 0.001) throw bad('Les imputations dépassent le montant du règlement.');
    } else {
      let reste = montant; imputs = [];
      for (const f of ouvertes) { if (reste <= 0.004) break; const m = round2(Math.min(reste, Number(f.reste))); imputs.push({ id: f.id, montant: m }); reste = round2(reste - m); }
    }
    const reg = (await c.query(`INSERT INTO reglements (sens, client_id, fournisseur_id, date, mode, montant, reference, banque, echeance, statut, notes, cree_par)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [sens, sens === 'client' ? tiersId : null, sens === 'fournisseur' ? tiersId : null, date, b.mode, montant, str(b.reference, 60), str(b.banque, 60), echeance, statut, str(b.notes, 500), req.ctx.id])).rows[0];
    for (const i of imputs)
      await c.query(`INSERT INTO imputations (reglement_id, ${sens === 'client' ? 'document_vente_id' : 'document_achat_id'}, montant) VALUES ($1,$2,$3)`, [reg.id, i.id, i.montant]);
    // virement, carte, espèces : sur le compte (ou la caisse) choisi tout de suite ; chèque et LCN : à leur encaissement
    if (statut === 'encaisse' && b.compte_id) await passerEnBanque(c, reg.id, b.compte_id, req.ctx);
    return reg;
  });
  const row = (await q(`${RSEL} WHERE r.id = $1`, [r.id])).rows[0];
  await journaliser(req.ctx, { action: 'reglement', entite: 'reglement', entiteId: r.id, libelle: `Règlement ${sens} ${row.tiers_nom} : ${LIB[b.mode]} ${montant.toFixed(2)} Dhs${row.documents ? ' sur ' + row.documents : ' (acompte)'}` });
  res.status(201).json(row);
}));

// Chèque ou LCN : remis et encaissé, ou revenu impayé (la facture redevient due)
reglementsRouter.post('/reglements/:id/statut', need('reglements', 'modifier'), wrap(async (req, res) => {
  const statut = req.body?.statut;
  if (!['en_portefeuille', 'encaisse', 'impaye'].includes(statut)) throw bad('Statut invalide.');
  const r = (await q(`${RSEL} WHERE r.id = $1`, [req.params.id])).rows[0];
  if (!r) throw notFound();
  await tx(async (c) => {
    await c.query('UPDATE reglements SET statut = $2 WHERE id = $1', [r.id, statut]);
    if (statut === 'encaisse' && req.body.compte_id) await passerEnBanque(c, r.id, req.body.compte_id, req.ctx, isDate(req.body.date) ? req.body.date : new Date().toISOString().slice(0, 10));
    if (statut === 'impaye') await retirerDeBanque(c, r.id, { impaye: true, ctx: req.ctx });
    if (statut === 'en_portefeuille') await retirerDeBanque(c, r.id, { ctx: req.ctx });
  });
  await journaliser(req.ctx, { action: 'reglement', entite: 'reglement', entiteId: r.id, libelle: `${LIB[r.mode]} ${r.reference || ''} de ${r.tiers_nom} (${Number(r.montant).toFixed(2)} Dhs) : ${statut.replace('_', ' ')}` });
  res.json((await q(`${RSEL} WHERE r.id = $1`, [r.id])).rows[0]);
}));

reglementsRouter.delete('/reglements/:id', need('reglements', 'supprimer'), wrap(async (req, res) => {
  const r = (await q(`${RSEL} WHERE r.id = $1`, [req.params.id])).rows[0];
  if (!r) throw notFound();
  const ticket = (await q(`SELECT 1 FROM imputations i JOIN documents_vente d ON d.id = i.document_vente_id WHERE i.reglement_id = $1 AND d.type = 'ticket'`, [r.id])).rowCount;
  if (ticket) throw bad('Ce règlement est l\'encaissement d\'un ticket : il ne se supprime pas.');
  if ((await q('SELECT 1 FROM operations_bancaires WHERE reglement_id = $1 AND rapproche AND NOT annulee', [r.id])).rowCount)
    throw bad('Ce règlement est déjà rapproché avec le relevé de la banque : il ne se supprime plus (passe-le en impayé si besoin).');
  await tx(async (c) => { await retirerDeBanque(c, r.id, { ctx: req.ctx }); await c.query('DELETE FROM reglements WHERE id = $1', [r.id]); });
  await journaliser(req.ctx, { action: 'suppression', entite: 'reglement', entiteId: r.id, libelle: `Suppression du règlement ${LIB[r.mode]} ${Number(r.montant).toFixed(2)} Dhs de ${r.tiers_nom}` });
  res.json({ ok: true });
}));

// Relevé de compte : solde de départ, mouvements de la période, solde progressif
async function releve(sens, id, du, au) {
  const lignes = sens === 'client'
    ? (await q(`SELECT date, CASE type WHEN 'facture' THEN 'Facture' ELSE 'Avoir' END AS libelle, numero AS piece,
          CASE type WHEN 'facture' THEN total_ttc ELSE 0 END AS debit, CASE type WHEN 'avoir' THEN total_ttc ELSE 0 END AS credit, valide_le AS tri
        FROM documents_vente WHERE client_id = $1 AND statut = 'valide' AND type IN ('facture','avoir')
        UNION ALL
        SELECT r.date, 'Règlement ' || r.mode || CASE WHEN r.statut = 'impaye' THEN ' (impayé)' ELSE '' END, r.reference,
          0, CASE WHEN r.statut = 'impaye' THEN 0 ELSE r.montant - COALESCE((SELECT sum(i.montant) FROM imputations i JOIN documents_vente t ON t.id = i.document_vente_id
            WHERE i.reglement_id = r.id AND t.type = 'ticket'), 0) END, r.cree_le
        FROM reglements r WHERE r.client_id = $1`, [id])).rows
    : (await q(`SELECT date, 'Facture fournisseur' AS libelle, COALESCE(numero_fournisseur, numero) AS piece, 0 AS debit, total_ttc AS credit, valide_le AS tri
        FROM documents_achat WHERE fournisseur_id = $1 AND statut = 'valide' AND type = 'facture_fournisseur'
        UNION ALL
        SELECT r.date, 'Règlement ' || r.mode || CASE WHEN r.statut = 'impaye' THEN ' (impayé)' ELSE '' END, r.reference, CASE WHEN r.statut = 'impaye' THEN 0 ELSE r.montant END, 0, r.cree_le
        FROM reglements r WHERE r.fournisseur_id = $1`, [id])).rows;
  const tous = lignes.filter((l) => Number(l.debit) || Number(l.credit) || l.libelle.includes('impayé'))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || new Date(a.tri) - new Date(b.tri));
  const signe = (l) => (sens === 'client' ? Number(l.debit) - Number(l.credit) : Number(l.credit) - Number(l.debit));
  let ouverture = 0; const periode = [];
  for (const l of tous) {
    if (du && l.date < du) { ouverture += signe(l); continue; }
    if (au && l.date > au) continue;
    periode.push(l);
  }
  let solde = round2(ouverture);
  for (const l of periode) { solde = round2(solde + signe(l)); l.solde = solde; delete l.tri; }
  return { ouverture: round2(ouverture), lignes: periode, solde };
}

reglementsRouter.get('/clients/:id/releve', need('clients', 'voir'), wrap(async (req, res) => {
  const c = (await q('SELECT id, code, nom, ice, adresse, ville FROM clients WHERE id = $1', [req.params.id])).rows[0];
  if (!c) throw notFound();
  res.json({ tiers: c, ...(await releve('client', c.id, isDate(req.query.du) ? req.query.du : null, isDate(req.query.au) ? req.query.au : null)),
    factures_ouvertes: await facturesOuvertes({ query: q }, 'client', c.id) });
}));

reglementsRouter.get('/fournisseurs/:id/releve', need('fournisseurs', 'voir'), wrap(async (req, res) => {
  const f = (await q('SELECT id, code, nom, ville FROM fournisseurs WHERE id = $1', [req.params.id])).rows[0];
  if (!f) throw notFound();
  res.json({ tiers: f, ...(await releve('fournisseur', f.id, isDate(req.query.du) ? req.query.du : null, isDate(req.query.au) ? req.query.au : null)),
    factures_ouvertes: await facturesOuvertes({ query: q }, 'fournisseur', f.id) });
}));
