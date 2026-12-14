// Atelier mécanique : ordres de réparation (engins des clients ou de notre parc), pièces prises sur le stock du magasin,
// main-d'œuvre, facture au client (série FT) ou coût de l'entretien du parc.
import { Router } from 'express';
import { q, tx } from '../db.js';
import { wrap, bad, notFound, str, isUuid, isDate, money, round2, HttpError } from '../util.js';
import { need, can } from '../perms.js';
import { journaliser } from '../audit.js';
import { totaux, enregistrerLignes } from '../documents.js';
import { pdfOrdre } from '../pdf.js';

export const atelierRouter = Router();
export const STATUTS_OR = { ouvert: 'Ouvert', en_cours: 'En cours', termine: 'Terminé', facture: 'Facturé', annule: 'Annulé' };

const OSEL = `SELECT o.*, cl.nom AS client_nom, cl.code AS client_code, cl.telephone AS client_telephone, cl.ice AS client_ice, cl.adresse AS client_adresse, cl.ville AS client_ville,
    e.code AS engin_code, e.designation AS engin_designation, e.marque AS engin_marque, e.modele AS engin_modele, e.immatriculation AS engin_immatriculation,
    f.numero AS facture_numero, f.statut AS facture_statut, u.trigramme AS cree_par_tri,
    COALESCE(t.vente_ht, 0)::numeric(14,2) AS total_ht, COALESCE(t.cout, 0)::numeric(14,2) AS cout
  FROM ordres_reparation o LEFT JOIN clients cl ON cl.id = o.client_id LEFT JOIN engins e ON e.id = o.engin_id
  LEFT JOIN documents_vente f ON f.id = o.facture_id LEFT JOIN utilisateurs u ON u.id = o.cree_par
  LEFT JOIN LATERAL (SELECT sum(round(l.quantite * l.prix_unitaire_ht * (1 - l.remise_pct / 100), 2)) AS vente_ht,
    sum(l.quantite * COALESCE(l.cout_unitaire, 0)) AS cout FROM lignes_reparation l WHERE l.ordre_id = o.id) t ON TRUE`;

const masquerCouts = (ctx, o) => { if (!can(ctx, 'prix_achat', 'voir')) { delete o.cout; delete o.cout_horaire; (o.lignes || []).forEach((l) => delete l.cout_unitaire); } return o; };

atelierRouter.get('/ordres', need('atelier', 'voir'), wrap(async (req, res) => {
  const p = [], w = [];
  if (Object.keys(STATUTS_OR).includes(req.query.statut)) { p.push(req.query.statut); w.push(`o.statut = $${p.length}`); }
  if (req.query.actifs === '1') w.push(`o.statut IN ('ouvert', 'en_cours', 'termine')`);
  if (['client', 'parc'].includes(req.query.pour)) { p.push(req.query.pour); w.push(`o.pour = $${p.length}`); }
  if (isUuid(req.query.engin)) { p.push(req.query.engin); w.push(`o.engin_id = $${p.length}`); }
  const t = str(req.query.q, 80);
  if (t) { p.push(t); w.push(`(o.numero ILIKE '%' || $${p.length} || '%' OR cl.nom ILIKE '%' || $${p.length} || '%' OR o.vehicule ILIKE '%' || $${p.length} || '%' OR o.immatriculation ILIKE '%' || $${p.length} || '%' OR e.code ILIKE '%' || $${p.length} || '%' OR e.designation ILIKE '%' || $${p.length} || '%')`); }
  const rows = (await q(`${OSEL} ${w.length ? 'WHERE ' + w.join(' AND ') : ''}
    ORDER BY CASE o.statut WHEN 'en_cours' THEN 0 WHEN 'ouvert' THEN 1 WHEN 'termine' THEN 2 ELSE 3 END, o.date_entree DESC, o.cree_le DESC LIMIT 500`, p)).rows;
  res.json(rows.map((o) => masquerCouts(req.ctx, o)));
}));

async function detailOrdre(id, ctx, run = q) {
  const o = (await run(`${OSEL} WHERE o.id = $1`, [id])).rows[0];
  if (!o) throw notFound();
  o.lignes = (await run(`SELECT l.*, a.reference, u.trigramme AS par_tri,
      round(l.quantite * l.prix_unitaire_ht * (1 - l.remise_pct / 100), 2) AS total_ht
    FROM lignes_reparation l LEFT JOIN articles a ON a.id = l.article_id LEFT JOIN utilisateurs u ON u.id = l.utilisateur_id
    WHERE l.ordre_id = $1 ORDER BY l.cree_le`, [id])).rows;
  o.tva = totaux(o.lignes, 0).tva;
  o.total_tva = round2(o.tva.reduce((s, x) => s + x.tva, 0));
  o.total_ttc = round2(Number(o.total_ht) + o.total_tva);
  return ctx ? masquerCouts(ctx, o) : o;
}

