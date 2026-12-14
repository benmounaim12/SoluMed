import { Router } from 'express';
import { q } from '../db.js';
import { wrap } from '../util.js';
import { can } from '../perms.js';

export const accueilRouter = Router();

// Écran d'accueil : chiffres du jour et raccourcis, chacun limité à ce que le rôle peut voir.
accueilRouter.get('/accueil', wrap(async (req, res) => {
  const ctx = req.ctx, out = {};
  if (can(ctx, 'ventes', 'voir') || can(ctx, 'comptoir', 'voir')) {
    out.jour = (await q(`SELECT count(*) FILTER (WHERE d.type = 'ticket')::int AS tickets,
        COALESCE(sum(d.total_ttc) FILTER (WHERE d.type = 'ticket' OR (d.type = 'facture' AND NOT EXISTS (SELECT 1 FROM documents_vente_liens k JOIN documents_vente t ON t.id = k.source_id WHERE k.cible_id = d.id AND t.type = 'ticket'))), 0)
          - COALESCE(sum(d.total_ttc) FILTER (WHERE d.type = 'avoir'), 0) AS ventes_ttc,
        count(*) FILTER (WHERE d.type = 'facture')::int AS factures
      FROM documents_vente d WHERE d.statut = 'valide' AND d.date = current_date`)).rows[0];
    out.caisse = (await q(`SELECT s.ouverte_le, s.fond_initial, u.nom AS par FROM caisse_sessions s JOIN utilisateurs u ON u.id = s.ouverte_par WHERE s.fermee_le IS NULL`)).rows[0] || null;
  }
  if (can(ctx, 'ventes', 'voir') || can(ctx, 'reglements', 'voir')) {
    out.encours = (await q(`SELECT COALESCE(sum(total_ttc - avoirs - regle), 0) AS total, count(*) FILTER (WHERE total_ttc - avoirs - regle > 0.004)::int AS nb,
        count(*) FILTER (WHERE total_ttc - avoirs - regle > 0.004 AND echeance < current_date)::int AS echues FROM v_factures_vente`)).rows[0];
    out.brouillons = (await q(`SELECT count(*)::int AS n FROM documents_vente WHERE statut = 'brouillon' AND type <> 'ticket'`)).rows[0].n;
  }
  if (can(ctx, 'articles', 'voir')) {
    out.stock = (await q(`SELECT count(*)::int AS articles, COALESCE(sum(s.quantite) FILTER (WHERE s.quantite > 0), 0) AS pieces,
        count(*) FILTER (WHERE a.actif AND s.quantite <= a.stock_min)::int AS alertes, count(*) FILTER (WHERE a.actif AND s.quantite <= 0)::int AS ruptures
      FROM articles a JOIN v_stock s ON s.article_id = a.id WHERE a.actif`)).rows[0];
    out.familles = (await q(`SELECT f.id, f.libelle, count(a.id)::int AS n FROM familles f JOIN articles a ON a.famille_id = f.id AND a.actif GROUP BY f.id ORDER BY n DESC, f.libelle LIMIT 10`)).rows;
    out.constructeurs = (await q(`SELECT r.marque, count(DISTINCT r.article_id)::int AS n FROM article_references r JOIN articles a ON a.id = r.article_id AND a.actif
      WHERE r.marque IS NOT NULL GROUP BY r.marque
      UNION SELECT v.marque, count(DISTINCT c.article_id)::int FROM vehicules v JOIN article_compatibilites c ON c.vehicule_id = v.id GROUP BY v.marque
      ORDER BY n DESC LIMIT 12`)).rows.reduce((acc, x) => { const e = acc.find((y) => y.marque === x.marque); if (e) e.n = Math.max(e.n, x.n); else acc.push(x); return acc; }, []);
    out.alertes = (await q(`SELECT a.id, a.reference, a.designation, s.quantite AS stock, a.stock_min FROM articles a JOIN v_stock s ON s.article_id = a.id
      WHERE a.actif AND s.quantite <= a.stock_min ORDER BY s.quantite, a.reference LIMIT 6`)).rows;
  }
  if (can(ctx, 'ventes', 'voir'))
    out.derniers = (await q(`SELECT d.id, d.type, d.numero, d.statut, d.date, d.total_ttc, c.nom AS client FROM documents_vente d JOIN clients c ON c.id = d.client_id
      ORDER BY d.cree_le DESC LIMIT 6`)).rows;
  res.json(out);
}));

// Compteurs des gros boutons de l'en-tête (Location, Atelier), selon les droits
accueilRouter.get('/activites/compteurs', wrap(async (req, res) => {
  const out = {};
  if (can(req.ctx, 'location', 'voir'))
    out.location = (await q(`SELECT (SELECT count(*) FROM engins WHERE actif)::int AS engins,
        (SELECT count(*) FROM contrats_location WHERE statut = 'en_cours')::int AS loues,
        (SELECT count(*) FROM contrats_location WHERE statut = 'en_cours' AND date_retour_prevue < current_date)::int AS retards,
        (SELECT count(*) FROM contrats_location WHERE statut = 'brouillon')::int AS a_sortir`)).rows[0];
  if (can(req.ctx, 'voyages', 'voir'))
    out.voyages = (await q(`SELECT count(*) FILTER (WHERE date = current_date AND statut <> 'annule')::int AS jour,
        count(*) FILTER (WHERE statut = 'livre' AND document_id IS NULL)::int AS a_facturer FROM voyages`)).rows[0];
  if (can(req.ctx, 'atelier', 'voir'))
    out.atelier = (await q(`SELECT count(*) FILTER (WHERE statut IN ('ouvert', 'en_cours'))::int AS en_cours,
        count(*) FILTER (WHERE statut = 'termine' AND pour = 'client')::int AS a_facturer FROM ordres_reparation`)).rows[0];
  res.json(out);
}));
