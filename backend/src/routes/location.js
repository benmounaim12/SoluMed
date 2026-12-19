// Location d'engins : parc, contrats (sortie, retour, caution) et facturation par périodes (série FL).
import { Router } from 'express';
import { q, tx } from '../db.js';
import { wrap, bad, notFound, str, isUuid, isDate, money, round2, lienGps } from '../util.js';
import { need, needAny, can } from '../perms.js';
import { journaliser } from '../audit.js';
import { totaux, enregistrerLignes } from '../documents.js';
import { pdfContrat } from '../pdf.js';

export const locationRouter = Router();

const MODES_CAUTION = ['especes', 'cheque', 'lcn', 'virement', 'carte'];
const nombre = (v, nom, { min = 0, vide = null } = {}) => {
  if (v === '' || v == null) return vide;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min) throw bad(`${nom} invalide.`);
  return n;
};
const jours = (du, au) => Math.round((new Date(au + 'T00:00:00Z') - new Date(du + 'T00:00:00Z')) / 86400000) + 1;   // bornes incluses
const lendemain = (iso) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
const iso = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d);

// ---------------------------------------------------------------- Parc d'engins
// Statut calculé : loué (contrat en cours), à l'atelier (ordre de réparation du parc ouvert), hors service, disponible
const ESEL = `SELECT e.*, ph.maj AS photo_maj, mq.maj AS logo_maj, (SELECT cam.code FROM camions cam WHERE cam.id = e.camion_id) AS camion_code, (SELECT cam.lien_gps FROM camions cam WHERE cam.id = e.camion_id) AS camion_lien_gps,
    c.id AS contrat_id, c.numero AS contrat_numero, c.date_retour_prevue, cl.nom AS loue_a,
    o.id AS ordre_id, o.numero AS ordre_numero,
    CASE WHEN c.id IS NOT NULL THEN 'loue' WHEN o.id IS NOT NULL THEN 'atelier' WHEN e.hors_service THEN 'hors_service' ELSE 'disponible' END AS statut
  FROM engins e
  LEFT JOIN (SELECT engin_id, maj FROM engin_photos) ph ON ph.engin_id = e.id
  LEFT JOIN (SELECT cle, maj FROM marques_engin) mq ON mq.cle = lower(trim(e.marque))
  LEFT JOIN contrats_location c ON c.engin_id = e.id AND c.statut = 'en_cours'
  LEFT JOIN clients cl ON cl.id = c.client_id
  LEFT JOIN LATERAL (SELECT id, numero FROM ordres_reparation WHERE engin_id = e.id AND pour = 'parc' AND statut IN ('ouvert', 'en_cours') ORDER BY date_entree DESC LIMIT 1) o ON TRUE`;
const lectureParc = needAny([['parc', 'voir'], ['location', 'voir'], ['atelier', 'voir']]);

locationRouter.get('/engins', lectureParc, wrap(async (req, res) => {
  const p = [], w = [];
  if (req.query.tous !== '1') w.push('e.actif');
  const t = str(req.query.q, 80);
  if (t) { p.push(t); w.push(`(e.code ILIKE '%' || $1 || '%' OR e.designation ILIKE '%' || $1 || '%' OR e.marque ILIKE '%' || $1 || '%' OR e.immatriculation ILIKE '%' || $1 || '%' OR e.numero_serie ILIKE '%' || $1 || '%')`); }
  res.json((await q(`${ESEL} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY e.code`, p)).rows);
}));

