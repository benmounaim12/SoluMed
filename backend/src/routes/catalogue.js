import { Router } from 'express';
import { q, tx } from '../db.js';
import { wrap, bad, notFound, str, money, isUuid, uuidOrNull } from '../util.js';
import { need, can } from '../perms.js';
import { journaliser } from '../audit.js';

export const catalogueRouter = Router();

// ---------------------------------------------------------------- Familles et marques
for (const [table, chemin, nom] of [['familles', 'familles', 'famille'], ['marques', 'marques', 'marque']]) {
  catalogueRouter.get(`/${chemin}`, need('articles', 'voir'), wrap(async (_req, res) => {
    res.json((await q(`SELECT t.id, t.libelle, (SELECT count(*) FROM articles a WHERE a.${nom}_id = t.id)::int AS nb_articles FROM ${table} t ORDER BY t.libelle`)).rows);
  }));
  catalogueRouter.post(`/${chemin}`, need('articles', 'creer'), wrap(async (req, res) => {
    const libelle = str(req.body?.libelle, 100); if (!libelle) throw bad('Indique un libellé.');
    res.status(201).json((await q(`INSERT INTO ${table} (libelle) VALUES ($1) RETURNING id, libelle`, [libelle])).rows[0]);
  }));
  catalogueRouter.put(`/${chemin}/:id`, need('articles', 'modifier'), wrap(async (req, res) => {
    const libelle = str(req.body?.libelle, 100); if (!libelle) throw bad('Indique un libellé.');
    const r = (await q(`UPDATE ${table} SET libelle = $2 WHERE id = $1 RETURNING id, libelle`, [req.params.id, libelle])).rows[0];
    if (!r) throw notFound(); res.json(r);
  }));
  catalogueRouter.delete(`/${chemin}/:id`, need('articles', 'supprimer'), wrap(async (req, res) => {
    await q(`DELETE FROM ${table} WHERE id = $1`, [req.params.id]); res.json({ ok: true });
  }));
}

// ---------------------------------------------------------------- Véhicules et engins
const CATEGORIES = ['auto', 'utilitaire', 'camion', 'engin_tp', 'agricole', 'manutention', 'autre'];
function lireVehicule(b) {
  const v = { categorie: CATEGORIES.includes(b?.categorie) ? b.categorie : 'auto', marque: str(b?.marque, 60), modele: str(b?.modele, 80), motorisation: str(b?.motorisation, 80), annees: str(b?.annees, 30) };
  if (!v.marque || !v.modele) throw bad('Indique la marque et le modèle.');
  return v;
}
catalogueRouter.get('/vehicules', need('articles', 'voir'), wrap(async (req, res) => {
  const t = str(req.query.q, 80);
  res.json((await q(`SELECT v.*, (SELECT count(*) FROM article_compatibilites c WHERE c.vehicule_id = v.id)::int AS nb_articles FROM vehicules v
    WHERE $1::text IS NULL OR (v.marque || ' ' || v.modele || ' ' || coalesce(v.motorisation, '')) ILIKE '%' || $1 || '%'
    ORDER BY v.marque, v.modele, v.motorisation LIMIT 300`, [t])).rows);
}));
catalogueRouter.post('/vehicules', need('articles', 'creer'), wrap(async (req, res) => {
  const v = lireVehicule(req.body);
  res.status(201).json((await q('INSERT INTO vehicules (categorie, marque, modele, motorisation, annees) VALUES ($1,$2,$3,$4,$5) RETURNING *',
    [v.categorie, v.marque, v.modele, v.motorisation, v.annees])).rows[0]);
}));
catalogueRouter.put('/vehicules/:id', need('articles', 'modifier'), wrap(async (req, res) => {
  const v = lireVehicule(req.body);
  const r = (await q('UPDATE vehicules SET categorie=$2, marque=$3, modele=$4, motorisation=$5, annees=$6 WHERE id=$1 RETURNING *',
    [req.params.id, v.categorie, v.marque, v.modele, v.motorisation, v.annees])).rows[0];
  if (!r) throw notFound(); res.json(r);
}));
catalogueRouter.delete('/vehicules/:id', need('articles', 'supprimer'), wrap(async (req, res) => {
  await q('DELETE FROM vehicules WHERE id = $1', [req.params.id]); res.json({ ok: true });
}));

