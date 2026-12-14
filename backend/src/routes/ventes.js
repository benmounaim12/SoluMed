import { Router } from 'express';
import { q, tx } from '../db.js';
import { wrap, bad, notFound, forbidden, str, isUuid, isDate, round2, HttpError } from '../util.js';
import { need, needAny, can } from '../perms.js';
import { journaliser } from '../audit.js';
import { TYPES_VENTE, TRANSFORMATIONS, LIBELLE_TYPE, lireLignes, totaux, enregistrerLignes, controlerPrix, sortirStock, soldeClient, ajouterJours } from '../documents.js';
import { pdfVente } from '../pdf.js';

export const ventesRouter = Router();
const lecture = needAny([['ventes', 'voir'], ['comptoir', 'voir']]);

const DSEL = `SELECT d.*, c.nom AS client_nom, c.code AS client_code, c.type AS client_type, o.numero AS origine_numero, o.type AS origine_type,
    uc.trigramme AS cree_par_tri, uv.trigramme AS valide_par_tri,
    f.avoirs, f.regle, CASE WHEN d.type = 'facture' AND d.statut = 'valide' THEN round(d.total_ttc - f.avoirs - f.regle, 2) END AS reste
  FROM documents_vente d JOIN clients c ON c.id = d.client_id LEFT JOIN documents_vente o ON o.id = d.document_origine_id
  LEFT JOIN utilisateurs uc ON uc.id = d.cree_par LEFT JOIN utilisateurs uv ON uv.id = d.valide_par
  LEFT JOIN v_factures_vente f ON f.id = d.id`;

ventesRouter.get('/ventes', lecture, wrap(async (req, res) => {
  const p = [], w = [];
  if (TYPES_VENTE.includes(req.query.type)) { p.push(req.query.type); w.push(`d.type = $${p.length}`); }
  if (['brouillon', 'valide', 'annule'].includes(req.query.statut)) { p.push(req.query.statut); w.push(`d.statut = $${p.length}`); }
  if (isUuid(req.query.client)) { p.push(req.query.client); w.push(`d.client_id = $${p.length}`); }
  if (['magasin', 'location', 'atelier', 'voyage'].includes(req.query.activite)) { p.push(req.query.activite); w.push(`d.activite = $${p.length}`); }
  if (isDate(req.query.du)) { p.push(req.query.du); w.push(`d.date >= $${p.length}`); }
  if (isDate(req.query.au)) { p.push(req.query.au); w.push(`d.date <= $${p.length}`); }
  if (req.query.impayees === '1') w.push(`d.type = 'facture' AND d.statut = 'valide' AND d.total_ttc - f.avoirs - f.regle > 0.004`);
  const t = str(req.query.q, 80);
  if (t) { p.push(t); w.push(`(d.numero ILIKE '%' || $${p.length} || '%' OR c.nom ILIKE '%' || $${p.length} || '%' OR d.reference_client ILIKE '%' || $${p.length} || '%')`); }
  if (!can(req.ctx, 'ventes', 'voir')) w.push(`d.type = 'ticket'`);
  res.json((await q(`${DSEL} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY d.date DESC, d.cree_le DESC LIMIT 500`, p)).rows);
}));