locationRouter.get('/engins/:id', lectureParc, wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  const e = (await q(`${ESEL} WHERE e.id = $1`, [req.params.id])).rows[0];
  if (!e) throw notFound();
  e.contrats = (await q(`SELECT c.id, c.numero, c.statut, c.date_sortie, c.date_retour, c.date_retour_prevue, c.mode_tarif, c.prix_unitaire, cl.nom AS client_nom
    FROM contrats_location c JOIN clients cl ON cl.id = c.client_id WHERE c.engin_id = $1 ORDER BY c.date_sortie DESC, c.cree_le DESC LIMIT 100`, [e.id])).rows;
  e.ordres = (await q(`SELECT o.id, o.numero, o.statut, o.date_entree, o.date_sortie, o.panne,
      COALESCE((SELECT sum(l.quantite * COALESCE(l.cout_unitaire, 0)) FROM lignes_reparation l WHERE l.ordre_id = o.id), 0)::numeric(14,2) AS cout
    FROM ordres_reparation o WHERE o.engin_id = $1 AND o.pour = 'parc' ORDER BY o.date_entree DESC LIMIT 100`, [e.id])).rows;
  // Rentabilité : chiffre d'affaires de location (factures validées − avoirs) et coût de l'atelier
  const r = (await q(`SELECT
      COALESCE((SELECT sum(CASE d.type WHEN 'facture' THEN d.total_ht ELSE -d.total_ht END) FROM documents_vente d
        WHERE d.statut = 'valide' AND d.activite = 'location' AND (d.id IN (SELECT cf.document_id FROM contrat_factures cf JOIN contrats_location c ON c.id = cf.contrat_id WHERE c.engin_id = $1)
          OR d.document_origine_id IN (SELECT cf.document_id FROM contrat_factures cf JOIN contrats_location c ON c.id = cf.contrat_id WHERE c.engin_id = $1))), 0) AS ca_ht,
      COALESCE((SELECT sum(l.quantite * COALESCE(l.cout_unitaire, 0)) FROM lignes_reparation l JOIN ordres_reparation o ON o.id = l.ordre_id
        WHERE o.engin_id = $1 AND o.pour = 'parc' AND o.statut <> 'annule'), 0) AS cout_atelier,
      COALESCE((SELECT sum(COALESCE(c.date_retour, current_date) - c.date_sortie + 1) FROM contrats_location c WHERE c.engin_id = $1 AND c.statut IN ('en_cours', 'clos')), 0) AS jours_loues`, [e.id])).rows[0];
  e.rentabilite = { ca_ht: round2(r.ca_ht), cout_atelier: round2(r.cout_atelier), marge: round2(r.ca_ht - r.cout_atelier), jours_loues: Number(r.jours_loues) };
  if (!can(req.ctx, 'prix_achat', 'voir')) { delete e.rentabilite.cout_atelier; delete e.rentabilite.marge; e.ordres.forEach((o) => delete o.cout); }
  res.json(e);
}));

function lireEngin(b) {
  const code = str(b.code, 30), designation = str(b.designation, 200);
  if (!code) throw bad('Indique le code de l\'engin (ex. PEL-01).');
  if (!designation) throw bad('Indique la désignation de l\'engin.');
  const annee = nombre(b.annee, 'Année', { min: 1950 });
  return [code, designation, str(b.categorie, 60), str(b.marque, 60), str(b.modele, 60), str(b.numero_serie, 60), str(b.immatriculation, 30),
    annee == null ? null : Math.trunc(annee), nombre(b.compteur_heures, 'Compteur', { vide: 0 }),
    nombre(b.tarif_jour, 'Tarif jour'), nombre(b.tarif_mois, 'Tarif mois'), nombre(b.tarif_heure, 'Tarif heure'), nombre(b.tarif_operateur_jour, 'Tarif opérateur'),
    nombre(b.caution_defaut, 'Caution'), b.hors_service === true, str(b.notes, 1000), b.actif !== false, lienGps(b.lien_gps), str(b.gps_id, 40)];
}
const COLS_ENGIN = 'code, designation, categorie, marque, modele, numero_serie, immatriculation, annee, compteur_heures, tarif_jour, tarif_mois, tarif_heure, tarif_operateur_jour, caution_defaut, hors_service, notes, actif, lien_gps, gps_id';

locationRouter.post('/engins', need('parc', 'creer'), wrap(async (req, res) => {
  const v = lireEngin(req.body || {});
  const e = (await q(`INSERT INTO engins (${COLS_ENGIN}) VALUES (${v.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING id, code`, v)).rows[0];
  await journaliser(req.ctx, { action: 'creation', entite: 'engin', entiteId: e.id, libelle: `Engin ${e.code} ajouté au parc` });
  res.status(201).json((await q(`${ESEL} WHERE e.id = $1`, [e.id])).rows[0]);
}));