// ---------------------------------------------------------------- Articles
// Les prix d'achat et le coût moyen ne sont renvoyés qu'aux rôles qui ont le droit « prix_achat : voir ».
const masquer = (ctx, a) => { if (!can(ctx, 'prix_achat', 'voir')) { delete a.prix_achat; delete a.cmup; } return a; };

const ASEL = `SELECT a.id, a.reference, a.designation, a.famille_id, f.libelle AS famille, a.marque_id, m.libelle AS marque,
    a.code_barres, a.emplacement, a.unite, a.prix_achat, a.prix_vente_ht, a.taux_tva, a.stock_min, a.cmup, a.actif, a.notes,
    s.quantite AS stock, round(a.prix_vente_ht * (1 + a.taux_tva / 100), 2) AS prix_vente_ttc
  FROM articles a LEFT JOIN familles f ON f.id = a.famille_id LEFT JOIN marques m ON m.id = a.marque_id JOIN v_stock s ON s.article_id = a.id`;

// Recherche : référence interne, code-barres, référence OEM ou équivalente (normalisées), désignation, véhicule compatible.
catalogueRouter.get('/articles', need('articles', 'voir'), wrap(async (req, res) => {
  const t = str(req.query.q, 100);
  const where = [], p = [];
  if (t) {
    p.push(t);
    where.push(`(norm_ref(a.reference) LIKE norm_ref($${p.length}) || '%' OR a.code_barres = $${p.length}
      OR a.designation ILIKE '%' || $${p.length} || '%'
      OR EXISTS (SELECT 1 FROM article_references r WHERE r.article_id = a.id AND (norm_ref(r.reference) LIKE norm_ref($${p.length}) || '%' OR r.marque ILIKE $${p.length}))
      OR EXISTS (SELECT 1 FROM article_compatibilites c JOIN vehicules v ON v.id = c.vehicule_id
                 WHERE c.article_id = a.id AND (v.marque || ' ' || v.modele) ILIKE '%' || $${p.length} || '%'))`);
  }
  if (isUuid(req.query.famille)) { p.push(req.query.famille); where.push(`a.famille_id = $${p.length}`); }
  if (isUuid(req.query.marque)) { p.push(req.query.marque); where.push(`a.marque_id = $${p.length}`); }
  if (isUuid(req.query.vehicule)) { p.push(req.query.vehicule); where.push(`EXISTS (SELECT 1 FROM article_compatibilites c WHERE c.article_id = a.id AND c.vehicule_id = $${p.length})`); }
  if (req.query.alerte === '1') where.push('s.quantite <= a.stock_min');
  if (req.query.inactifs !== '1') where.push('a.actif');
  const limit = Math.min(Number(req.query.limit) || 200, 1000);
  // Résultat exact sur la référence en premier (utile à la douchette et à la saisie rapide)
  const order = t ? `ORDER BY (norm_ref(a.reference) = norm_ref($1) OR a.code_barres = $1) DESC, a.reference` : 'ORDER BY a.reference';
  const rows = (await q(`${ASEL} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ${order} LIMIT ${limit}`, p)).rows;
  res.json(rows.map((a) => masquer(req.ctx, a)));
}));

catalogueRouter.get('/articles/:id', need('articles', 'voir'), wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  const a = (await q(`${ASEL} WHERE a.id = $1`, [req.params.id])).rows[0];
  if (!a) throw notFound();
  a.references = (await q('SELECT id, type, reference, marque FROM article_references WHERE article_id = $1 ORDER BY type, reference', [a.id])).rows;
  a.vehicules = (await q(`SELECT v.* FROM article_compatibilites c JOIN vehicules v ON v.id = c.vehicule_id WHERE c.article_id = $1 ORDER BY v.marque, v.modele`, [a.id])).rows;
  res.json(masquer(req.ctx, a));
}));