export async function detailVente(id, ctx) {
  const d = (await q(`${DSEL} WHERE d.id = $1`, [id])).rows[0];
  if (!d) throw notFound();
  if (d.type !== 'ticket' && !can(ctx, 'ventes', 'voir')) throw forbidden();
  d.lignes = (await q(`SELECT l.*, a.reference FROM lignes_vente l LEFT JOIN articles a ON a.id = l.article_id WHERE l.document_id = $1 ORDER BY l.ordre`, [id])).rows;
  if (!can(ctx, 'prix_achat', 'voir')) d.lignes.forEach((l) => delete l.cout_unitaire);
  d.tva = totaux(d.lignes, d.remise_globale_pct).tva;
  d.sources = (await q(`SELECT s.id, s.type, s.numero, s.statut FROM documents_vente_liens k JOIN documents_vente s ON s.id = k.source_id WHERE k.cible_id = $1 ORDER BY s.date`, [id])).rows;
  // origine location / atelier
  d.contrat = (await q(`SELECT c.id, c.numero, cf.du, cf.au, cf.finale, e.code AS engin_code, e.designation AS engin FROM contrat_factures cf
    JOIN contrats_location c ON c.id = cf.contrat_id JOIN engins e ON e.id = c.engin_id WHERE cf.document_id = $1`, [id])).rows[0] || null;
  d.ordre = (await q(`SELECT id, numero, vehicule, immatriculation FROM ordres_reparation WHERE facture_id = $1`, [id])).rows[0] || null;
  d.voyages = (await q(`SELECT count(*)::int AS nb, min(date) AS du, max(date) AS au FROM voyages WHERE document_id = $1`, [id])).rows[0];
  if (!d.voyages.nb) d.voyages = null;
  d.cibles = (await q(`SELECT s.id, s.type, s.numero, s.statut FROM documents_vente_liens k JOIN documents_vente s ON s.id = k.cible_id WHERE k.source_id = $1 ORDER BY s.date`, [id])).rows;
  d.avoirs_lies = (await q(`SELECT id, numero, statut, total_ttc FROM documents_vente WHERE type = 'avoir' AND document_origine_id = $1`, [id])).rows;
  d.reglements = (await q(`SELECT r.id, r.date, r.mode, r.reference, r.statut, i.montant FROM imputations i JOIN reglements r ON r.id = i.reglement_id
    WHERE i.document_vente_id = $1 ORDER BY r.date`, [id])).rows;
  return d;
}

ventesRouter.get('/ventes/:id', lecture, wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  res.json(await detailVente(req.params.id, req.ctx));
}));

async function lireEntete(c, b, type) {
  if (!isUuid(b.client_id)) throw bad('Choisis un client.');
  const client = (await c.query('SELECT id, remise_defaut, actif, type FROM clients WHERE id = $1', [b.client_id])).rows[0];
  if (!client) throw bad('Client introuvable.');
  const date = isDate(b.date) ? b.date : new Date().toISOString().slice(0, 10);
  const rg = Number(b.remise_globale_pct || 0);
  if (!(rg >= 0 && rg <= 100)) throw bad('Remise globale invalide.');
  if (type === 'avoir' && !isUuid(b.document_origine_id)) throw bad('Un avoir se fait à partir d\'une facture.');
  return { client, date, rg };
}