atelierRouter.get('/ordres/:id', need('atelier', 'voir'), wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  res.json(await detailOrdre(req.params.id, req.ctx));
}));

async function lireEntete(c, b, cur) {
  const pour = cur ? cur.pour : (b.pour === 'parc' ? 'parc' : 'client');
  let clientId = null, enginId = null;
  if (pour === 'client') {
    if (!isUuid(b.client_id)) throw bad('Choisis le client.');
    if (!(await c.query('SELECT 1 FROM clients WHERE id = $1 AND actif', [b.client_id])).rows[0]) throw bad('Client introuvable.');
    clientId = b.client_id;
    if (!str(b.vehicule, 200)) throw bad('Décris l\'engin du client (type, marque, modèle).');
  } else {
    if (!isUuid(b.engin_id)) throw bad('Choisis l\'engin du parc.');
    if (!(await c.query('SELECT 1 FROM engins WHERE id = $1', [b.engin_id])).rows[0]) throw bad('Engin introuvable.');
    enginId = b.engin_id;
  }
  const num = (v, nom) => { if (v === '' || v == null) return null; const n = Number(v); if (!(n >= 0)) throw bad(`${nom} invalide.`); return n; };
  const param = (await c.query('SELECT * FROM parametres_societe WHERE id = 1')).rows[0];
  return {
    pour, client_id: clientId, engin_id: enginId,
    vehicule: pour === 'client' ? str(b.vehicule, 200) : null, immatriculation: pour === 'client' ? str(b.immatriculation, 30) : null,
    numero_serie: pour === 'client' ? str(b.numero_serie, 60) : null, compteur: num(b.compteur, 'Compteur'),
    date_entree: isDate(b.date_entree) ? b.date_entree : (cur ? cur.date_entree : new Date().toISOString().slice(0, 10)),
    date_sortie_prevue: isDate(b.date_sortie_prevue) ? b.date_sortie_prevue : null,
    panne: str(b.panne, 2000), diagnostic: str(b.diagnostic, 2000), travaux: str(b.travaux, 4000), mecaniciens: str(b.mecaniciens, 200),
    taux_horaire_ht: money(num(b.taux_horaire_ht, 'Taux horaire') ?? Number(param.taux_horaire_atelier ?? 0)),
    cout_horaire: money(num(b.cout_horaire, 'Coût horaire') ?? Number(param.cout_horaire_atelier ?? 0)),
    notes: str(b.notes, 1000),
  };
}

// Ouverture : le numéro OR est attribué tout de suite (fiche remise au client à la réception de l'engin)
atelierRouter.post('/ordres', need('atelier', 'creer'), wrap(async (req, res) => {
  const r = await tx(async (c) => {
    const v = await lireEntete(c, req.body || {});
    if (v.pour === 'parc') {
      const loue = (await c.query(`SELECT numero FROM contrats_location WHERE engin_id = $1 AND statut = 'en_cours'`, [v.engin_id])).rows[0];
      if (loue) throw bad(`Cet engin est loué (contrat ${loue.numero}) : enregistre d'abord son retour.`);
    }
    v.numero = (await c.query(`SELECT prochain_numero('ordre_reparation', $1) AS n`, [v.date_entree])).rows[0].n;
    const cols = Object.keys(v);
    const id = (await c.query(`INSERT INTO ordres_reparation (${cols.join(', ')}, cree_par) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(',')}, $${cols.length + 1}) RETURNING id`,
      [...Object.values(v), req.ctx.id])).rows[0].id;
    if (v.pour === 'parc' && v.compteur != null) await c.query('UPDATE engins SET compteur_heures = GREATEST(compteur_heures, $2) WHERE id = $1', [v.engin_id, v.compteur]);
    return { id, numero: v.numero };
  });
  await journaliser(req.ctx, { action: 'creation', entite: 'ordre_reparation', entiteId: r.id, libelle: `Ordre de réparation ${r.numero} ouvert` });
  res.status(201).json(await detailOrdre(r.id, req.ctx));
}));