function lireArticle(b, ctx) {
  const a = {
    reference: str(b.reference, 60), designation: str(b.designation, 200), famille_id: uuidOrNull(b.famille_id), marque_id: uuidOrNull(b.marque_id),
    code_barres: str(b.code_barres, 50), emplacement: str(b.emplacement, 50), unite: str(b.unite, 10) || 'U',
    prix_vente_ht: money(b.prix_vente_ht ?? 0), taux_tva: Number(b.taux_tva ?? 20), stock_min: Number(b.stock_min ?? 0), notes: str(b.notes, 1000),
  };
  if (!a.reference || !a.designation) throw bad('Indique la référence et la désignation.');
  if (!(a.prix_vente_ht >= 0)) throw bad('Prix de vente invalide.');
  if (!(a.taux_tva >= 0 && a.taux_tva <= 100)) throw bad('Taux de TVA invalide.');
  if (!(a.stock_min >= 0)) throw bad('Stock minimum invalide.');
  // le prix d'achat n'est modifiable que par qui peut le voir
  if (can(ctx, 'prix_achat', 'voir') && b.prix_achat != null && b.prix_achat !== '') {
    a.prix_achat = money(b.prix_achat); if (!(a.prix_achat >= 0)) throw bad('Prix d\'achat invalide.');
  }
  const refs = Array.isArray(b.references) ? b.references : [];
  a.references = refs.map((r) => ({ type: ['oem', 'equivalent', 'fournisseur'].includes(r?.type) ? r.type : 'equivalent', reference: str(r?.reference, 60), marque: str(r?.marque, 60) }))
    .filter((r) => r.reference);
  a.vehicules = Array.isArray(b.vehicules) ? [...new Set(b.vehicules.filter(isUuid))] : null;
  return a;
}

