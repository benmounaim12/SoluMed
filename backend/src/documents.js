// Logique commune aux documents de vente : lignes, totaux, sorties de stock, validation.
import { bad, round2, money, str, isUuid, HttpError } from './util.js';
import { can } from './perms.js';
import { toCardinal } from 'n2words/fr';

export const TYPES_VENTE = ['devis', 'commande', 'bl', 'facture', 'avoir', 'ticket'];
export const LIBELLE_TYPE = { devis: 'Devis', commande: 'Bon de commande', bl: 'Bon de livraison', facture: 'Facture', avoir: 'Avoir', ticket: 'Ticket',
  commande_fournisseur: 'Commande fournisseur', reception: 'Bon de réception', facture_fournisseur: 'Facture fournisseur' };

// Transformations autorisées : source → cibles
export const TRANSFORMATIONS = { devis: ['commande', 'bl', 'facture'], commande: ['bl', 'facture'], bl: ['facture'], ticket: ['facture'], facture: ['avoir'] };

export const montantEnLettres = (n) => {
  const v = Math.round(Math.abs(Number(n) || 0) * 100), dh = Math.floor(v / 100), cts = v % 100;
  let s = `${toCardinal(dh)} dirham${dh > 1 ? 's' : ''}`;
  if (cts) s += ` et ${toCardinal(cts)} centime${cts > 1 ? 's' : ''}`;
  return s;
};

export const ajouterJours = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + Number(n || 0)); return d.toISOString().slice(0, 10); };

// Lit et complète les lignes envoyées : désignation, prix et TVA de l'article par défaut ; total HT de la ligne.
export async function lireLignes(c, lignes, { remiseDefaut = 0, tvaDefaut = 20, prixChamp = 'prix_vente_ht' } = {}) {
  if (!Array.isArray(lignes) || !lignes.length) throw bad('Ajoute au moins une ligne.');
  if (lignes.length > 300) throw bad('300 lignes maximum par document.');
  const out = [];
  for (const [i, l] of lignes.entries()) {
    let art = null;
    if (l.article_id) {
      if (!isUuid(l.article_id)) throw bad(`Ligne ${i + 1} : article invalide.`);
      art = (await c.query(`SELECT id, reference, designation, ${prixChamp} AS prix, taux_tva, prix_achat, actif FROM articles WHERE id = $1`, [l.article_id])).rows[0];
      if (!art) throw bad(`Ligne ${i + 1} : article introuvable.`);
    }
    const quantite = Number(l.quantite);
    const pu = l.prix_unitaire_ht === '' || l.prix_unitaire_ht == null ? (art ? art.prix : NaN) : money(l.prix_unitaire_ht);
    const remise = l.remise_pct === '' || l.remise_pct == null ? remiseDefaut : Number(l.remise_pct);
    const tva = l.taux_tva === '' || l.taux_tva == null ? (art ? art.taux_tva : tvaDefaut) : Number(l.taux_tva);
    const designation = str(l.designation, 300) || (art ? `${art.designation}` : null);
    if (!designation) throw bad(`Ligne ${i + 1} : indique une désignation.`);
    if (!(quantite > 0)) throw bad(`Ligne ${i + 1} : quantité invalide.`);
    if (!(pu >= 0)) throw bad(`Ligne ${i + 1} : prix invalide.`);
    if (!(remise >= 0 && remise <= 100)) throw bad(`Ligne ${i + 1} : remise invalide.`);
    if (!(tva >= 0 && tva <= 100)) throw bad(`Ligne ${i + 1} : TVA invalide.`);
    out.push({ ordre: i, article_id: art ? art.id : null, reference: art?.reference, prix_achat: art?.prix_achat, designation, quantite, prix_unitaire_ht: pu,
      remise_pct: remise, taux_tva: tva, total_ht: round2(quantite * pu * (1 - remise / 100)), cout_unitaire: l.cout_unitaire ?? null });
  }
  return out;
}

export function totaux(lignes, remiseGlobale = 0) {
  const k = 1 - (Number(remiseGlobale) || 0) / 100;
  const parTaux = {};
  let ht = 0;
  for (const l of lignes) {
    const base = round2(l.total_ht * k);
    ht += base;
    parTaux[l.taux_tva] = round2((parTaux[l.taux_tva] || 0) + base);
  }
  const tva = Object.entries(parTaux).map(([taux, base]) => ({ taux: Number(taux), base, tva: round2(base * Number(taux) / 100) }));
  const total_ht = round2(ht), total_tva = round2(tva.reduce((s, x) => s + x.tva, 0));
  return { total_ht, total_tva, total_ttc: round2(total_ht + total_tva), tva };
}