async function ordreModifiable(c, id) {
  const cur = (await c.query('SELECT * FROM ordres_reparation WHERE id = $1 FOR UPDATE', [id])).rows[0];
  if (!cur) throw notFound();
  if (cur.statut === 'facture') throw bad('Cet ordre de réparation est facturé : il ne se modifie plus (corrige la facture par un avoir).');
  if (cur.statut === 'annule') throw bad('Cet ordre de réparation est annulé.');
  return cur;
}

atelierRouter.put('/ordres/:id', need('atelier', 'modifier'), wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  await tx(async (c) => {
    const cur = await ordreModifiable(c, req.params.id);
    const v = await lireEntete(c, req.body || {}, cur);
    delete v.pour;
    await c.query(`UPDATE ordres_reparation SET ${Object.keys(v).map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [cur.id, ...Object.values(v)]);
  });
  res.json(await detailOrdre(req.params.id, req.ctx));
}));

// Ajout d'une ligne. Pièce : sortie immédiate du stock du magasin (coût moyen du moment).
atelierRouter.post('/ordres/:id/lignes', need('atelier', 'modifier'), wrap(async (req, res) => {
  const b = req.body || {};
  const note = await tx(async (c) => {
    const cur = await ordreModifiable(c, req.params.id);
    const nature = ['piece', 'main_oeuvre', 'divers'].includes(b.nature) ? b.nature : null;
    if (!nature) throw bad('Type de ligne invalide.');
    const quantite = Number(b.quantite);
    if (!(quantite > 0)) throw bad(nature === 'main_oeuvre' ? 'Indique le nombre d\'heures.' : 'Quantité invalide.');
    const param = (await c.query('SELECT tva_defaut, vente_sans_stock FROM parametres_societe WHERE id = 1')).rows[0];
    let art = null, designation = str(b.designation, 300), pu, cout = null, tva = b.taux_tva === '' || b.taux_tva == null ? Number(param.tva_defaut) : Number(b.taux_tva);
    let derog = null;
    if (nature === 'piece') {
      if (!isUuid(b.article_id)) throw bad('Choisis la pièce.');
      art = (await c.query('SELECT id, reference, designation, prix_vente_ht, taux_tva, cmup FROM articles WHERE id = $1 FOR UPDATE', [b.article_id])).rows[0];
      if (!art) throw bad('Pièce introuvable.');
      const stock = Number((await c.query('SELECT COALESCE(sum(quantite), 0) AS s FROM mouvements_stock WHERE article_id = $1', [art.id])).rows[0].s);
      if (stock < quantite) {
        if (!(param.vente_sans_stock && b.derogation === true && can(req.ctx, 'derogations', 'valider')))
          throw new HttpError(409, `Stock insuffisant pour ${art.reference} : ${stock} disponible, ${quantite} demandé.${param.vente_sans_stock ? ' Une dérogation est possible.' : ''}`);
        derog = `pièce posée sans stock suffisant : ${art.reference} (${stock} disponible, ${quantite} posé)`;
      }
      designation = designation || `${art.designation}`;
      pu = b.prix_unitaire_ht === '' || b.prix_unitaire_ht == null ? Number(art.prix_vente_ht) : money(b.prix_unitaire_ht);
      if (b.taux_tva === '' || b.taux_tva == null) tva = Number(art.taux_tva);
      cout = art.cmup;
    } else if (nature === 'main_oeuvre') {
      designation = designation || 'Main-d\'œuvre';
      pu = b.prix_unitaire_ht === '' || b.prix_unitaire_ht == null ? Number(cur.taux_horaire_ht) : money(b.prix_unitaire_ht);
      cout = Number(cur.cout_horaire);
    } else {
      if (!designation) throw bad('Indique la désignation (sous-traitance, consommables…).');
      pu = money(b.prix_unitaire_ht);
      cout = b.cout_unitaire === '' || b.cout_unitaire == null ? null : money(b.cout_unitaire);
    }
    if (!(pu >= 0)) throw bad('Prix invalide.');
    if (!(tva >= 0 && tva <= 100)) throw bad('TVA invalide.');
    const remise = Number(b.remise_pct || 0);
    if (!(remise >= 0 && remise <= 100)) throw bad('Remise invalide.');
    const l = (await c.query(`INSERT INTO lignes_reparation (ordre_id, nature, article_id, designation, quantite, prix_unitaire_ht, remise_pct, taux_tva, cout_unitaire, date, utilisateur_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [cur.id, nature, art?.id || null, designation, quantite, pu, remise, tva, cout, isDate(b.date) ? b.date : new Date().toISOString().slice(0, 10), req.ctx.id])).rows[0];
    if (art) await c.query(`INSERT INTO mouvements_stock (article_id, type, quantite, cout_unitaire, ordre_reparation_id, motif, utilisateur_id) VALUES ($1,'atelier',$2,$3,$4,$5,$6)`,
      [art.id, -quantite, art.cmup, cur.id, `${cur.numero} — pièce posée`, req.ctx.id]);
    if (cur.statut === 'ouvert') await c.query(`UPDATE ordres_reparation SET statut = 'en_cours' WHERE id = $1`, [cur.id]);
    return derog && { numero: cur.numero, texte: derog, ligne: l.id };
  });
  if (note) await journaliser(req.ctx, { action: 'derogation', entite: 'ordre_reparation', entiteId: req.params.id, libelle: `${note.numero} — DÉROGATION : ${note.texte}` });
  res.status(201).json(await detailOrdre(req.params.id, req.ctx));
}));