locationRouter.put('/engins/:id', need('parc', 'modifier'), wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  const v = lireEngin(req.body || {});
  const r = await q(`UPDATE engins SET ${COLS_ENGIN.split(', ').map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [req.params.id, ...v]);
  if (!r.rowCount) throw notFound();
  res.json((await q(`${ESEL} WHERE e.id = $1`, [req.params.id])).rows[0]);
}));

locationRouter.delete('/engins/:id', need('parc', 'supprimer'), wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  const lie = (await q(`SELECT (SELECT count(*) FROM contrats_location WHERE engin_id = $1) + (SELECT count(*) FROM ordres_reparation WHERE engin_id = $1) AS n`, [req.params.id])).rows[0];
  if (Number(lie.n) > 0) {   // historique : on le retire du parc sans l'effacer
    await q('UPDATE engins SET actif = FALSE WHERE id = $1', [req.params.id]);
    return res.json({ ok: true, desactive: true });
  }
  await q('DELETE FROM engins WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- Contrats
const CSEL = `SELECT c.*, cl.nom AS client_nom, cl.code AS client_code, cl.telephone AS client_telephone, cl.ice AS client_ice, cl.adresse AS client_adresse, cl.ville AS client_ville,
    e.code AS engin_code, e.designation AS engin_designation, e.marque AS engin_marque, e.modele AS engin_modele, e.immatriculation AS engin_immatriculation,
    e.numero_serie AS engin_numero_serie, e.compteur_heures AS engin_compteur, u.trigramme AS cree_par_tri,
    (c.statut = 'en_cours' AND c.date_retour_prevue < current_date) AS en_retard
  FROM contrats_location c JOIN clients cl ON cl.id = c.client_id JOIN engins e ON e.id = c.engin_id LEFT JOIN utilisateurs u ON u.id = c.cree_par`;

locationRouter.get('/contrats', need('location', 'voir'), wrap(async (req, res) => {
  const p = [], w = [];
  if (['brouillon', 'en_cours', 'clos', 'annule'].includes(req.query.statut)) { p.push(req.query.statut); w.push(`c.statut = $${p.length}`); }
  if (req.query.retard === '1') w.push(`c.statut = 'en_cours' AND c.date_retour_prevue < current_date`);
  if (req.query.caution === '1') w.push(`c.caution_statut = 'encaissee'`);
  if (isUuid(req.query.engin)) { p.push(req.query.engin); w.push(`c.engin_id = $${p.length}`); }
  if (isUuid(req.query.client)) { p.push(req.query.client); w.push(`c.client_id = $${p.length}`); }
  const t = str(req.query.q, 80);
  if (t) { p.push(t); w.push(`(c.numero ILIKE '%' || $${p.length} || '%' OR cl.nom ILIKE '%' || $${p.length} || '%' OR e.code ILIKE '%' || $${p.length} || '%' OR e.designation ILIKE '%' || $${p.length} || '%' OR c.chantier ILIKE '%' || $${p.length} || '%')`); }
  res.json((await q(`${CSEL} ${w.length ? 'WHERE ' + w.join(' AND ') : ''}
    ORDER BY CASE c.statut WHEN 'en_cours' THEN 0 WHEN 'brouillon' THEN 1 ELSE 2 END, c.date_sortie DESC, c.cree_le DESC LIMIT 500`, p)).rows);
}));

async function detailContrat(id, run = q) {
  const c = (await run(`${CSEL} WHERE c.id = $1`, [id])).rows[0];
  if (!c) throw notFound();
  c.factures = (await run(`SELECT d.id, d.numero, d.statut, d.date, d.total_ttc, cf.du, cf.au, cf.compteur_du, cf.compteur_au, cf.finale
    FROM contrat_factures cf JOIN documents_vente d ON d.id = cf.document_id WHERE cf.contrat_id = $1 ORDER BY cf.du`, [id])).rows;
  const derniere = c.factures[c.factures.length - 1];
  c.facture_jusqu_au = derniere ? iso(derniere.au) : null;
  c.facture_finale = c.factures.some((f) => f.finale);
  c.brouillon_en_attente = c.factures.some((f) => f.statut === 'brouillon');
  return c;
}

locationRouter.get('/contrats/:id', need('location', 'voir'), wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  res.json(await detailContrat(req.params.id));
}));

async function lireContrat(c, b) {
  if (!isUuid(b.client_id)) throw bad('Choisis un client.');
  if (!isUuid(b.engin_id)) throw bad('Choisis un engin.');
  const client = (await c.query('SELECT id, type FROM clients WHERE id = $1 AND actif', [b.client_id])).rows[0];
  if (!client) throw bad('Client introuvable.');
  const engin = (await c.query('SELECT * FROM engins WHERE id = $1 AND actif', [b.engin_id])).rows[0];
  if (!engin) throw bad('Engin introuvable.');
  const mode = ['jour', 'mois', 'heure'].includes(b.mode_tarif) ? b.mode_tarif : 'jour';
  const tarifDefaut = { jour: engin.tarif_jour, mois: engin.tarif_mois, heure: engin.tarif_heure }[mode];
  const prix = nombre(b.prix_unitaire, 'Prix de location', { vide: tarifDefaut == null ? null : Number(tarifDefaut) });
  if (prix == null) throw bad(`Indique le prix de location ${mode === 'heure' ? 'à l\'heure' : mode === 'mois' ? 'au mois' : 'à la journée'}.`);
  const sortie = isDate(b.date_sortie) ? b.date_sortie : new Date().toISOString().slice(0, 10);
  const prevue = isDate(b.date_retour_prevue) ? b.date_retour_prevue : null;
  if (prevue && prevue < sortie) throw bad('La date de retour prévue est avant la date de sortie.');
  const avecOp = b.avec_operateur === true;
  const caution = nombre(b.caution_montant, 'Caution', { vide: engin.caution_defaut == null ? 0 : Number(engin.caution_defaut) });
  const cautionMode = caution > 0 ? (MODES_CAUTION.includes(b.caution_mode) ? b.caution_mode : 'cheque') : null;
  const tva = nombre(b.taux_tva, 'TVA', { vide: 20 });
  if (tva > 100) throw bad('TVA invalide.');
  return {
    client_id: client.id, engin_id: engin.id, chantier: str(b.chantier, 200), mode_tarif: mode, prix_unitaire: money(prix),
    minimum_heures_jour: mode === 'heure' ? nombre(b.minimum_heures_jour, 'Minimum d\'heures') : null,
    avec_operateur: avecOp, prix_operateur_jour: avecOp ? money(nombre(b.prix_operateur_jour, 'Prix opérateur', { vide: Number(engin.tarif_operateur_jour || 0) })) : 0,
    transport_ht: money(nombre(b.transport_ht, 'Transport', { vide: 0 })), taux_tva: tva,
    date_sortie: sortie, date_retour_prevue: prevue,
    compteur_sortie: nombre(b.compteur_sortie, 'Compteur de sortie', { vide: Number(engin.compteur_heures) }),
    caution_montant: money(caution), caution_mode: cautionMode, caution_reference: caution > 0 ? str(b.caution_reference, 80) : null,
    etat_sortie: str(b.etat_sortie, 1000), notes: str(b.notes, 1000),
  };
}

locationRouter.post('/contrats', need('location', 'creer'), wrap(async (req, res) => {
  const id = await tx(async (c) => {
    const v = await lireContrat(c, req.body || {});
    const cols = Object.keys(v);
    return (await c.query(`INSERT INTO contrats_location (${cols.join(', ')}, cree_par) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(',')}, $${cols.length + 1}) RETURNING id`,
      [...Object.values(v), req.ctx.id])).rows[0].id;
  });
  res.status(201).json(await detailContrat(id));
}));

// Tant que l'engin n'est pas sorti, tout se modifie ; ensuite, seuls la date de retour prévue, le chantier et les notes.
locationRouter.put('/contrats/:id', need('location', 'modifier'), wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  const b = req.body || {};
  await tx(async (c) => {
    const cur = (await c.query('SELECT * FROM contrats_location WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!cur) throw notFound();
    if (cur.statut === 'brouillon') {
      const v = await lireContrat(c, b);
      await c.query(`UPDATE contrats_location SET ${Object.keys(v).map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [cur.id, ...Object.values(v)]);
    } else if (cur.statut === 'en_cours') {
      const prevue = isDate(b.date_retour_prevue) ? b.date_retour_prevue : null;
      if (prevue && prevue < iso(cur.date_sortie)) throw bad('La date de retour prévue est avant la date de sortie.');
      await c.query('UPDATE contrats_location SET date_retour_prevue = $2, chantier = $3, notes = $4 WHERE id = $1', [cur.id, prevue, str(b.chantier, 200), str(b.notes, 1000)]);
    } else throw bad('Un contrat clos ou annulé ne se modifie plus.');
  });
  res.json(await detailContrat(req.params.id));
}));