async function enregistrerLiens(c, id, a) {
  await c.query('DELETE FROM article_references WHERE article_id = $1', [id]);
  for (const r of a.references)
    await c.query('INSERT INTO article_references (article_id, type, reference, marque) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [id, r.type, r.reference, r.marque]);
  if (a.vehicules) {
    await c.query('DELETE FROM article_compatibilites WHERE article_id = $1', [id]);
    for (const v of a.vehicules) await c.query('INSERT INTO article_compatibilites (article_id, vehicule_id) VALUES ($1,$2)', [id, v]);
  }
}

catalogueRouter.post('/articles', need('articles', 'creer'), wrap(async (req, res) => {
  const b = req.body || {}, a = lireArticle(b, req.ctx);
  const stockInitial = Number(b.stock_initial || 0);
  if (!(stockInitial >= 0)) throw bad('Stock initial invalide.');
  if (stockInitial > 0 && !can(req.ctx, 'stock', 'modifier')) throw bad('Tu n\'as pas le droit de saisir un stock initial.');
  const id = await tx(async (c) => {
    const r = (await c.query(`INSERT INTO articles (reference, designation, famille_id, marque_id, code_barres, emplacement, unite, prix_achat, prix_vente_ht, taux_tva, stock_min, cmup, notes)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$8,$12) RETURNING id`,
      [a.reference, a.designation, a.famille_id, a.marque_id, a.code_barres, a.emplacement, a.unite, a.prix_achat ?? 0, a.prix_vente_ht, a.taux_tva, a.stock_min, a.notes])).rows[0];
    await enregistrerLiens(c, r.id, a);
    if (stockInitial > 0)
      await c.query(`INSERT INTO mouvements_stock (article_id, type, quantite, cout_unitaire, motif, utilisateur_id) VALUES ($1,'initial',$2,$3,'Stock initial',$4)`,
        [r.id, stockInitial, a.prix_achat ?? 0, req.ctx.id]);
    return r.id;
  });
  await journaliser(req.ctx, { action: 'creation', entite: 'article', entiteId: id, libelle: `Article ${a.reference} — ${a.designation}` });
  res.status(201).json(masquer(req.ctx, (await q(`${ASEL} WHERE a.id = $1`, [id])).rows[0]));
}));

catalogueRouter.put('/articles/:id', need('articles', 'modifier'), wrap(async (req, res) => {
  const id = req.params.id, b = req.body || {}, a = lireArticle(b, req.ctx);
  const cur = (await q('SELECT id, prix_achat FROM articles WHERE id = $1', [id])).rows[0];
  if (!cur) throw notFound();
  await tx(async (c) => {
    await c.query(`UPDATE articles SET reference=$2, designation=$3, famille_id=$4, marque_id=$5, code_barres=$6, emplacement=$7, unite=$8,
      prix_achat=$9, prix_vente_ht=$10, taux_tva=$11, stock_min=$12, notes=$13, actif=$14 WHERE id=$1`,
      [id, a.reference, a.designation, a.famille_id, a.marque_id, a.code_barres, a.emplacement, a.unite, a.prix_achat ?? cur.prix_achat,
        a.prix_vente_ht, a.taux_tva, a.stock_min, a.notes, b.actif !== false]);
    await enregistrerLiens(c, id, a);
  });
  await journaliser(req.ctx, { action: 'modification', entite: 'article', entiteId: id, libelle: `Article ${a.reference} modifié` });
  res.json(masquer(req.ctx, (await q(`${ASEL} WHERE a.id = $1`, [id])).rows[0]));
}));

catalogueRouter.delete('/articles/:id', need('articles', 'supprimer'), wrap(async (req, res) => {
  const a = (await q('SELECT reference FROM articles WHERE id = $1', [req.params.id])).rows[0];
  if (!a) throw notFound();
  const utilise = (await q(`SELECT EXISTS (SELECT 1 FROM mouvements_stock WHERE article_id = $1) OR EXISTS (SELECT 1 FROM lignes_vente WHERE article_id = $1)
    OR EXISTS (SELECT 1 FROM lignes_achat WHERE article_id = $1) AS u`, [req.params.id])).rows[0].u;
  if (utilise) throw bad('Cet article a déjà des mouvements ou des documents : désactive-le plutôt que de le supprimer.');
  await q('DELETE FROM articles WHERE id = $1', [req.params.id]);
  await journaliser(req.ctx, { action: 'suppression', entite: 'article', entiteId: req.params.id, libelle: `Suppression de l'article ${a.reference}` });
  res.json({ ok: true });
}));

// Import en masse (le fichier Excel/CSV est lu dans le navigateur et envoyé en lignes).
// Crée les articles nouveaux, met à jour les existants (même référence), crée familles et marques au besoin.
catalogueRouter.post('/articles/import', need('articles', 'creer'), wrap(async (req, res) => {
  const lignes = Array.isArray(req.body?.lignes) ? req.body.lignes : [];
  if (!lignes.length) throw bad('Aucune ligne à importer.');
  if (lignes.length > 20000) throw bad('20 000 lignes maximum par import.');
  const voitAchat = can(req.ctx, 'prix_achat', 'voir'), peutStock = can(req.ctx, 'stock', 'modifier');
  const erreurs = []; let crees = 0, maj = 0;
  await tx(async (c) => {
    const cache = { familles: new Map(), marques: new Map() };
    const idDe = async (table, libelle) => {
      if (!libelle) return null;
      const k = libelle.toLowerCase();
      if (!cache[table].has(k)) {
        const r = (await c.query(`INSERT INTO ${table} (libelle) VALUES ($1) ON CONFLICT (libelle) DO UPDATE SET libelle = EXCLUDED.libelle RETURNING id`, [libelle])).rows[0];
        cache[table].set(k, r.id);
      }
      return cache[table].get(k);
    };
    for (const [i, l] of lignes.entries()) {
      const reference = str(l.reference, 60), designation = str(l.designation, 200);
      if (!reference || !designation) { erreurs.push({ ligne: l.ligne || i + 2, erreur: 'Référence ou désignation manquante' }); continue; }
      const num = (v) => (v === '' || v == null ? null : money(v));
      const tva = l.taux_tva === '' || l.taux_tva == null ? 20 : Number(l.taux_tva);
      // prix d'achat : HT, ou TTC converti en HT ; prix de vente : explicite, ou calculé (appliqué aux seuls nouveaux articles)
      let pa = num(l.prix_achat);
      if (pa == null && num(l.prix_achat_ttc) != null) pa = Math.round((num(l.prix_achat_ttc) / (1 + tva / 100)) * 100) / 100;
      if (!voitAchat) pa = null;
      const pv = num(l.prix_vente_ht), pvDefaut = num(l.prix_vente_defaut);
      const qte = Number(l.stock || 0);
      if ([pa, pv, pvDefaut].some((x) => x != null && !(x >= 0)) || !(tva >= 0 && tva <= 100) || !(qte >= 0)) { erreurs.push({ ligne: l.ligne || i + 2, erreur: 'Prix, TVA ou stock invalide' }); continue; }
      const famille = await idDe('familles', str(l.famille, 100)), marque = await idDe('marques', str(l.marque, 100));
      await c.query('SAVEPOINT l');
      try {
        const ex = (await c.query('SELECT id FROM articles WHERE norm_ref(reference) = norm_ref($1)', [reference])).rows[0];
        let id;
        if (ex) {
          id = ex.id;
          await c.query(`UPDATE articles SET designation=$2, famille_id=COALESCE($3, famille_id), marque_id=COALESCE($4, marque_id), prix_vente_ht=COALESCE($5, prix_vente_ht), taux_tva=$6,
            prix_achat=COALESCE($7, prix_achat), code_barres=COALESCE($8, code_barres), emplacement=COALESCE($9, emplacement) WHERE id=$1`,
            [id, designation, famille, marque, pv, tva, pa, str(l.code_barres, 50), str(l.emplacement, 50)]);
          maj++;
        } else {
          id = (await c.query(`INSERT INTO articles (reference, designation, famille_id, marque_id, prix_vente_ht, taux_tva, prix_achat, cmup, code_barres, emplacement)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9) RETURNING id`, [reference, designation, famille, marque, pv ?? pvDefaut ?? 0, tva, pa ?? 0, str(l.code_barres, 50), str(l.emplacement, 50)])).rows[0].id;
          crees++;
          if (qte > 0 && peutStock)
            await c.query(`INSERT INTO mouvements_stock (article_id, type, quantite, cout_unitaire, motif, utilisateur_id) VALUES ($1,'initial',$2,$3,'Import',$4)`, [id, qte, pa ?? 0, req.ctx.id]);
        }
        for (const oem of String(l.references_oem || '').split(/[;,]/).map((x) => x.trim()).filter(Boolean))
          await c.query(`INSERT INTO article_references (article_id, type, reference) VALUES ($1,'oem',$2) ON CONFLICT DO NOTHING`, [id, oem.slice(0, 60)]);
        await c.query('RELEASE SAVEPOINT l');
      } catch (e) {
        await c.query('ROLLBACK TO SAVEPOINT l');
        erreurs.push({ ligne: l.ligne || i + 2, erreur: e.code === '23505' ? 'Code-barres déjà utilisé' : 'Ligne refusée' });
      }
    }
  });
  await journaliser(req.ctx, { action: 'import', entite: 'article', libelle: `Import d'articles : ${crees} créé(s), ${maj} mis à jour, ${erreurs.length} erreur(s)` });
  res.json({ crees, mis_a_jour: maj, erreurs: erreurs.slice(0, 200), nb_erreurs: erreurs.length });
}));
