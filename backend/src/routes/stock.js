import { Router } from 'express';
import { q, tx } from '../db.js';
import { wrap, bad, notFound, str, isUuid } from '../util.js';
import { need, can } from '../perms.js';
import { journaliser } from '../audit.js';

export const stockRouter = Router();

const TYPES = { initial: 'Stock initial', reception: 'Réception fournisseur', livraison: 'Bon de livraison', ticket: 'Ticket comptoir', avoir: 'Avoir (retour)', ajustement: 'Ajustement', inventaire: 'Inventaire', atelier: 'Atelier (pièce posée / retirée)' };

stockRouter.get('/stock/mouvements', need('stock', 'voir'), wrap(async (req, res) => {
  const p = [], where = [];
  if (isUuid(req.query.article)) { p.push(req.query.article); where.push(`m.article_id = $${p.length}`); }
  const rows = (await q(`SELECT m.id, m.date, m.type, m.quantite, m.cout_unitaire, m.motif, a.reference, a.designation,
      u.trigramme, COALESCE(dv.numero, orp.numero) AS document_vente, da.numero AS document_achat,
      sum(m.quantite) OVER (PARTITION BY m.article_id ORDER BY m.date, m.id) AS stock_apres
    FROM mouvements_stock m JOIN articles a ON a.id = m.article_id LEFT JOIN utilisateurs u ON u.id = m.utilisateur_id
    LEFT JOIN documents_vente dv ON dv.id = m.document_vente_id LEFT JOIN documents_achat da ON da.id = m.document_achat_id LEFT JOIN ordres_reparation orp ON orp.id = m.ordre_reparation_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY m.date DESC, m.id DESC LIMIT 500`, p)).rows;
  const voit = can(req.ctx, 'prix_achat', 'voir');
  res.json(rows.map((r) => ({ ...r, type_libelle: TYPES[r.type], cout_unitaire: voit ? r.cout_unitaire : undefined })));
}));

// Ajustement manuel (casse, perte, erreur de comptage) : quantité signée et motif obligatoires.
stockRouter.post('/stock/ajustement', need('stock', 'modifier'), wrap(async (req, res) => {
  const { article_id } = req.body || {};
  const quantite = Number(req.body?.quantite), motif = str(req.body?.motif, 300);
  if (!isUuid(article_id)) throw bad('Choisis un article.');
  if (!Number.isFinite(quantite) || quantite === 0) throw bad('Indique une quantité non nulle (négative pour une sortie).');
  if (!motif) throw bad('Indique le motif de l\'ajustement.');
  const a = (await q('SELECT a.reference, a.cmup, s.quantite AS stock FROM articles a JOIN v_stock s ON s.article_id = a.id WHERE a.id = $1', [article_id])).rows[0];
  if (!a) throw notFound('Article introuvable.');
  if (a.stock + quantite < 0) throw bad(`Stock insuffisant : ${a.stock} en stock.`);
  await tx((c) => c.query(`INSERT INTO mouvements_stock (article_id, type, quantite, cout_unitaire, motif, utilisateur_id) VALUES ($1,'ajustement',$2,$3,$4,$5)`,
    [article_id, quantite, a.cmup, motif, req.ctx.id]));
  await journaliser(req.ctx, { action: 'stock', entite: 'article', entiteId: article_id, libelle: `Ajustement de stock ${a.reference} : ${quantite > 0 ? '+' : ''}${quantite} (${motif})` });
  res.status(201).json({ stock: a.stock + quantite });
}));

// Valeur du stock au coût moyen (réservé aux rôles qui voient les prix d'achat)
stockRouter.get('/stock/valeur', need('prix_achat', 'voir'), wrap(async (_req, res) => {
  res.json((await q(`SELECT count(*) FILTER (WHERE s.quantite > 0)::int AS articles_en_stock, COALESCE(sum(s.quantite * a.cmup) FILTER (WHERE s.quantite > 0), 0)::numeric(14,2) AS valeur,
    count(*) FILTER (WHERE a.actif AND s.quantite <= a.stock_min)::int AS alertes FROM articles a JOIN v_stock s ON s.article_id = a.id`)).rows[0]);
}));

// Inventaire : quantités comptées → mouvements d'écart (une seule transaction, motif commun)
stockRouter.post('/stock/inventaire', need('stock', 'modifier'), wrap(async (req, res) => {
  const lignes = Array.isArray(req.body?.lignes) ? req.body.lignes : [];
  const motif = str(req.body?.motif, 300) || 'Inventaire';
  if (!lignes.length) throw bad('Aucune quantité comptée.');
  const r = await tx(async (c) => {
    const ecarts = [];
    for (const l of lignes) {
      const compte = Number(l.quantite_comptee);
      if (!isUuid(l.article_id) || !(compte >= 0)) throw bad('Quantité comptée invalide.');
      const a = (await c.query('SELECT reference, cmup FROM articles WHERE id = $1 FOR UPDATE', [l.article_id])).rows[0];
      if (!a) throw bad('Article introuvable.');
      const stock = Number((await c.query('SELECT COALESCE(sum(quantite), 0) AS s FROM mouvements_stock WHERE article_id = $1', [l.article_id])).rows[0].s);
      const ecart = Math.round((compte - stock) * 100) / 100;
      if (!ecart) continue;
      await c.query(`INSERT INTO mouvements_stock (article_id, type, quantite, cout_unitaire, motif, utilisateur_id) VALUES ($1,'inventaire',$2,$3,$4,$5)`,
        [l.article_id, ecart, a.cmup, motif, req.ctx.id]);
      ecarts.push({ reference: a.reference, stock_theorique: stock, compte, ecart, valeur: Math.round(ecart * a.cmup * 100) / 100 });
    }
    return ecarts;
  });
  await journaliser(req.ctx, { action: 'stock', entite: 'inventaire', libelle: `${motif} : ${lignes.length} article(s) comptés, ${r.length} écart(s)`, details: { ecarts: r } });
  res.status(201).json({ comptes: lignes.length, ecarts: can(req.ctx, 'prix_achat', 'voir') ? r : r.map(({ valeur, ...x }) => x) });
}));