locationRouter.delete('/contrats/:id', need('location', 'supprimer'), wrap(async (req, res) => {
  const c = (await q('SELECT statut FROM contrats_location WHERE id = $1', [req.params.id])).rows[0];
  if (!c) throw notFound();
  if (c.statut !== 'brouillon') throw bad('Seul un contrat pas encore sorti peut être supprimé ; sinon, clôture-le.');
  await q('DELETE FROM contrats_location WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
}));

// Sortie de l'engin : numéro du contrat, compteur de départ, caution encaissée
locationRouter.post('/contrats/:id/sortie', need('location', 'valider'), wrap(async (req, res) => {
  const b = req.body || {};
  const r = await tx(async (c) => {
    const cur = (await c.query('SELECT * FROM contrats_location WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!cur) throw notFound();
    if (cur.statut !== 'brouillon') throw bad('Cet engin est déjà sorti sur ce contrat.');
    const e = (await c.query(`${ESEL} WHERE e.id = $1`, [cur.engin_id])).rows[0];
    if (e.statut === 'loue') throw bad(`${e.code} est déjà loué (contrat ${e.contrat_numero}).`);
    if (e.statut === 'atelier') throw bad(`${e.code} est à l'atelier (${e.ordre_numero}). Termine l'ordre de réparation avant de le louer.`);
    if (e.statut === 'hors_service') throw bad(`${e.code} est marqué hors service.`);
    const date = isDate(b.date_sortie) ? b.date_sortie : iso(cur.date_sortie);
    const compteur = nombre(b.compteur_sortie, 'Compteur de sortie', { vide: cur.compteur_sortie == null ? Number(e.compteur_heures) : Number(cur.compteur_sortie) });
    const numero = (await c.query(`SELECT prochain_numero('contrat_location', $1) AS n`, [date])).rows[0].n;
    await c.query(`UPDATE contrats_location SET statut = 'en_cours', numero = $2, date_sortie = $3, compteur_sortie = $4, etat_sortie = COALESCE($5, etat_sortie),
      caution_statut = CASE WHEN caution_montant > 0 THEN 'encaissee' ELSE 'aucune' END, caution_le = CASE WHEN caution_montant > 0 THEN $3::date END WHERE id = $1`,
      [cur.id, numero, date, compteur, str(b.etat_sortie, 1000)]);
    await c.query('UPDATE engins SET compteur_heures = GREATEST(compteur_heures, $2) WHERE id = $1', [cur.engin_id, compteur]);
    return { numero, code: e.code };
  });
  await journaliser(req.ctx, { action: 'validation', entite: 'contrat_location', entiteId: req.params.id, libelle: `Contrat ${r.numero} : sortie de ${r.code}` });
  res.json(await detailContrat(req.params.id));
}));

// Facture d'une période (brouillon, série FL à la validation) : depuis la dernière facture jusqu'à « au »
async function facturerPeriode(c, cur, { au, compteurAu, finale, ctx }) {
  const precedentes = (await c.query(`SELECT cf.au, cf.compteur_au, cf.finale, d.statut FROM contrat_factures cf JOIN documents_vente d ON d.id = cf.document_id
    WHERE cf.contrat_id = $1 ORDER BY cf.au DESC`, [cur.id])).rows;
  if (precedentes.some((p) => p.statut === 'brouillon')) throw bad('Une facture de ce contrat attend encore sa validation : valide-la ou supprime-la d\'abord.');
  if (precedentes.some((p) => p.finale)) throw bad('La facture finale de ce contrat a déjà été émise.');
  const derniere = precedentes[0];
  const du = derniere ? lendemain(iso(derniere.au)) : iso(cur.date_sortie);
  const compteurDu = derniere?.compteur_au != null ? Number(derniere.compteur_au) : cur.compteur_sortie == null ? null : Number(cur.compteur_sortie);
  const nbJours = au >= du ? jours(du, au) : 0;
  if (!nbJours && !finale) throw bad(`Rien à facturer : la location est déjà facturée jusqu'au ${derniere ? iso(derniere.au).split('-').reverse().join('/') : '—'}.`);
  const fmtD = (d) => d.split('-').reverse().join('/');
  const periode = nbJours ? `du ${fmtD(du)} au ${fmtD(au)}` : '';
  const engin = (await c.query('SELECT code, designation FROM engins WHERE id = $1', [cur.engin_id])).rows[0];
  const lib = `Location ${engin.designation} (${engin.code})`;
  const lignes = [];
  const tva = Number(cur.taux_tva);
  if (nbJours) {
    if (cur.mode_tarif === 'jour') lignes.push({ designation: `${lib} — ${periode}`, quantite: nbJours, unite: 'jour(s)', pu: cur.prix_unitaire });
    else if (cur.mode_tarif === 'mois') lignes.push({ designation: `${lib} — ${periode} (${nbJours} j / 30)`, quantite: round2(nbJours / 30), pu: cur.prix_unitaire });
    else {
      if (compteurAu == null || compteurDu == null) throw bad('Indique le relevé du compteur horaire pour facturer à l\'heure.');
      if (compteurAu < compteurDu) throw bad(`Le compteur (${compteurAu} h) est inférieur au dernier relevé (${compteurDu} h).`);
      let heures = round2(compteurAu - compteurDu);
      const mini = cur.minimum_heures_jour ? round2(Number(cur.minimum_heures_jour) * nbJours) : 0;
      let note = `compteur ${compteurDu} → ${compteurAu} h`;
      if (mini > heures) { note += `, minimum ${cur.minimum_heures_jour} h/jour`; heures = mini; }
      if (heures > 0) lignes.push({ designation: `${lib} — ${periode} (${note})`, quantite: heures, pu: cur.prix_unitaire });
    }
    if (cur.avec_operateur && Number(cur.prix_operateur_jour) > 0) lignes.push({ designation: `Opérateur / chauffeur — ${periode}`, quantite: nbJours, pu: cur.prix_operateur_jour });
  }
  if (finale) {
    if (Number(cur.transport_ht) > 0) lignes.push({ designation: `Transport de l'engin (aller et retour)`, quantite: 1, pu: cur.transport_ht });
    if (Number(cur.carburant_ht) > 0) lignes.push({ designation: `Carburant (gasoil) consommé`, quantite: 1, pu: cur.carburant_ht });
  }
  if (!lignes.length) return null;
  const lv = lignes.filter((l) => l.quantite > 0).map((l, i) => ({ ordre: i, article_id: null, designation: l.designation, quantite: l.quantite, prix_unitaire_ht: Number(l.pu),
    remise_pct: 0, taux_tva: tva, total_ht: round2(l.quantite * Number(l.pu)), cout_unitaire: null }));
  if (!lv.length) return null;
  const t = totaux(lv, 0);
  const d = (await c.query(`INSERT INTO documents_vente (type, activite, date, client_id, reference_client, total_ht, total_tva, total_ttc, notes, retour_stock, cree_par)
    VALUES ('facture', 'location', current_date, $1, $2, $3, $4, $5, $6, FALSE, $7) RETURNING id`,
    [cur.client_id, cur.numero, t.total_ht, t.total_tva, t.total_ttc, cur.chantier ? `Chantier : ${cur.chantier}` : null, ctx.id])).rows[0];
  await enregistrerLignes(c, 'lignes_vente', d.id, lv);
  await c.query(`INSERT INTO contrat_factures (contrat_id, document_id, du, au, compteur_du, compteur_au, finale) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [cur.id, d.id, du, nbJours ? au : du, compteurDu, compteurAu ?? compteurDu, finale]);
  return d.id;
}

// Facturation intermédiaire (location longue) : période jusqu'à la date choisie
locationRouter.post('/contrats/:id/facturer', need('location', 'valider'), wrap(async (req, res) => {
  const b = req.body || {};
  const docId = await tx(async (c) => {
    const cur = (await c.query('SELECT * FROM contrats_location WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!cur) throw notFound();
    if (cur.statut !== 'en_cours') throw bad(cur.statut === 'clos' ? 'Le contrat est clos : sa facture finale a été préparée au retour.' : 'L\'engin n\'est pas encore sorti.');
    const au = isDate(b.au) ? b.au : new Date().toISOString().slice(0, 10);
    if (au < iso(cur.date_sortie)) throw bad('La date de fin de période est avant la sortie de l\'engin.');
    const compteurAu = nombre(b.compteur, 'Compteur');
    const id = await facturerPeriode(c, cur, { au, compteurAu, finale: false, ctx: req.ctx });
    if (compteurAu != null) await c.query('UPDATE engins SET compteur_heures = GREATEST(compteur_heures, $2) WHERE id = $1', [cur.engin_id, compteurAu]);
    return id;
  });
  res.status(201).json({ document_id: docId, contrat: await detailContrat(req.params.id) });
}));

// Retour de l'engin : clôture, compteur, carburant, état ; facture finale préparée en brouillon
locationRouter.post('/contrats/:id/retour', need('location', 'valider'), wrap(async (req, res) => {
  const b = req.body || {};
  const r = await tx(async (c) => {
    const cur = (await c.query('SELECT * FROM contrats_location WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!cur) throw notFound();
    if (cur.statut !== 'en_cours') throw bad('Seul un engin sorti peut être rendu.');
    const enAttente = (await c.query(`SELECT 1 FROM contrat_factures cf JOIN documents_vente d ON d.id = cf.document_id WHERE cf.contrat_id = $1 AND d.statut = 'brouillon'`, [cur.id])).rows[0];
    if (enAttente) throw bad('Une facture de ce contrat attend encore sa validation : valide-la ou supprime-la avant le retour.');
    const date = isDate(b.date_retour) ? b.date_retour : new Date().toISOString().slice(0, 10);
    if (date < iso(cur.date_sortie)) throw bad('La date de retour est avant la date de sortie.');
    const compteur = nombre(b.compteur_retour, 'Compteur de retour');
    if (cur.mode_tarif === 'heure' && compteur == null) throw bad('Indique le compteur horaire au retour.');
    if (compteur != null && cur.compteur_sortie != null && compteur < Number(cur.compteur_sortie)) throw bad(`Le compteur de retour est inférieur au compteur de sortie (${cur.compteur_sortie} h).`);
    const carburant = money(nombre(b.carburant_ht, 'Carburant', { vide: 0 }));
    await c.query(`UPDATE contrats_location SET statut = 'clos', date_retour = $2, compteur_retour = $3, carburant_ht = $4, etat_retour = $5 WHERE id = $1`,
      [cur.id, date, compteur, carburant, str(b.etat_retour, 1000)]);
    if (compteur != null) await c.query('UPDATE engins SET compteur_heures = GREATEST(compteur_heures, $2) WHERE id = $1', [cur.engin_id, compteur]);
    const maj = { ...cur, carburant_ht: carburant };
    const docId = await facturerPeriode(c, maj, { au: date, compteurAu: compteur, finale: true, ctx: req.ctx });
    return { numero: cur.numero, docId };
  });
  await journaliser(req.ctx, { action: 'modification', entite: 'contrat_location', entiteId: req.params.id, libelle: `Contrat ${r.numero} : retour de l'engin, contrat clos` });
  res.json({ document_id: r.docId, contrat: await detailContrat(req.params.id) });
}));

// Caution : restituée au client ou retenue (dégâts, impayé) — hors chiffre d'affaires
locationRouter.post('/contrats/:id/caution', need('location', 'valider'), wrap(async (req, res) => {
  const statut = req.body?.statut;
  if (!['restituee', 'retenue'].includes(statut)) throw bad('Choisis : caution restituée ou retenue.');
  const cur = (await q('SELECT numero, caution_statut, caution_montant FROM contrats_location WHERE id = $1', [req.params.id])).rows[0];
  if (!cur) throw notFound();
  if (cur.caution_statut !== 'encaissee') throw bad('Aucune caution en cours sur ce contrat.');
  await q(`UPDATE contrats_location SET caution_statut = $2, caution_le = current_date, notes = concat_ws(E'\\n', notes, $3::text) WHERE id = $1`,
    [req.params.id, statut, str(req.body?.motif, 300) && `Caution ${statut === 'retenue' ? 'retenue' : 'restituée'} : ${str(req.body.motif, 300)}`]);
  await journaliser(req.ctx, { action: 'modification', entite: 'contrat_location', entiteId: req.params.id,
    libelle: `Contrat ${cur.numero} : caution de ${Number(cur.caution_montant).toFixed(2)} Dhs ${statut === 'retenue' ? 'retenue' : 'restituée'}` });
  res.json(await detailContrat(req.params.id));
}));

locationRouter.post('/contrats/:id/annuler', need('location', 'modifier'), wrap(async (req, res) => {
  const cur = (await q('SELECT statut, numero FROM contrats_location WHERE id = $1', [req.params.id])).rows[0];
  if (!cur) throw notFound();
  if (cur.statut !== 'en_cours') throw bad('Seul un contrat en cours peut être annulé (un brouillon se supprime).');
  const f = (await q('SELECT count(*)::int AS n FROM contrat_factures WHERE contrat_id = $1', [req.params.id])).rows[0].n;
  if (f) throw bad('Ce contrat a déjà des factures : enregistre plutôt le retour de l\'engin.');
  await q(`UPDATE contrats_location SET statut = 'annule', notes = concat_ws(E'\\n', notes, $2::text) WHERE id = $1`, [req.params.id, str(req.body?.motif, 300) && 'Annulé : ' + str(req.body.motif, 300)]);
  await journaliser(req.ctx, { action: 'annulation', entite: 'contrat_location', entiteId: req.params.id, libelle: `Contrat ${cur.numero} annulé` });
  res.json(await detailContrat(req.params.id));
}));

locationRouter.get('/contrats/:id/pdf', need('location', 'voir'), wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  const c = await detailContrat(req.params.id);
  const buf = await pdfContrat(c);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${c.numero || 'contrat-brouillon'}.pdf"`);
  res.send(buf);
}));

