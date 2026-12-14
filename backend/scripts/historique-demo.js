// Douze mois d'activité fictive pour la démonstration : tickets, factures (avec BL), règlements,
// réapprovisionnements mensuels. Déterministe (même résultat à chaque chargement).
import { totaux, ajouterJours } from '../src/documents.js';
import { round2 } from '../src/util.js';

function alea(graine) {   // mulberry32
  let a = graine >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const iso = (d) => d.toISOString().slice(0, 10);

export async function historiqueDemo(c) {
  const r = alea(2026);
  const entre = (a, b) => a + Math.floor(r() * (b - a + 1));
  const choix = (l) => l[Math.floor(r() * l.length)];
  const gerant = (await c.query(`SELECT id FROM utilisateurs WHERE email = 'gerant@exemple.ma'`)).rows[0].id;
  const caissier = (await c.query(`SELECT id FROM utilisateurs WHERE email = 'caisse@exemple.ma'`)).rows[0].id;
  const comptoir = (await c.query(`SELECT id FROM clients WHERE type = 'comptoir'`)).rows[0];
  const pros = (await c.query(`SELECT * FROM clients WHERE type = 'professionnel' ORDER BY code`)).rows;
  const fournisseur = (await c.query(`SELECT id FROM fournisseurs ORDER BY code LIMIT 1`)).rows[0];
  const arts = (await c.query(`SELECT a.*, s.quantite AS stock FROM articles a JOIN v_stock s ON s.article_id = a.id`)).rows;
  // articles les plus stockés (et vendables) : ventes de comptoir ; un éventail plus large pour les factures d'atelier
  const vendables = arts.filter((a) => Number(a.prix_vente_ht) > 0 && Number(a.stock) >= 2).sort((x, y) => Number(y.stock) - Number(x.stock));
  const rapides = vendables.slice(0, 8);
  const atelier = vendables.slice(0, 24);

  const auj = new Date(); auj.setUTCHours(0, 0, 0, 0);
  const debut = new Date(Date.UTC(auj.getUTCFullYear(), auj.getUTCMonth() - 11, 1));
  // stock d'avant l'historique : on l'antidate pour que les ventes passées soient couvertes
  await c.query(`UPDATE mouvements_stock SET date = $1 WHERE type = 'initial'`, [new Date(debut.getTime() - 86400000)]);

  const ligne = (a, q, remise = 0) => ({ article_id: a.id, designation: a.designation, quantite: q, prix_unitaire_ht: Number(a.prix_vente_ht), remise_pct: remise,
    taux_tva: Number(a.taux_tva), total_ht: round2(q * a.prix_vente_ht * (1 - remise / 100)), cout_unitaire: Number(a.cmup) });

  // 1. Générer les événements, puis les numéroter dans l'ordre chronologique
  const evts = [];
  for (let m = 0; m < 12; m++) {
    const d0 = new Date(Date.UTC(debut.getUTCFullYear(), debut.getUTCMonth() + m, 1));
    const fin = new Date(Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth() + 1, 0));
    const dernier = fin > auj ? new Date(auj.getTime() - 86400000) : fin;
    if (dernier < d0) continue;
    const jours = Math.round((dernier - d0) / 86400000) + 1;
    const elan = 0.8 + m * 0.035;                       // activité en légère hausse sur l'année
    const vendus = {};
    const prendre = (a, q) => { const deja = vendus[a.id] || 0; const max = Math.floor(Number(a.stock) * 0.7) - deja; const qq = Math.min(q, max); if (qq > 0) vendus[a.id] = deja + qq; return qq; };
    const date = () => iso(new Date(d0.getTime() + entre(0, jours - 1) * 86400000));
    for (let i = 0, n = Math.round(entre(18, 26) * elan * jours / 30); i < n; i++) {
      const lignes = [];
      for (let k = 0, nl = entre(1, 2); k < nl; k++) { const a = choix(rapides); if (lignes.some((l) => l.article_id === a.id)) continue; const q = prendre(a, entre(1, 2)); if (q) lignes.push(ligne(a, q)); }
      if (lignes.length) evts.push({ type: 'ticket', date: date(), client: comptoir, lignes, mode: r() < 0.75 ? 'especes' : 'carte' });
    }
    for (let i = 0, n = Math.round(entre(5, 8) * elan * jours / 30); i < n; i++) {
      const cl = choix(pros), lignes = [];
      for (let k = 0, nl = entre(1, 3); k < nl; k++) { const a = choix(atelier); if (lignes.some((l) => l.article_id === a.id)) continue; const q = prendre(a, entre(1, Number(a.stock) >= 10 ? 4 : 1)); if (q) lignes.push(ligne(a, q, Number(cl.remise_defaut))); }
      if (r() < 0.3) lignes.push({ article_id: null, designation: 'Main-d\'œuvre montage', quantite: 1, prix_unitaire_ht: entre(3, 12) * 50, remise_pct: 0, taux_tva: 20, total_ht: 0, cout_unitaire: null });
      lignes.forEach((l) => { if (!l.article_id) l.total_ht = l.prix_unitaire_ht; });
      if (lignes.some((l) => l.article_id)) evts.push({ type: 'facture', date: date(), client: cl, lignes });
    }
    if (Object.keys(vendus).length) evts.push({ type: 'reception', date: iso(dernier), vendus });
  }
  evts.sort((a, b) => a.date.localeCompare(b.date) || (a.type === 'reception') - (b.type === 'reception'));

  const insererVente = async (type, e, numero, t, extra = {}) => (await c.query(`INSERT INTO documents_vente (type, numero, statut, date, echeance, client_id, total_ht, total_tva, total_ttc,
      mode_paiement, montant_recu, notes, cree_par, valide_par, cree_le, valide_le) VALUES ($1,$2,'valide',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,$13,$13) RETURNING id`,
    [type, numero, e.date, extra.echeance || null, e.client.id, t.total_ht, t.total_tva, t.total_ttc, extra.mode || null, extra.recu || null, extra.notes || null,
      type === 'ticket' ? caissier : gerant, `${e.date}T${String(entre(8, 18)).padStart(2, '0')}:${String(entre(0, 59)).padStart(2, '0')}:00Z`])).rows[0].id;
  const lignesVente = async (id, lignes) => { for (const [i, l] of lignes.entries())
    await c.query(`INSERT INTO lignes_vente (document_id, ordre, article_id, designation, quantite, prix_unitaire_ht, remise_pct, taux_tva, total_ht, cout_unitaire) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [id, i, l.article_id, l.designation, l.quantite, l.prix_unitaire_ht, l.remise_pct, l.taux_tva, l.total_ht, l.cout_unitaire]); };
  const sortie = async (id, e, type) => { for (const l of e.lignes.filter((x) => x.article_id))
    await c.query(`INSERT INTO mouvements_stock (date, article_id, type, quantite, cout_unitaire, document_vente_id, utilisateur_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [`${e.date}T12:00:00Z`, l.article_id, type, -l.quantite, l.cout_unitaire, id, type === 'ticket' ? caissier : gerant]); };
  const regler = async (client, date, mode, montant, docId, extra = {}) => {
    const reg = (await c.query(`INSERT INTO reglements (sens, client_id, date, mode, montant, reference, banque, echeance, statut, cree_par) VALUES ('client',$1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [client, date, mode, montant, extra.reference || null, extra.banque || null, extra.echeance || null, extra.statut || 'encaisse', gerant])).rows[0];
    await c.query('INSERT INTO imputations (reglement_id, document_vente_id, montant) VALUES ($1,$2,$3)', [reg.id, docId, montant]);
  };
  const numero = async (type, date) => (await c.query('SELECT prochain_numero($1, $2) AS n', [type, date])).rows[0].n;

  let nLcn = 0;
  for (const e of evts) {
    if (e.type === 'ticket') {
      const t = totaux(e.lignes);
      const id = await insererVente('ticket', e, await numero('ticket', e.date), t, { mode: e.mode, recu: e.mode === 'especes' ? Math.ceil(t.total_ttc / 50) * 50 : null });
      await lignesVente(id, e.lignes); await sortie(id, e, 'ticket');
      await regler(comptoir.id, e.date, e.mode, t.total_ttc, id);
    } else if (e.type === 'facture') {
      const t = totaux(e.lignes);
      const bl = await insererVente('bl', e, await numero('bl', e.date), t);
      await lignesVente(bl, e.lignes); await sortie(bl, e, 'livraison');
      const echeance = ajouterJours(e.date, e.client.delai_paiement_j);
      const fa = await insererVente('facture', e, await numero('facture', e.date), t, { echeance });
      await lignesVente(fa, e.lignes);
      await c.query('INSERT INTO documents_vente_liens (source_id, cible_id) VALUES ($1,$2)', [bl, fa]);
      // règlement : soldé si l'échéance est passée depuis longtemps, partiel ou en attente sinon
      const age = (auj - new Date(echeance + 'T00:00:00Z')) / 86400000;
      const dateReg = iso(new Date(Math.min(auj - 86400000, new Date(echeance + 'T00:00:00Z').getTime() + entre(-10, 15) * 86400000)));
      if (age > 20) await regler(e.client.id, dateReg, choix(['virement', 'cheque', 'virement']), t.total_ttc, fa, { reference: 'REF-' + entre(100000, 999999) });
      else if (age > -10 && r() < 0.5 && nLcn < 3) {
        nLcn++;
        await regler(e.client.id, iso(new Date(auj - entre(2, 10) * 86400000)), 'lcn', t.total_ttc, fa,
          { reference: 'LCN ' + entre(1000000, 9999999), banque: choix(['Attijariwafa bank', 'Banque Populaire', 'BMCE']), echeance: iso(new Date(auj.getTime() + entre(1, 6) * 86400000)), statut: 'en_portefeuille' });
      }
    } else {
      // réapprovisionnement de fin de mois : réception + facture fournisseur payée
      const lignes = Object.entries(e.vendus).map(([id, q], i) => { const a = arts.find((x) => x.id === id); return { ordre: i, article_id: id, quantite: q, prix: Number(a.prix_achat), tva: Number(a.taux_tva) }; });
      const t = totaux(lignes.map((l) => ({ total_ht: round2(l.quantite * l.prix), taux_tva: l.tva })));
      const br = (await c.query(`INSERT INTO documents_achat (type, numero, statut, date, fournisseur_id, total_ht, total_tva, total_ttc, cree_par, valide_le)
        VALUES ('reception',$1,'valide',$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [await numero('reception', e.date), e.date, fournisseur.id, t.total_ht, t.total_tva, t.total_ttc, gerant, `${e.date}T17:00:00Z`])).rows[0].id;
      const ff = (await c.query(`INSERT INTO documents_achat (type, numero, numero_fournisseur, statut, date, echeance, fournisseur_id, total_ht, total_tva, total_ttc, cree_par, valide_le)
        VALUES ('facture_fournisseur',$1,$2,'valide',$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [await numero('facture_fournisseur', e.date), 'DFM-' + entre(1000, 9999), e.date, ajouterJours(e.date, 60), fournisseur.id, t.total_ht, t.total_tva, t.total_ttc, gerant, `${e.date}T17:30:00Z`])).rows[0].id;
      await c.query('INSERT INTO documents_achat_liens (source_id, cible_id) VALUES ($1,$2)', [br, ff]);
      for (const l of lignes) for (const doc of [br, ff])
        await c.query(`INSERT INTO lignes_achat (document_id, ordre, article_id, quantite, prix_unitaire_ht, taux_tva, total_ht, cout_revient) VALUES ($1,$2,$3,$4,$5,$6,$7,$5)`,
          [doc, l.ordre, l.article_id, l.quantite, l.prix, l.tva, round2(l.quantite * l.prix)]);
      for (const l of lignes)
        await c.query(`INSERT INTO mouvements_stock (date, article_id, type, quantite, cout_unitaire, document_achat_id, utilisateur_id) VALUES ($1,$2,'reception',$3,$4,$5,$6)`,
          [`${e.date}T17:00:00Z`, l.article_id, l.quantite, l.prix, br, gerant]);
      const dpay = ajouterJours(e.date, 60);
      if (dpay < iso(auj)) {
        const reg = (await c.query(`INSERT INTO reglements (sens, fournisseur_id, date, mode, montant, reference, statut, cree_par) VALUES ('fournisseur',$1,$2,'virement',$3,$4,'encaisse',$5) RETURNING id`,
          [fournisseur.id, dpay, t.total_ttc, 'VIR-' + entre(100000, 999999), gerant])).rows[0];
        await c.query('INSERT INTO imputations (reglement_id, document_achat_id, montant) VALUES ($1,$2,$3)', [reg.id, ff, t.total_ttc]);
      }
    }
  }
  // une caisse clôturée hier soir, pour l'historique des sessions
  const hier = new Date(auj - 86400000);
  await c.query(`INSERT INTO caisse_sessions (ouverte_le, ouverte_par, fond_initial, fermee_le, fermee_par, especes_comptees, especes_attendues) VALUES ($1,$2,500,$3,$2,500,500)`,
    [`${iso(hier)}T08:30:00Z`, caissier, `${iso(hier)}T19:00:00Z`]);
  return evts.length;
}