// Création d'un brouillon (devis, commande, BL, facture directe, avoir)
ventesRouter.post('/ventes', need('ventes', 'creer'), wrap(async (req, res) => {
  const b = req.body || {};
  if (!['devis', 'commande', 'bl', 'facture', 'avoir'].includes(b.type)) throw bad('Type de document invalide.');
  const id = await tx(async (c) => {
    const { client, date, rg } = await lireEntete(c, b, b.type);
    const tvaDefaut = (await c.query('SELECT tva_defaut FROM parametres_societe WHERE id = 1')).rows[0].tva_defaut;
    const lignes = await lireLignes(c, b.lignes, { remiseDefaut: client.remise_defaut, tvaDefaut });
    const t = totaux(lignes, rg);
    let activite = ['location', 'atelier'].includes(b.activite) && b.type === 'facture' ? b.activite : 'magasin';
    if (b.type === 'avoir') activite = (await c.query('SELECT activite FROM documents_vente WHERE id = $1', [b.document_origine_id])).rows[0]?.activite || 'magasin';
    const d = (await c.query(`INSERT INTO documents_vente (type, date, client_id, document_origine_id, reference_client, remise_globale_pct, total_ht, total_tva, total_ttc, notes, motif, retour_stock, cree_par, activite)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
      [b.type, date, client.id, b.type === 'avoir' ? b.document_origine_id : null, str(b.reference_client, 80), rg, t.total_ht, t.total_tva, t.total_ttc,
        str(b.notes, 1000), str(b.motif, 300), b.retour_stock !== false && activite === 'magasin', req.ctx.id, activite])).rows[0];
    await enregistrerLignes(c, 'lignes_vente', d.id, lignes);
    return d.id;
  });
  res.status(201).json(await detailVente(id, req.ctx));
}));

ventesRouter.put('/ventes/:id', need('ventes', 'modifier'), wrap(async (req, res) => {
  const b = req.body || {};
  await tx(async (c) => {
    const cur = (await c.query('SELECT type, statut, document_origine_id FROM documents_vente WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!cur) throw notFound();
    if (cur.statut !== 'brouillon') throw bad('Seul un brouillon peut être modifié. Une facture validée se corrige par un avoir.');
    if (cur.type === 'ticket') throw bad('Un ticket ne se modifie pas.');
    const { client, date, rg } = await lireEntete(c, { ...b, document_origine_id: cur.document_origine_id }, cur.type);
    const tvaDefaut = (await c.query('SELECT tva_defaut FROM parametres_societe WHERE id = 1')).rows[0].tva_defaut;
    const lignes = await lireLignes(c, b.lignes, { remiseDefaut: client.remise_defaut, tvaDefaut });
    const t = totaux(lignes, rg);
    await c.query(`UPDATE documents_vente SET date=$2, client_id=$3, reference_client=$4, remise_globale_pct=$5, total_ht=$6, total_tva=$7, total_ttc=$8, notes=$9, motif=$10, retour_stock=$11 WHERE id=$1`,
      [req.params.id, date, client.id, str(b.reference_client, 80), rg, t.total_ht, t.total_tva, t.total_ttc, str(b.notes, 1000), str(b.motif, 300), b.retour_stock !== false]);
    await enregistrerLignes(c, 'lignes_vente', req.params.id, lignes);
  });
  res.json(await detailVente(req.params.id, req.ctx));
}));

ventesRouter.delete('/ventes/:id', need('ventes', 'supprimer'), wrap(async (req, res) => {
  const d = (await q('SELECT statut, type FROM documents_vente WHERE id = $1', [req.params.id])).rows[0];
  if (!d) throw notFound();
  if (d.statut !== 'brouillon') throw bad('Seul un brouillon peut être supprimé.');
  await tx(async (c) => {
    // facture d'atelier supprimée : l'ordre de réparation redevient « terminé », à refacturer
    await c.query(`UPDATE ordres_reparation SET facture_id = NULL, statut = 'termine' WHERE facture_id = $1`, [req.params.id]);
    await c.query('DELETE FROM documents_vente WHERE id = $1', [req.params.id]);   // la période facturée d'un contrat se libère (cascade)
  });
  res.json({ ok: true });
}));

// Transformation : un ou plusieurs documents validés → un brouillon du type suivant (lignes reprises, documents liés)
ventesRouter.post('/ventes/transformer', need('ventes', 'creer'), wrap(async (req, res) => {
  const { vers } = req.body || {};
  const ids = Array.isArray(req.body?.sources) ? [...new Set(req.body.sources.filter(isUuid))] : [];
  if (!ids.length) throw bad('Choisis au moins un document.');
  const id = await tx(async (c) => {
    const src = (await c.query('SELECT * FROM documents_vente WHERE id = ANY($1) ORDER BY date, cree_le', [ids])).rows;
    if (src.length !== ids.length) throw notFound('Document introuvable.');
    const type = src[0].type;
    if (src.some((s) => s.type !== type)) throw bad('Les documents à regrouper doivent être du même type.');
    if (!(TRANSFORMATIONS[type] || []).includes(vers)) throw bad(`Un ${LIBELLE_TYPE[type].toLowerCase()} ne se transforme pas en ${(LIBELLE_TYPE[vers] || '?').toLowerCase()}.`);
    if (src.some((s) => s.statut !== 'valide')) throw bad('Valide d\'abord le document source.');
    if (new Set(src.map((s) => s.client_id)).size > 1) throw bad('Les documents regroupés doivent concerner le même client.');
    if (src.length > 1 && !(type === 'bl' && vers === 'facture')) throw bad('Seuls des bons de livraison peuvent être regroupés sur une facture.');
    if (vers !== 'avoir') {
      const deja = (await c.query(`SELECT s.numero, d.numero AS cible FROM documents_vente_liens k JOIN documents_vente d ON d.id = k.cible_id JOIN documents_vente s ON s.id = k.source_id
        WHERE k.source_id = ANY($1) AND d.type = $2 AND d.statut <> 'annule'`, [ids, vers])).rows[0];
      if (deja) throw bad(`${deja.numero} a déjà donné ${deja.cible || 'un brouillon'}.`);
    }
    if (vers === 'facture' && type === 'ticket' && !can(req.ctx, 'ventes', 'creer')) throw forbidden();
    const lignes = (await c.query(`SELECT l.* FROM lignes_vente l JOIN documents_vente d ON d.id = l.document_id WHERE l.document_id = ANY($1) ORDER BY d.date, d.cree_le, l.ordre`, [ids])).rows
      .map((l, i) => ({ ...l, ordre: i, cout_unitaire: vers === 'facture' || vers === 'avoir' ? l.cout_unitaire : null }));
    const rg = src[0].remise_globale_pct, t = totaux(lignes, rg);
    const clientId = req.body.client_id && type === 'ticket' && isUuid(req.body.client_id) ? req.body.client_id : src[0].client_id;
    const d = (await c.query(`INSERT INTO documents_vente (type, date, client_id, document_origine_id, reference_client, remise_globale_pct, total_ht, total_tva, total_ttc, cree_par, activite, retour_stock)
      VALUES ($1, current_date, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [vers, clientId, vers === 'avoir' ? src[0].id : null, src[0].reference_client, rg, t.total_ht, t.total_tva, t.total_ttc, req.ctx.id, src[0].activite, src[0].activite === 'magasin'])).rows[0];
    await enregistrerLignes(c, 'lignes_vente', d.id, lignes);
    for (const s of src) await c.query('INSERT INTO documents_vente_liens (source_id, cible_id) VALUES ($1,$2)', [s.id, d.id]);
    return d.id;
  });
  res.status(201).json(await detailVente(id, req.ctx));
}));

// Validation : numéro définitif, effets sur le stock et contrôles (stock, prix, plafond)
ventesRouter.post('/ventes/:id/valider', need('ventes', 'valider'), wrap(async (req, res) => {
  const derogation = req.body?.derogation === true;
  const notes = [];
  const doc = await tx(async (c) => {
    const d = (await c.query('SELECT * FROM documents_vente WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!d) throw notFound();
    if (d.statut !== 'brouillon') throw bad('Ce document est déjà validé.');
    if (d.type === 'ticket') throw bad('Les tickets se valident au comptoir.');
    const lignes = (await c.query(`SELECT l.*, a.reference, a.prix_achat FROM lignes_vente l LEFT JOIN articles a ON a.id = l.article_id WHERE l.document_id = $1 ORDER BY l.ordre`, [d.id])).rows;
    if (!lignes.length) throw bad('Le document n\'a aucune ligne.');
    const client = (await c.query('SELECT * FROM clients WHERE id = $1', [d.client_id])).rows[0];
    const sources = (await c.query(`SELECT s.id, s.type FROM documents_vente_liens k JOIN documents_vente s ON s.id = k.source_id WHERE k.cible_id = $1`, [d.id])).rows;
    if (d.type !== 'avoir') { const n = controlerPrix(lignes, req.ctx, derogation); if (n) notes.push(n); }

    // séries séparées : FA/AV magasin, FL/AL location, FT/AT atelier
    const serie = ['facture', 'avoir'].includes(d.type) && d.activite !== 'magasin' ? `${d.type}_${d.activite}` : d.type;
    const numero = (await c.query('SELECT prochain_numero($1, $2) AS n', [serie, d.date])).rows[0].n;
    let echeance = null;

    if (d.type === 'bl') { const n = await sortirStock(c, { docId: d.id, type: 'bl', lignes, ctx: req.ctx, derogation }); if (n) notes.push(n); }

    if (d.type === 'facture') {
      const depuisTicket = sources.find((s) => s.type === 'ticket');
      // location : pas de marchandise ; atelier : les pièces sont déjà sorties du stock sur l'ordre de réparation
      const livree = sources.some((s) => s.type === 'bl') || depuisTicket || d.activite !== 'magasin';
      // plafond de crédit (sauf facture d'un ticket déjà payé)
      if (!depuisTicket && client.plafond_credit != null && client.type !== 'comptoir') {
        const encours = round2(await soldeClient(c, client.id) + Number(d.total_ttc));
        if (encours > Number(client.plafond_credit)) {
          if (!(derogation && can(req.ctx, 'derogations', 'valider')))
            throw new HttpError(409, `Plafond de crédit dépassé : l'encours passerait à ${encours.toFixed(2)} Dhs pour un plafond de ${Number(client.plafond_credit).toFixed(2)} Dhs. Une dérogation est nécessaire.`);
          notes.push(`plafond de crédit dépassé (encours ${encours.toFixed(2)} Dhs)`);
        }
      }
      // vente directe : le BL est créé et validé automatiquement (sortie de stock)
      if (!livree && lignes.some((l) => l.article_id)) {
        const nbl = (await c.query('SELECT prochain_numero($1, $2) AS n', ['bl', d.date])).rows[0].n;
        const bl = (await c.query(`INSERT INTO documents_vente (type, numero, statut, date, client_id, reference_client, remise_globale_pct, total_ht, total_tva, total_ttc, notes, cree_par, valide_par, valide_le)
          VALUES ('bl',$1,'valide',$2,$3,$4,$5,$6,$7,$8,'BL créé automatiquement avec la facture',$9,$9,now()) RETURNING id`,
          [nbl, d.date, d.client_id, d.reference_client, d.remise_globale_pct, d.total_ht, d.total_tva, d.total_ttc, req.ctx.id])).rows[0];
        await enregistrerLignes(c, 'lignes_vente', bl.id, lignes.map((l) => ({ ...l, cout_unitaire: null })));
        await c.query('INSERT INTO documents_vente_liens (source_id, cible_id) VALUES ($1,$2)', [bl.id, d.id]);
        const n = await sortirStock(c, { docId: bl.id, type: 'bl', lignes, ctx: req.ctx, derogation }); if (n) notes.push(n);
        await c.query(`UPDATE lignes_vente f SET cout_unitaire = b.cout_unitaire FROM lignes_vente b WHERE f.document_id = $1 AND b.document_id = $2 AND f.ordre = b.ordre`, [d.id, bl.id]);
      }
      if (d.activite === 'voyage') await c.query(`UPDATE voyages SET statut = 'facture' WHERE document_id = $1`, [d.id]);
      // location / atelier : une pièce ajoutée sur la facture sans être passée par l'ordre de réparation sort du stock ici
      if (d.activite !== 'magasin' && !sources.length) {
        const poses = new Map();
        if (d.activite === 'atelier')
          for (const r of (await c.query(`SELECT l.article_id, sum(l.quantite) AS q FROM lignes_reparation l JOIN ordres_reparation o ON o.id = l.ordre_id
            WHERE o.facture_id = $1 AND l.article_id IS NOT NULL GROUP BY l.article_id`, [d.id])).rows) poses.set(r.article_id, Number(r.q));
        const factures = new Map();
        for (const l of lignes.filter((x) => x.article_id)) factures.set(l.article_id, (factures.get(l.article_id) || 0) + Number(l.quantite));
        const enPlus = [...factures].map(([article_id, qf]) => ({ article_id, quantite: round2(qf - (poses.get(article_id) || 0)) })).filter((x) => x.quantite > 0);
        if (enPlus.length) { const n = await sortirStock(c, { docId: d.id, type: 'bl', lignes: enPlus, ctx: req.ctx, derogation }); if (n) notes.push(n); }
      }
      // facture d'un ticket : l'encaissement du ticket passe sur la facture et sur le client facturé
      if (depuisTicket) {
        await c.query('UPDATE imputations SET document_vente_id = $1 WHERE document_vente_id = $2', [d.id, depuisTicket.id]);
        await c.query(`UPDATE reglements SET client_id = $1 WHERE id IN (SELECT reglement_id FROM imputations WHERE document_vente_id = $2)`, [d.client_id, d.id]);
      }
      await c.query('UPDATE lignes_vente l SET cout_unitaire = a.cmup FROM articles a WHERE l.document_id = $1 AND l.article_id = a.id AND l.cout_unitaire IS NULL', [d.id]);
      echeance = ajouterJours(d.date, client.delai_paiement_j);
    }

    if (d.type === 'avoir') {
      const f = (await c.query('SELECT * FROM v_factures_vente WHERE id = $1', [d.document_origine_id])).rows[0];
      if (!f) throw bad('La facture d\'origine doit être validée.');
      if (f.client_id !== d.client_id) throw bad('L\'avoir doit concerner le client de la facture.');
      if (Number(d.total_ttc) > round2(f.total_ttc - f.avoirs) + 0.001) throw bad(`L'avoir dépasse le montant restant de la facture (${round2(f.total_ttc - f.avoirs).toFixed(2)} Dhs).`);
      if (d.retour_stock) {
        for (const l of lignes.filter((x) => x.article_id)) {
          const cmup = (await c.query('SELECT cmup FROM articles WHERE id = $1', [l.article_id])).rows[0].cmup;
          await c.query(`INSERT INTO mouvements_stock (article_id, type, quantite, cout_unitaire, document_vente_id, motif, utilisateur_id) VALUES ($1,'avoir',$2,$3,$4,$5,$6)`,
            [l.article_id, l.quantite, l.cout_unitaire ?? cmup, d.id, d.motif, req.ctx.id]);
        }
      }
    }
    if (d.type === 'devis') {
      const v = (await c.query('SELECT validite_devis_j FROM parametres_societe WHERE id = 1')).rows[0].validite_devis_j;
      echeance = ajouterJours(d.date, v);
    }
    await c.query(`UPDATE documents_vente SET numero = $2, statut = 'valide', valide_par = $3, valide_le = now(), echeance = COALESCE($4, echeance) WHERE id = $1`,
      [d.id, numero, req.ctx.id, echeance]);
    return { id: d.id, numero, type: d.type, total: d.total_ttc };
  });
  await journaliser(req.ctx, { action: 'validation', entite: doc.type, entiteId: doc.id,
    libelle: `${LIBELLE_TYPE[doc.type]} ${doc.numero} validé(e) — ${Number(doc.total).toFixed(2)} Dhs TTC${notes.length ? ' — DÉROGATION : ' + notes.join(' ; ') : ''}` });
  res.json(await detailVente(doc.id, req.ctx));
}));

// Annulation d'un devis ou d'une commande validés (une facture se corrige par un avoir, un BL par un avoir sur la facture)
ventesRouter.post('/ventes/:id/annuler', need('ventes', 'modifier'), wrap(async (req, res) => {
  const d = (await q('SELECT type, statut, numero FROM documents_vente WHERE id = $1', [req.params.id])).rows[0];
  if (!d) throw notFound();
  if (!['devis', 'commande'].includes(d.type) || d.statut !== 'valide') throw bad('Seuls les devis et commandes validés peuvent être annulés.');
  await q(`UPDATE documents_vente SET statut = 'annule', motif = $2 WHERE id = $1`, [req.params.id, str(req.body?.motif, 300)]);
  await journaliser(req.ctx, { action: 'annulation', entite: d.type, entiteId: req.params.id, libelle: `${LIBELLE_TYPE[d.type]} ${d.numero} annulé(e)` });
  res.json(await detailVente(req.params.id, req.ctx));
}));

ventesRouter.get('/ventes/:id/pdf', lecture, wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  const d = await detailVente(req.params.id, req.ctx);
  if (d.type === 'ticket') throw bad('Le ticket s\'imprime depuis le comptoir.');
  const buf = await pdfVente(d, { prix: req.query.prix === '1' });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${(d.numero || 'brouillon-' + d.type)}.pdf"`);
  res.send(buf);
}));