// ---------------------------------------------------------------- Photos des engins et logos des marques
// Image envoyée en « data URL » (redimensionnée par le navigateur) ; 2 Mo au plus.
export function lireImage(dataUrl, types) {
  const m = /^data:(image\/[a-z+]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m || !types.includes(m[1])) throw bad('Image invalide (JPEG, PNG ou WebP).');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 2 * 1024 * 1024) throw bad('Image trop lourde (2 Mo au plus).');
  return { type: m[1], buf };
}
export const envoyerImage = (res, row) => {
  if (!row) throw notFound();
  res.setHeader('Content-Type', row.type);
  res.setHeader('Cache-Control', 'private, max-age=86400');
  if (row.type === 'image/svg+xml') res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
  res.send(row.data);
};
locationRouter.get('/engins/:id/photo', lectureParc, wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  envoyerImage(res, (await q('SELECT data, type FROM engin_photos WHERE engin_id = $1', [req.params.id])).rows[0]);
}));
locationRouter.put('/engins/:id/photo', need('parc', 'modifier'), wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  const img = lireImage(req.body?.image, ['image/jpeg', 'image/png', 'image/webp']);
  if (!(await q('SELECT 1 FROM engins WHERE id = $1', [req.params.id])).rowCount) throw notFound();
  await q(`INSERT INTO engin_photos (engin_id, data, type) VALUES ($1,$2,$3) ON CONFLICT (engin_id) DO UPDATE SET data = $2, type = $3, maj = now()`, [req.params.id, img.buf, img.type]);
  res.json({ ok: true });
}));
locationRouter.delete('/engins/:id/photo', need('parc', 'modifier'), wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  await q('DELETE FROM engin_photos WHERE engin_id = $1', [req.params.id]);
  res.json({ ok: true });
}));
locationRouter.get('/marques-engin', lectureParc, wrap(async (_req, res) => {
  res.json((await q('SELECT cle, nom, maj FROM marques_engin ORDER BY nom')).rows);
}));
locationRouter.get('/marques-engin/:cle/logo', lectureParc, wrap(async (req, res) => {
  envoyerImage(res, (await q('SELECT logo AS data, type FROM marques_engin WHERE cle = $1', [String(req.params.cle).toLowerCase().trim()])).rows[0]);
}));
locationRouter.put('/marques-engin/logo', need('parc', 'modifier'), wrap(async (req, res) => {
  const nom = str(req.body?.nom, 60);
  if (!nom) throw bad('Indique la marque.');
  const img = lireImage(req.body?.image, ['image/jpeg', 'image/png', 'image/webp']);
  await q(`INSERT INTO marques_engin (cle, nom, logo, type) VALUES (lower($1), $1, $2, $3) ON CONFLICT (cle) DO UPDATE SET nom = $1, logo = $2, type = $3, maj = now()`, [nom.trim(), img.buf, img.type]);
  res.json({ ok: true });
}));
