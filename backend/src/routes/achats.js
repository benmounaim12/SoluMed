import { Router } from 'express';
import { q, tx } from '../db.js';
import { wrap, bad, notFound, str, isUuid, isDate, money, round2 } from '../util.js';
import { need } from '../perms.js';
import { can } from '../perms.js';
import { journaliser } from '../audit.js';
import { pdfCommandeFournisseur } from '../pdf.js';
import { LIBELLE_TYPE, lireLignes, totaux, enregistrerLignes, ajouterJours } from '../documents.js';

export const achatsRouter = Router();
const TYPES = ['commande_fournisseur', 'reception', 'facture_fournisseur'];
const SUITE = { commande_fournisseur: ['reception', 'facture_fournisseur'], reception: ['facture_fournisseur'] };

const ASEL = `SELECT d.*, f.nom AS fournisseur_nom, f.code AS fournisseur_code, u.trigramme AS cree_par_tri, v.regle,
    CASE WHEN d.type = 'facture_fournisseur' AND d.statut = 'valide' THEN round(d.total_ttc - v.regle, 2) END AS reste
  FROM documents_achat d JOIN fournisseurs f ON f.id = d.fournisseur_id LEFT JOIN utilisateurs u ON u.id = d.cree_par
  LEFT JOIN v_factures_achat v ON v.id = d.id`;

achatsRouter.get('/achats', need('achats', 'voir'), wrap(async (req, res) => {
  const p = [], w = [];
  if (TYPES.includes(req.query.type)) { p.push(req.query.type); w.push(`d.type = $${p.length}`); }
  if (isUuid(req.query.fournisseur)) { p.push(req.query.fournisseur); w.push(`d.fournisseur_id = $${p.length}`); }
  if (['brouillon', 'valide', 'annule'].includes(req.query.statut)) { p.push(req.query.statut); w.push(`d.statut = $${p.length}`); }
  const t = str(req.query.q, 80);
  if (t) { p.push(t); w.push(`(d.numero ILIKE '%' || $${p.length} || '%' OR d.numero_fournisseur ILIKE '%' || $${p.length} || '%' OR f.nom ILIKE '%' || $${p.length} || '%')`); }
  res.json((await q(`${ASEL} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY d.date DESC, d.cree_le DESC LIMIT 500`, p)).rows);
}));

async function detail(id) {
  const d = (await q(`${ASEL} WHERE d.id = $1`, [id])).rows[0];
  if (!d) throw notFound();
  d.lignes = (await q(`SELECT l.*, a.reference, a.designation FROM lignes_achat l JOIN articles a ON a.id = l.article_id WHERE l.document_id = $1 ORDER BY l.ordre`, [id])).rows;
  d.tva = totaux(d.lignes).tva;
  d.sources = (await q(`SELECT s.id, s.type, s.numero FROM documents_achat_liens k JOIN documents_achat s ON s.id = k.source_id WHERE k.cible_id = $1`, [id])).rows;
  d.cibles = (await q(`SELECT s.id, s.type, s.numero, s.statut FROM documents_achat_liens k JOIN documents_achat s ON s.id = k.cible_id WHERE k.source_id = $1`, [id])).rows;
  d.reglements = (await q(`SELECT r.id, r.date, r.mode, r.reference, r.statut, i.montant FROM imputations i JOIN reglements r ON r.id = i.reglement_id WHERE i.document_achat_id = $1`, [id])).rows;
  return d;
}
achatsRouter.get('/achats/:id', need('achats', 'voir'), wrap(async (req, res) => { if (!isUuid(req.params.id)) throw notFound(); res.json(await detail(req.params.id)); }));

// Bon de commande à envoyer au fournisseur
achatsRouter.get('/achats/:id/pdf', need('achats', 'voir'), wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  const d = await detail(req.params.id);
  if (d.type !== 'commande_fournisseur') throw bad('Seule une commande fournisseur s\'imprime en bon de commande.');
  const buf = await pdfCommandeFournisseur(d);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${d.numero || 'brouillon-commande'}.pdf"`);
  res.send(buf);
}));

