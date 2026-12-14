// Synthèse pour le portail du groupe (groupe.jalili.ma) — lecture seule.
// Accès par jeton partagé (variable GROUPE_TOKEN) : sans jeton configuré, la route n'existe pas.
import { Router } from 'express';
import { timingSafeEqual, createHash } from 'node:crypto';
import { q } from '../db.js';
import { wrap, isDate, round2 } from '../util.js';

export const groupeRouter = Router();

const h = (s) => createHash('sha256').update(String(s)).digest();
export function jetonGroupe(req, res, next) {
  const attendu = process.env.GROUPE_TOKEN;
  if (!attendu || attendu.length < 32) return res.status(404).json({ error: 'Route inconnue.' });
  const recu = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!recu || !timingSafeEqual(h(recu), h(attendu))) return res.status(401).json({ error: 'Jeton invalide.' });
  res.setHeader('Cache-Control', 'no-store');
  next();
}

const n = (x) => round2(Number(x || 0));
const DOCS = `SELECT d.* FROM documents_vente d WHERE d.statut = 'valide' AND (d.type IN ('ticket','avoir')
    OR (d.type = 'facture' AND NOT EXISTS (SELECT 1 FROM documents_vente_liens k JOIN documents_vente t ON t.id = k.source_id WHERE k.cible_id = d.id AND t.type = 'ticket')))`;
const SIGNE_DOC = `CASE d.type WHEN 'avoir' THEN -1 ELSE 1 END`;
const SIGNE_OP = `CASE WHEN o.sens = 'credit' THEN o.montant ELSE -o.montant END`;
const ACTIVITES = { magasin: 'Magasin', location: 'Location d\'engins', atelier: 'Atelier', voyage: 'Tout-venant' };