// Retrait d'une ligne : une pièce non posée revient en stock
atelierRouter.delete('/ordres/:id/lignes/:lid', need('atelier', 'modifier'), wrap(async (req, res) => {
  if (!isUuid(req.params.id) || !isUuid(req.params.lid)) throw notFound();
  await tx(async (c) => {
    const cur = await ordreModifiable(c, req.params.id);
    const l = (await c.query('SELECT * FROM lignes_reparation WHERE id = $1 AND ordre_id = $2', [req.params.lid, cur.id])).rows[0];
    if (!l) throw notFound();
    if (l.article_id) await c.query(`INSERT INTO mouvements_stock (article_id, type, quantite, cout_unitaire, ordre_reparation_id, motif, utilisateur_id) VALUES ($1,'atelier',$2,$3,$4,$5,$6)`,
      [l.article_id, l.quantite, l.cout_unitaire, cur.id, `${cur.numero} — pièce retirée, retour en stock`, req.ctx.id]);
    await c.query('DELETE FROM lignes_reparation WHERE id = $1', [l.id]);
  });
  res.json(await detailOrdre(req.params.id, req.ctx));
}));

// Avancement : ouvert → en cours → terminé (date de sortie) ; un ordre terminé peut être rouvert
atelierRouter.post('/ordres/:id/statut', need('atelier', 'valider'), wrap(async (req, res) => {
  const vers = req.body?.statut;
  if (!['ouvert', 'en_cours', 'termine'].includes(vers)) throw bad('Statut invalide.');
  const numero = await tx(async (c) => {
    const cur = await ordreModifiable(c, req.params.id);
    if (vers === 'termine') {
      const date = isDate(req.body.date_sortie) ? req.body.date_sortie : new Date().toISOString().slice(0, 10);
      if (date < cur.date_entree) throw bad('La date de sortie est avant la date d\'entrée.');
      const n = (await c.query('SELECT count(*)::int AS n FROM lignes_reparation WHERE ordre_id = $1', [cur.id])).rows[0].n;
      if (!n) throw bad('Ajoute au moins une ligne (pièce ou main-d\'œuvre) avant de terminer.');
      await c.query(`UPDATE ordres_reparation SET statut = 'termine', date_sortie = $2, travaux = COALESCE($3, travaux) WHERE id = $1`, [cur.id, date, str(req.body.travaux, 4000)]);
      if (cur.pour === 'parc' && req.body.compteur != null && req.body.compteur !== '') {
        const k = Number(req.body.compteur); if (!(k >= 0)) throw bad('Compteur invalide.');
        await c.query('UPDATE engins SET compteur_heures = GREATEST(compteur_heures, $2) WHERE id = $1', [cur.engin_id, k]);
      }
    } else await c.query(`UPDATE ordres_reparation SET statut = $2, date_sortie = NULL WHERE id = $1`, [cur.id, vers]);
    return cur.numero;
  });
  await journaliser(req.ctx, { action: 'modification', entite: 'ordre_reparation', entiteId: req.params.id, libelle: `Ordre de réparation ${numero} : ${STATUTS_OR[vers].toLowerCase()}` });
  res.json(await detailOrdre(req.params.id, req.ctx));
}));