async function lireAchat(c, b) {
  if (!isUuid(b.fournisseur_id)) throw bad('Choisis un fournisseur.');
  if (!(await c.query('SELECT 1 FROM fournisseurs WHERE id = $1', [b.fournisseur_id])).rowCount) throw bad('Fournisseur introuvable.');
  const frais = money(b.frais_approche || 0);
  if (!(frais >= 0)) throw bad('Frais d\'approche invalides.');
  const lignes = await lireLignes(c, b.lignes, { prixChamp: 'prix_achat' });
  if (lignes.some((l) => !l.article_id)) throw bad('Chaque ligne d\'achat doit porter sur un article du catalogue.');
  return { date: isDate(b.date) ? b.date : new Date().toISOString().slice(0, 10), frais, lignes, t: totaux(lignes) };
}

achatsRouter.post('/achats', need('achats', 'creer'), wrap(async (req, res) => {
  const b = req.body || {};
  if (!TYPES.includes(b.type)) throw bad('Type de document invalide.');
  const id = await tx(async (c) => {
    const a = await lireAchat(c, b);
    const d = (await c.query(`INSERT INTO documents_achat (type, numero_fournisseur, date, fournisseur_id, frais_approche, total_ht, total_tva, total_ttc, notes, cree_par)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [b.type, str(b.numero_fournisseur, 60), a.date, b.fournisseur_id, a.frais, a.t.total_ht, a.t.total_tva, a.t.total_ttc, str(b.notes, 1000), req.ctx.id])).rows[0];
    await enregistrerLignes(c, 'lignes_achat', d.id, a.lignes);
    return d.id;
  });
  res.status(201).json(await detail(id));
}));

achatsRouter.put('/achats/:id', need('achats', 'modifier'), wrap(async (req, res) => {
  const b = req.body || {};
  await tx(async (c) => {
    const cur = (await c.query('SELECT statut FROM documents_achat WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!cur) throw notFound();
    if (cur.statut !== 'brouillon') throw bad('Seul un brouillon peut être modifié.');
    const a = await lireAchat(c, b);
    await c.query(`UPDATE documents_achat SET numero_fournisseur=$2, date=$3, fournisseur_id=$4, frais_approche=$5, total_ht=$6, total_tva=$7, total_ttc=$8, notes=$9 WHERE id=$1`,
      [req.params.id, str(b.numero_fournisseur, 60), a.date, b.fournisseur_id, a.frais, a.t.total_ht, a.t.total_tva, a.t.total_ttc, str(b.notes, 1000)]);
    await enregistrerLignes(c, 'lignes_achat', req.params.id, a.lignes);
  });
  res.json(await detail(req.params.id));
}));

achatsRouter.delete('/achats/:id', need('achats', 'supprimer'), wrap(async (req, res) => {
  const d = (await q('SELECT statut FROM documents_achat WHERE id = $1', [req.params.id])).rows[0];
  if (!d) throw notFound();
  if (d.statut !== 'brouillon') throw bad('Seul un brouillon peut être supprimé.');
  await q('DELETE FROM documents_achat WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
}));

// Annulation d'une commande fournisseur validée (le numéro reste pris : la numérotation ne doit pas avoir de trou)
achatsRouter.post('/achats/:id/annuler', need('achats', 'modifier'), wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  const d = (await q('SELECT type, statut, numero FROM documents_achat WHERE id = $1', [req.params.id])).rows[0];
  if (!d) throw notFound();
  if (d.type !== 'commande_fournisseur' || d.statut !== 'valide') throw bad('Seule une commande fournisseur validée peut être annulée (un brouillon se supprime).');
  const suite = (await q(`SELECT 1 FROM documents_achat_liens k JOIN documents_achat c ON c.id = k.cible_id WHERE k.source_id = $1 AND c.statut <> 'annule'`, [req.params.id])).rowCount;
  if (suite) throw bad('Cette commande a déjà une réception ou une facture : elle ne peut plus être annulée.');
  await q(`UPDATE documents_achat SET statut = 'annule', notes = concat_ws(E'\n', notes, $2::text) WHERE id = $1`, [req.params.id, str(req.body?.motif, 300) ? 'Annulée : ' + str(req.body.motif, 300) : null]);
  await journaliser(req.ctx, { action: 'annulation', entite: 'commande_fournisseur', entiteId: req.params.id, libelle: `Commande fournisseur ${d.numero} annulée` });
  res.json(await detail(req.params.id));
}));

achatsRouter.post('/achats/transformer', need('achats', 'creer'), wrap(async (req, res) => {
  const { vers } = req.body || {};
  const ids = Array.isArray(req.body?.sources) ? [...new Set(req.body.sources.filter(isUuid))] : [];
  if (!ids.length) throw bad('Choisis au moins un document.');
  const id = await tx(async (c) => {
    const src = (await c.query('SELECT * FROM documents_achat WHERE id = ANY($1) ORDER BY date', [ids])).rows;
    if (src.length !== ids.length) throw notFound();
    const type = src[0].type;
    if (src.some((s) => s.type !== type) || !(SUITE[type] || []).includes(vers)) throw bad('Transformation impossible.');
    if (src.some((s) => s.statut !== 'valide')) throw bad('Valide d\'abord le document source.');
    if (new Set(src.map((s) => s.fournisseur_id)).size > 1) throw bad('Les documents regroupés doivent concerner le même fournisseur.');
    const deja = (await c.query(`SELECT s.numero FROM documents_achat_liens k JOIN documents_achat d ON d.id = k.cible_id JOIN documents_achat s ON s.id = k.source_id
      WHERE k.source_id = ANY($1) AND d.type = $2 AND d.statut <> 'annule'`, [ids, vers])).rows[0];
    if (deja) throw bad(`${deja.numero} a déjà été transformé.`);
    const lignes = (await c.query('SELECT * FROM lignes_achat WHERE document_id = ANY($1) ORDER BY ordre', [ids])).rows.map((l, i) => ({ ...l, ordre: i }));
    const t = totaux(lignes);
    const frais = vers === 'reception' ? src.reduce((s, x) => s + Number(x.frais_approche), 0) : 0;
    const d = (await c.query(`INSERT INTO documents_achat (type, date, fournisseur_id, frais_approche, total_ht, total_tva, total_ttc, cree_par)
      VALUES ($1, current_date, $2, $3, $4, $5, $6, $7) RETURNING id`, [vers, src[0].fournisseur_id, frais, t.total_ht, t.total_tva, t.total_ttc, req.ctx.id])).rows[0];
    await enregistrerLignes(c, 'lignes_achat', d.id, lignes);
    for (const s of src) await c.query('INSERT INTO documents_achat_liens (source_id, cible_id) VALUES ($1,$2)', [s.id, d.id]);
    return d.id;
  });
  res.status(201).json(await detail(id));
}));

// Entrée en stock d'une réception : frais d'approche répartis au prorata du montant HT, coût moyen pondéré recalculé.
async function entrerStock(c, docId, lignes, frais, ctx) {
  const totalHt = lignes.reduce((s, l) => s + Number(l.total_ht), 0);
  for (const l of lignes) {
    const part = totalHt > 0 ? Number(frais) * Number(l.total_ht) / totalHt : 0;
    const cout = Math.round(((Number(l.total_ht) + part) / Number(l.quantite)) * 10000) / 10000;
    const a = (await c.query('SELECT cmup FROM articles WHERE id = $1 FOR UPDATE', [l.article_id])).rows[0];
    const stock = Math.max(0, Number((await c.query('SELECT COALESCE(sum(quantite), 0) AS s FROM mouvements_stock WHERE article_id = $1', [l.article_id])).rows[0].s));
    const cmup = (stock * Number(a.cmup) + Number(l.quantite) * cout) / (stock + Number(l.quantite));
    await c.query('UPDATE articles SET cmup = $2, prix_achat = $3 WHERE id = $1', [l.article_id, Math.round(cmup * 10000) / 10000, round2(cout)]);
    await c.query(`INSERT INTO mouvements_stock (article_id, type, quantite, cout_unitaire, document_achat_id, utilisateur_id) VALUES ($1,'reception',$2,$3,$4,$5)`,
      [l.article_id, l.quantite, cout, docId, ctx.id]);
    await c.query('UPDATE lignes_achat SET cout_revient = $2 WHERE id = $1', [l.id, cout]);
  }
}

achatsRouter.post('/achats/:id/valider', need('achats', 'valider'), wrap(async (req, res) => {
  const r = await tx(async (c) => {
    const d = (await c.query('SELECT * FROM documents_achat WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!d) throw notFound();
    if (d.statut !== 'brouillon') throw bad('Ce document est déjà validé.');
    const lignes = (await c.query('SELECT * FROM lignes_achat WHERE document_id = $1 ORDER BY ordre', [d.id])).rows;
    if (!lignes.length) throw bad('Le document n\'a aucune ligne.');
    const numero = (await c.query('SELECT prochain_numero($1, $2) AS n', [d.type, d.date])).rows[0].n;
    let echeance = null;
    if (d.type === 'reception') await entrerStock(c, d.id, lignes, d.frais_approche, req.ctx);
    if (d.type === 'facture_fournisseur') {
      if (!d.numero_fournisseur) throw bad('Indique le numéro de la facture du fournisseur.');
      const recue = (await c.query(`SELECT 1 FROM documents_achat_liens k JOIN documents_achat s ON s.id = k.source_id WHERE k.cible_id = $1 AND s.type = 'reception'`, [d.id])).rowCount;
      if (!recue) {   // facture sans réception préalable : la réception est créée et entrée en stock
        const nbr = (await c.query(`SELECT prochain_numero('reception', $1) AS n`, [d.date])).rows[0].n;
        const br = (await c.query(`INSERT INTO documents_achat (type, numero, statut, date, fournisseur_id, frais_approche, total_ht, total_tva, total_ttc, notes, cree_par, valide_le)
          VALUES ('reception', $1, 'valide', $2, $3, $4, $5, $6, $7, 'Réception créée avec la facture', $8, now()) RETURNING id`,
          [nbr, d.date, d.fournisseur_id, d.frais_approche, d.total_ht, d.total_tva, d.total_ttc, req.ctx.id])).rows[0];
        await enregistrerLignes(c, 'lignes_achat', br.id, lignes);
        await c.query('INSERT INTO documents_achat_liens (source_id, cible_id) VALUES ($1,$2)', [br.id, d.id]);
        await entrerStock(c, br.id, (await c.query('SELECT * FROM lignes_achat WHERE document_id = $1', [br.id])).rows, d.frais_approche, req.ctx);
      }
      const delai = (await c.query('SELECT delai_paiement_j FROM fournisseurs WHERE id = $1', [d.fournisseur_id])).rows[0].delai_paiement_j;
      echeance = ajouterJours(d.date, delai);
    }
    await c.query(`UPDATE documents_achat SET numero = $2, statut = 'valide', valide_le = now(), echeance = COALESCE($3, echeance) WHERE id = $1`, [d.id, numero, echeance]);
    return { id: d.id, numero, type: d.type, total: d.total_ttc };
  });
  await journaliser(req.ctx, { action: 'validation', entite: r.type, entiteId: r.id, libelle: `${LIBELLE_TYPE[r.type]} ${r.numero} validé(e) — ${Number(r.total).toFixed(2)} Dhs TTC` });
  res.json(await detail(r.id));
}));

// ---------------------------------------------------------------- Tableau de bord
achatsRouter.get('/tableau-de-bord', need('tableau_de_bord', 'voir'), wrap(async (req, res) => {
  const au = isDate(req.query.au) ? req.query.au : new Date().toISOString().slice(0, 10);
  const du = isDate(req.query.du) ? req.query.du : au.slice(0, 8) + '01';
  const marges = can(req.ctx, 'prix_achat', 'voir');
  // CA : factures (hors factures de tickets, déjà comptés), tickets, moins les avoirs
  const DOCS = `SELECT d.* FROM documents_vente d WHERE d.statut = 'valide' AND (d.type IN ('ticket','avoir')
      OR (d.type = 'facture' AND NOT EXISTS (SELECT 1 FROM documents_vente_liens k JOIN documents_vente t ON t.id = k.source_id WHERE k.cible_id = d.id AND t.type = 'ticket')))`;
  const SIGNE = `CASE d.type WHEN 'avoir' THEN -1 ELSE 1 END`;
  const ca = (await q(`SELECT COALESCE(sum(${SIGNE} * d.total_ht), 0) AS ca_ht, count(*) FILTER (WHERE d.type = 'ticket')::int AS tickets,
      COALESCE(avg(d.total_ttc) FILTER (WHERE d.type = 'ticket'), 0) AS panier, count(*) FILTER (WHERE d.type = 'facture')::int AS factures
    FROM (${DOCS}) d WHERE d.date BETWEEN $1 AND $2`, [du, au])).rows[0];
  const parActivite = Object.fromEntries((await q(`SELECT d.activite, COALESCE(sum(${SIGNE} * d.total_ht), 0) AS ca_ht FROM (${DOCS}) d WHERE d.date BETWEEN $1 AND $2 GROUP BY d.activite`, [du, au])).rows
    .map((r) => [r.activite, Number(r.ca_ht)]));
  const marge = marges ? Number((await q(`SELECT COALESCE(sum(${SIGNE} * (l.total_ht * (1 - d.remise_globale_pct / 100) - l.quantite * COALESCE(l.cout_unitaire, 0))), 0) AS m
    FROM (${DOCS}) d JOIN lignes_vente l ON l.document_id = d.id WHERE d.date BETWEEN $1 AND $2 AND l.article_id IS NOT NULL`, [du, au])).rows[0].m) : null;
  const mensuel = (await q(`SELECT to_char(m, 'YYYY-MM') AS mois, COALESCE((SELECT sum(${SIGNE} * d.total_ht) FROM (${DOCS}) d WHERE date_trunc('month', d.date) = m), 0) AS ca_ht
    FROM generate_series(date_trunc('month', $1::date) - interval '11 months', date_trunc('month', $1::date), interval '1 month') m ORDER BY m`, [au])).rows;
  const top = (await q(`SELECT a.reference, a.designation, sum(${SIGNE} * l.quantite) AS quantite, sum(${SIGNE} * l.total_ht) AS ca_ht
      ${marges ? `, sum(${SIGNE} * (l.total_ht - l.quantite * COALESCE(l.cout_unitaire, 0))) AS marge` : ''}
    FROM (${DOCS}) d JOIN lignes_vente l ON l.document_id = d.id JOIN articles a ON a.id = l.article_id
    WHERE d.date BETWEEN $1 AND $2 GROUP BY a.id ORDER BY ca_ht DESC LIMIT 10`, [du, au])).rows;
  const encours = (await q(`SELECT COALESCE(sum(total_ttc - avoirs - regle), 0) AS total,
      COALESCE(sum(total_ttc - avoirs - regle) FILTER (WHERE echeance < current_date), 0) AS echu FROM v_factures_vente`)).rows[0];
  const alertes = (await q(`SELECT a.id, a.reference, a.designation, s.quantite AS stock, a.stock_min FROM articles a JOIN v_stock s ON s.article_id = a.id
    WHERE a.actif AND s.quantite <= a.stock_min ORDER BY s.quantite <= 0 DESC, a.reference LIMIT 15`)).rows;
  const echues = (await q(`SELECT f.id, f.numero, f.echeance, c.nom AS client, round(f.total_ttc - f.avoirs - f.regle, 2) AS reste FROM v_factures_vente f JOIN clients c ON c.id = f.client_id
    WHERE f.echeance < current_date AND f.total_ttc - f.avoirs - f.regle > 0.004 ORDER BY f.echeance LIMIT 10`)).rows;
  const portefeuille = (await q(`SELECT r.id, r.mode, r.reference, r.echeance, r.montant, c.nom AS client FROM reglements r JOIN clients c ON c.id = r.client_id
    WHERE r.statut = 'en_portefeuille' AND r.sens = 'client' AND (r.echeance IS NULL OR r.echeance <= current_date + 7) ORDER BY r.echeance NULLS FIRST LIMIT 10`)).rows;
  const stock = marges ? (await q(`SELECT COALESCE(sum(s.quantite * a.cmup) FILTER (WHERE s.quantite > 0), 0) AS valeur FROM articles a JOIN v_stock s ON s.article_id = a.id`)).rows[0].valeur : null;
  const dormants = marges ? (await q(`SELECT a.reference, a.designation, s.quantite AS stock, round(s.quantite * a.cmup, 2) AS valeur FROM articles a JOIN v_stock s ON s.article_id = a.id
    WHERE s.quantite > 0 AND NOT EXISTS (SELECT 1 FROM mouvements_stock m WHERE m.article_id = a.id AND m.date > now() - interval '180 days')
    ORDER BY s.quantite * a.cmup DESC LIMIT 10`)).rows : null;
  res.json({ du, au, ca_ht: Number(ca.ca_ht), par_activite: { magasin: parActivite.magasin || 0, location: parActivite.location || 0, atelier: parActivite.atelier || 0, voyage: parActivite.voyage || 0 }, tickets: ca.tickets, factures: ca.factures, panier_moyen: round2(ca.panier), marge,
    taux_marge: marge != null && Number(ca.ca_ht) ? round2((marge / Number(ca.ca_ht)) * 100) : null,
    mensuel, top, encours: { total: Number(encours.total), echu: Number(encours.echu) }, alertes, echues, portefeuille, valeur_stock: stock, dormants });
}));