groupeRouter.get('/groupe/synthese', jetonGroupe, wrap(async (req, res) => {
  const au = isDate(req.query.au) ? req.query.au : new Date().toISOString().slice(0, 10);
  const du = isDate(req.query.du) ? req.query.du : au.slice(0, 8) + '01';
  const soc = (await q(`SELECT raison_sociale, ville FROM parametres_societe WHERE id = 1`)).rows[0] || {};
  const voyagesExiste = (await q(`SELECT to_regclass('voyages') IS NOT NULL AS ok`)).rows[0].ok;

  // Trésorerie : soldes des banques et caisses
  const comptes = (await q(`SELECT c.nom, c.type,
      round(c.solde_initial + COALESCE(sum(${SIGNE_OP}) FILTER (WHERE NOT o.annulee AND o.date_operation >= c.date_solde_initial), 0), 2)::float AS solde,
      count(o.id) FILTER (WHERE NOT o.annulee AND NOT o.rapproche AND c.type = 'banque')::int AS a_rapprocher
    FROM comptes_bancaires c LEFT JOIN operations_bancaires o ON o.compte_id = c.id WHERE c.actif GROUP BY c.id ORDER BY c.type, c.principal DESC, c.nom`)).rows;

  // Chiffre d'affaires facturé HT (factures + tickets − avoirs), par activité et sur 12 mois
  const parAct = (await q(`SELECT d.activite, COALESCE(sum(${SIGNE_DOC} * d.total_ht), 0) AS ca FROM (${DOCS}) d WHERE d.date BETWEEN $1 AND $2 GROUP BY d.activite`, [du, au])).rows;
  const mensuel = (await q(`SELECT to_char(m, 'YYYY-MM') AS mois, COALESCE((SELECT sum(${SIGNE_DOC} * d.total_ht) FROM (${DOCS}) d WHERE date_trunc('month', d.date) = m), 0) AS montant
    FROM generate_series(date_trunc('month', $1::date) - interval '11 months', date_trunc('month', $1::date), interval '1 month') m ORDER BY m`, [au])).rows;
  const encaisse = (await q(`SELECT COALESCE(sum(montant), 0) AS m FROM reglements WHERE sens = 'client' AND statut <> 'impaye' AND date BETWEEN $1 AND $2`, [du, au])).rows[0].m;

  const encours = (await q(`SELECT COALESCE(sum(total_ttc - avoirs - regle), 0) AS total,
      COALESCE(sum(total_ttc - avoirs - regle) FILTER (WHERE echeance < current_date), 0) AS echu,
      count(*) FILTER (WHERE echeance < current_date AND total_ttc - avoirs - regle > 0.004)::int AS nb_echues FROM v_factures_vente`)).rows[0];
  const dettes = (await q(`SELECT COALESCE(sum(total_ttc - regle), 0) AS total, COALESCE(sum(total_ttc - regle) FILTER (WHERE echeance < current_date), 0) AS echu
    FROM v_factures_achat`)).rows[0];

  const loc = (await q(`SELECT (SELECT count(*) FROM engins WHERE actif)::int AS parc,
      (SELECT count(*) FROM contrats_location WHERE statut = 'en_cours')::int AS loues,
      (SELECT count(*) FROM contrats_location WHERE statut = 'en_cours' AND date_retour_prevue < current_date)::int AS retards`)).rows[0];

  const indicateurs = [];
  const alertes = [];
  if (voyagesExiste) {
    const v = (await q(`SELECT count(*) FILTER (WHERE statut <> 'annule')::int AS nb,
        COALESCE(sum(quantite * prix_unitaire) FILTER (WHERE statut <> 'annule'), 0) AS ca,
        COALESCE(sum(quantite * prix_unitaire - cout_materiau - prime_chauffeur - cout_transport_st) FILTER (WHERE statut <> 'annule'), 0) AS marge
      FROM voyages WHERE date BETWEEN $1 AND $2`, [du, au])).rows[0];
    const af = (await q(`SELECT count(*)::int AS nb, COALESCE(sum(quantite * prix_unitaire), 0) AS ht FROM voyages WHERE statut = 'livre' AND document_id IS NULL`)).rows[0];
    indicateurs.push({ libelle: 'Voyages livrés', valeur: v.nb, note: `${n(v.ca).toLocaleString('fr-FR')} Dhs HT · marge ${n(v.marge).toLocaleString('fr-FR')} Dhs` });
    indicateurs.push({ libelle: 'Voyages à facturer', valeur: af.nb, note: `${n(af.ht).toLocaleString('fr-FR')} Dhs HT` });
    if (af.nb) alertes.push({ niveau: 'orange', texte: `${af.nb} voyage(s) livrés non facturés (${n(af.ht).toLocaleString('fr-FR')} Dhs HT)`, lien: '/voyages' });
  } else {
    const st = (await q(`SELECT COALESCE(sum(s.quantite * a.cmup) FILTER (WHERE s.quantite > 0), 0) AS valeur,
        count(*) FILTER (WHERE a.actif AND s.quantite <= 0 AND a.stock_min > 0)::int AS ruptures
      FROM articles a JOIN v_stock s ON s.article_id = a.id`)).rows[0];
    indicateurs.push({ libelle: 'Valeur du stock', valeur: n(st.valeur), unite: 'Dhs', note: 'au coût moyen' });
    if (st.ruptures) alertes.push({ niveau: 'orange', texte: `${st.ruptures} article(s) en rupture de stock`, lien: '/stock' });
    const at = (await q(`SELECT count(*) FILTER (WHERE statut IN ('ouvert', 'en_cours'))::int AS en_cours FROM ordres_reparation`)).rows[0];
    indicateurs.push({ libelle: 'Ordres de réparation en cours', valeur: at.en_cours });
  }
  indicateurs.push({ libelle: 'Engins loués', valeur: `${loc.loues} / ${loc.parc}` });
  if (loc.retards) alertes.push({ niveau: 'rouge', texte: `${loc.retards} engin(s) en retour de location en retard`, lien: '/locations' });
  if (encours.nb_echues) alertes.push({ niveau: 'rouge', texte: `${encours.nb_echues} facture(s) client échue(s) : ${n(encours.echu).toLocaleString('fr-FR')} Dhs`, lien: '/reglements' });
  const aRappr = comptes.reduce((s, c) => s + c.a_rapprocher, 0);
  if (aRappr) alertes.push({ niveau: 'gris', texte: `${aRappr} opération(s) bancaire(s) à rapprocher`, lien: '/banque' });

  const total = (t) => n(comptes.filter((c) => c.type === t).reduce((s, c) => s + c.solde, 0));
  res.json({
    version: 1, application: voyagesExiste ? 'solumed' : 'jaya', societe: soc.raison_sociale, ville: soc.ville, genere_le: new Date().toISOString(),
    periode: { du, au },
    tresorerie: { total: n(total('banque') + total('caisse')), banques: total('banque'), caisses: total('caisse'), comptes: comptes.map(({ nom, type, solde }) => ({ nom, type, solde })) },
    activite: { libelle: 'Chiffre d\'affaires facturé HT', montant: n(parAct.reduce((s, r) => s + Number(r.ca), 0)),
      detail: parAct.filter((r) => Number(r.ca)).map((r) => ({ libelle: ACTIVITES[r.activite] || r.activite, montant: n(r.ca) })) },
    mensuel_libelle: 'CA facturé HT', encaissements: n(encaisse),
    mensuel: mensuel.map((m) => ({ mois: m.mois, montant: n(m.montant) })),
    encours_clients: { total: n(encours.total), echu: n(encours.echu) },
    dettes_fournisseurs: { total: n(dettes.total), echu: n(dettes.echu) },
    indicateurs, alertes,
  });
}));