// Facture au client (brouillon, série FT à la validation) : pièces et main-d'œuvre reprises ligne par ligne
atelierRouter.post('/ordres/:id/facturer', need('atelier', 'valider'), wrap(async (req, res) => {
  if (!can(req.ctx, 'ventes', 'creer')) throw new HttpError(403, 'Il faut aussi le droit « Ventes : créer » pour préparer la facture.');
  const r = await tx(async (c) => {
    const cur = await ordreModifiable(c, req.params.id);
    if (cur.pour !== 'client') throw bad('Une réparation de notre parc ne se facture pas : son coût est suivi sur la fiche de l\'engin.');
    if (cur.statut !== 'termine') throw bad('Termine d\'abord l\'ordre de réparation.');
    const lignes = (await c.query('SELECT * FROM lignes_reparation WHERE ordre_id = $1 ORDER BY nature = \'main_oeuvre\', cree_le', [cur.id])).rows;
    if (!lignes.length) throw bad('Aucune ligne à facturer.');
    const lv = lignes.map((l, i) => ({ ordre: i, article_id: l.article_id, designation: l.nature === 'main_oeuvre' ? `${l.designation} (${l.quantite} h)` : l.designation,
      quantite: Number(l.quantite), prix_unitaire_ht: Number(l.prix_unitaire_ht), remise_pct: Number(l.remise_pct), taux_tva: Number(l.taux_tva),
      total_ht: round2(Number(l.quantite) * Number(l.prix_unitaire_ht) * (1 - Number(l.remise_pct) / 100)), cout_unitaire: l.cout_unitaire }));
    const t = totaux(lv, 0);
    const desc = [cur.vehicule, cur.immatriculation].filter(Boolean).join(' — ');
    const d = (await c.query(`INSERT INTO documents_vente (type, activite, date, client_id, reference_client, total_ht, total_tva, total_ttc, notes, retour_stock, cree_par)
      VALUES ('facture', 'atelier', current_date, $1, $2, $3, $4, $5, $6, FALSE, $7) RETURNING id`,
      [cur.client_id, cur.numero, t.total_ht, t.total_tva, t.total_ttc, desc ? `Réparation : ${desc}` : null, req.ctx.id])).rows[0];
    await enregistrerLignes(c, 'lignes_vente', d.id, lv);
    await c.query(`UPDATE ordres_reparation SET statut = 'facture', facture_id = $2 WHERE id = $1`, [cur.id, d.id]);
    return { docId: d.id, numero: cur.numero };
  });
  await journaliser(req.ctx, { action: 'modification', entite: 'ordre_reparation', entiteId: req.params.id, libelle: `Ordre de réparation ${r.numero} : facture préparée` });
  res.status(201).json({ document_id: r.docId, ordre: await detailOrdre(req.params.id, req.ctx) });
}));

// Annulation : toutes les pièces reviennent en stock
atelierRouter.post('/ordres/:id/annuler', need('atelier', 'modifier'), wrap(async (req, res) => {
  const numero = await tx(async (c) => {
    const cur = await ordreModifiable(c, req.params.id);
    const pieces = (await c.query('SELECT * FROM lignes_reparation WHERE ordre_id = $1 AND article_id IS NOT NULL', [cur.id])).rows;
    for (const l of pieces) await c.query(`INSERT INTO mouvements_stock (article_id, type, quantite, cout_unitaire, ordre_reparation_id, motif, utilisateur_id) VALUES ($1,'atelier',$2,$3,$4,$5,$6)`,
      [l.article_id, l.quantite, l.cout_unitaire, cur.id, `${cur.numero} annulé — retour en stock`, req.ctx.id]);
    await c.query(`UPDATE ordres_reparation SET statut = 'annule', notes = concat_ws(E'\\n', notes, $2::text) WHERE id = $1`, [cur.id, str(req.body?.motif, 300) && 'Annulé : ' + str(req.body.motif, 300)]);
    return cur.numero;
  });
  await journaliser(req.ctx, { action: 'annulation', entite: 'ordre_reparation', entiteId: req.params.id, libelle: `Ordre de réparation ${numero} annulé, pièces remises en stock` });
  res.json(await detailOrdre(req.params.id, req.ctx));
}));

atelierRouter.get('/ordres/:id/pdf', need('atelier', 'voir'), wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  const o = await detailOrdre(req.params.id, null);
  const buf = await pdfOrdre(o, { prix: req.query.prix !== '0' });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${o.numero}.pdf"`);
  res.send(buf);
}));