export async function enregistrerLignes(c, table, docId, lignes) {
  await c.query(`DELETE FROM ${table} WHERE document_id = $1`, [docId]);
  for (const l of lignes) {
    if (table === 'lignes_vente')
      await c.query(`INSERT INTO lignes_vente (document_id, ordre, article_id, designation, quantite, prix_unitaire_ht, remise_pct, taux_tva, total_ht, cout_unitaire)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [docId, l.ordre, l.article_id, l.designation, l.quantite, l.prix_unitaire_ht, l.remise_pct, l.taux_tva, l.total_ht, l.cout_unitaire]);
    else
      await c.query(`INSERT INTO lignes_achat (document_id, ordre, article_id, quantite, prix_unitaire_ht, remise_pct, taux_tva, total_ht)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [docId, l.ordre, l.article_id, l.quantite, l.prix_unitaire_ht, l.remise_pct, l.taux_tva, l.total_ht]);
  }
}

// Ventes sous le prix d'achat : dérogation obligatoire
export function controlerPrix(lignes, ctx, derogation) {
  const sous = lignes.filter((l) => l.article_id && l.prix_achat > 0 && l.prix_unitaire_ht * (1 - l.remise_pct / 100) < l.prix_achat);
  if (!sous.length) return null;
  if (derogation && can(ctx, 'derogations', 'valider')) return `vente sous le prix d'achat (${sous.map((l) => l.reference).join(', ')})`;
  throw new HttpError(409, `Prix net inférieur au prix d'achat pour ${sous.map((l) => l.reference).join(', ')}. Une dérogation est nécessaire.`);
}

// Sortie de stock pour les lignes d'un document (BL ou ticket). Verrouille les articles pour éviter deux ventes simultanées du dernier exemplaire.
export async function sortirStock(c, { docId, type, lignes, ctx, derogation }) {
  const param = (await c.query('SELECT vente_sans_stock FROM parametres_societe WHERE id = 1')).rows[0];
  const parArticle = new Map();
  for (const l of lignes) if (l.article_id) parArticle.set(l.article_id, (parArticle.get(l.article_id) || 0) + Number(l.quantite));
  const manques = [];
  for (const [articleId, qte] of parArticle) {
    const a = (await c.query('SELECT reference, cmup FROM articles WHERE id = $1 FOR UPDATE', [articleId])).rows[0];
    const stock = Number((await c.query('SELECT COALESCE(sum(quantite), 0) AS s FROM mouvements_stock WHERE article_id = $1', [articleId])).rows[0].s);
    if (stock < qte) manques.push(`${a.reference} (${stock} disponible, ${qte} demandé)`);
    await c.query(`INSERT INTO mouvements_stock (article_id, type, quantite, cout_unitaire, document_vente_id, utilisateur_id) VALUES ($1,$2,$3,$4,$5,$6)`,
      [articleId, type === 'ticket' ? 'ticket' : 'livraison', -qte, a.cmup, docId, ctx.id]);
    await c.query('UPDATE lignes_vente SET cout_unitaire = $3 WHERE document_id = $1 AND article_id = $2', [docId, articleId, a.cmup]);
  }
  if (!manques.length) return null;
  if (param.vente_sans_stock && derogation && can(ctx, 'derogations', 'valider')) return `sortie sans stock suffisant : ${manques.join(', ')}`;
  throw new HttpError(409, `Stock insuffisant : ${manques.join(', ')}.${param.vente_sans_stock ? ' Une dérogation est possible.' : ''}`);
}

// Solde client = factures − avoirs − règlements (hors impayés et hors encaissements de tickets non facturés)
export async function soldeClient(c, clientId) {
  return Number((await c.query(`SELECT
     COALESCE((SELECT sum(CASE d.type WHEN 'facture' THEN d.total_ttc ELSE -d.total_ttc END) FROM documents_vente d
               WHERE d.client_id = $1 AND d.statut = 'valide' AND d.type IN ('facture','avoir')), 0)
   - COALESCE((SELECT sum(r.montant) FROM reglements r WHERE r.client_id = $1 AND r.statut <> 'impaye'), 0)
   + COALESCE((SELECT sum(i.montant) FROM imputations i JOIN reglements r ON r.id = i.reglement_id JOIN documents_vente t ON t.id = i.document_vente_id
               WHERE r.client_id = $1 AND r.statut <> 'impaye' AND t.type = 'ticket'), 0) AS s`, [clientId])).rows[0].s);
}
