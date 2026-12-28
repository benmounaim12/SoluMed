export const fmt = (n) => (Number(n) || 0).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const qte = (n) => (Number(n) || 0).toLocaleString('fr-FR', { maximumFractionDigits: 2 });
export const fdatetime = (ts) => { if (!ts) return '—'; const d = new Date(ts); const p = (n) => String(n).padStart(2, '0'); return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`; };
export const fdate = (iso) => (iso ? iso.split('-').reverse().join('/') : '—');

export const MODULES = [
  ['tableau_de_bord', 'Tableau de bord'], ['clients', 'Clients'], ['fournisseurs', 'Fournisseurs et carrières'],
  ['voyages', 'Voyages de tout-venant (bons de livraison)'], ['flotte', 'Camions, chauffeurs, matériaux, gasoil'],
  ['location', 'Location d\'engins (contrats)'], ['parc', 'Parc d\'engins'],
  ['ventes', 'Ventes (devis, factures, avoirs)'], ['reglements', 'Règlements'], ['banque', 'Banque et caisse'], ['caisse', 'Registre de caisse'],
  ['rapports', 'Rapports'], ['prix_achat', 'Coûts et marges'], ['derogations', 'Dérogations (prix, plafond)'],
  ['journal', "Journal d'activité"], ['parametres', 'Paramètres société'], ['utilisateurs', 'Utilisateurs'], ['roles', 'Rôles et droits'],
];
export const ACTIONS = [['voir', 'Voir'], ['creer', 'Créer'], ['modifier', 'Modifier'], ['valider', 'Valider'], ['supprimer', 'Supprimer'], ['exporter', 'Exporter']];
// Actions qui ont un sens pour chaque module (catalogue renvoyé par le serveur)
let catalogue = {};
export const setCatalogue = (c) => { catalogue = c || {}; };
export const actionPossible = (module, action) => (catalogue[module] || []).includes(action);

export const CATEGORIES_VEHICULE = { auto: 'Automobile', utilitaire: 'Utilitaire', camion: 'Camion', engin_tp: 'Engin TP', agricole: 'Agricole', manutention: 'Manutention', autre: 'Autre' };
export const TYPES_REF = { oem: 'Constructeur (OEM)', equivalent: 'Équivalence', fournisseur: 'Réf. fournisseur' };

export function downloadCSV(name, rows) {
  const csv = rows.map((r) => r.map((c) => '"' + String(c == null ? '' : c).replace(/"/g, '""') + '"').join(';')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove();
}

// Lecture d'un CSV exporté d'Excel (séparateur ; ou ,) — guillemets gérés.
export function parseCSV(text) {
  text = text.replace(/^﻿/, '');
  const sep = (text.split('\n')[0].match(/;/g) || []).length >= (text.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
  const rows = []; let row = [], cell = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') inQ = false; else cell += ch; }
    else if (ch === '"') inQ = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

export const TYPES_VENTE = { devis: 'Devis', commande: 'Commande', bl: 'Bon de livraison', facture: 'Facture', avoir: 'Avoir', ticket: 'Ticket' };
export const TYPES_ACHAT = { commande_fournisseur: 'Commande fournisseur', reception: 'Réception', facture_fournisseur: 'Facture fournisseur' };
export const STATUTS = { brouillon: 'Brouillon', valide: 'Validé', annule: 'Annulé' };
export const MODES = { especes: 'Espèces', carte: 'Carte', cheque: 'Chèque', lcn: 'LCN', virement: 'Virement' };
export const STATUT_REGLEMENT = { en_portefeuille: 'En portefeuille', encaisse: 'Encaissé', impaye: 'Impayé' };
export const today = () => new Date().toISOString().slice(0, 10);
const r2 = (n) => Math.round(n * 100) / 100;
// Totaux côté écran (le serveur recalcule et fait foi)
export function totauxLignes(lignes, remiseGlobale = 0) {
  const k = 1 - (Number(remiseGlobale) || 0) / 100; const parTaux = {}; let ht = 0;
  for (const l of lignes) { const base = r2(r2((Number(l.quantite) || 0) * (Number(l.prix_unitaire_ht) || 0) * (1 - (Number(l.remise_pct) || 0) / 100)) * k); ht += base; parTaux[l.taux_tva] = r2((parTaux[l.taux_tva] || 0) + base); }
  const tva = Object.entries(parTaux).map(([taux, base]) => ({ taux: Number(taux), base, tva: r2(base * Number(taux) / 100) }));
  const total_ht = r2(ht), total_tva = r2(tva.reduce((s, x) => s + x.tva, 0));
  return { total_ht, total_tva, total_ttc: r2(total_ht + total_tva), tva };
}

export const MODES_TARIF = { jour: 'À la journée', mois: 'Au mois', heure: 'À l\'heure (compteur)' };
export const UNITE_TARIF = { jour: '/ jour', mois: '/ mois', heure: '/ heure' };
export const STATUTS_CONTRAT = { brouillon: 'À sortir', en_cours: 'En cours', clos: 'Rendu', annule: 'Annulé' };
export const STATUTS_ENGIN = { disponible: 'Disponible', loue: 'Loué', atelier: 'À l\'atelier', hors_service: 'Hors service' };
export const STATUTS_OR = { ouvert: 'Ouvert', en_cours: 'En cours', termine: 'Terminé', facture: 'Facturé', annule: 'Annulé' };
export const CAUTION = { aucune: 'Aucune', encaissee: 'Encaissée', restituee: 'Restituée', retenue: 'Retenue' };
export const NATURES = { piece: 'Pièce', main_oeuvre: 'Main-d\'œuvre', divers: 'Divers' };
export const pillEngin = { disponible: 'done', loue: 'info', atelier: 'pending', hors_service: 'overdue' };
export const pillContrat = { brouillon: 'muted', en_cours: 'info', clos: 'done', annule: 'overdue' };
export const pillOR = { ouvert: 'muted', en_cours: 'info', termine: 'pending', facture: 'done', annule: 'overdue' };

export const MODES_VOYAGE = { voyage: 'Au voyage', m3: 'Au m³', tonne: 'À la tonne', unite: 'À l\'unité du matériau' };
export const UNITE_VOYAGE = { voyage: 'voyage(s)', m3: 'm³', tonne: 't', unite: 'unité(s)' };
// Unités des matériaux (BTP) : libellé long (formulaires) et court (quantités)
export const UNITES_MATERIAU = { m3: 'Mètre cube (m³)', tonne: 'Tonne (t)', kg: 'Kilogramme (kg)', sac: 'Sac', big_bag: 'Big bag', unite: 'Unité / pièce', litre: 'Litre', m2: 'Mètre carré (m²)', ml: 'Mètre linéaire (ml)' };
export const UNITE_COURTE = { m3: 'm³', tonne: 't', kg: 'kg', sac: 'sac(s)', big_bag: 'big bag(s)', unite: 'unité(s)', litre: 'litre(s)', m2: 'm²', ml: 'ml' };
// Unité d'un voyage : celle du mode, ou celle du matériau quand il est facturé à l'unité
export const uniteVoyage = (x) => (x?.mode === 'unite' ? UNITE_COURTE[x.materiau_unite] || 'unité(s)' : UNITE_VOYAGE[x?.mode] || '');
export const modeMateriau = (u) => (u === 'm3' || u === 'tonne' ? u : 'unite');
export const STATUTS_VOYAGE = { prevu: 'Prévu', livre: 'Livré', facture: 'Facturé', annule: 'Annulé' };
export const pillVoyage = { prevu: 'muted', livre: 'info', facture: 'done', annule: 'overdue' };

// Image choisie par l'utilisateur → data URL redimensionnée (côté navigateur) ; PNG gardé pour les logos (transparence)
export function redimensionner(fichier, max = 1200, png = false) {
  return new Promise((ok, ko) => {
    // JPEG, PNG, WebP ; HEIC (photos d'iPhone) quand le navigateur sait le lire (Safari)
    if (!/^image\/(jpeg|png|webp|heic|heif)$/.test(fichier?.type || '')) { ko(new Error('Choisis une image JPEG, PNG ou WebP.')); return; }
    const img = new Image(), url = URL.createObjectURL(fichier);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      ok(png ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); ko(new Error(/hei[cf]/.test(fichier.type) ? 'Ce navigateur ne lit pas les photos HEIC : enregistrez-la en JPEG ou réglez l\'iPhone sur « Le plus compatible ».' : 'Image illisible.')); };
    img.src = url;
  });
}
export const photoEngin = (e) => (e?.photo_maj ? `/api/engins/${e.id}/photo?v=${encodeURIComponent(e.photo_maj)}` : null);
export const logoMarque = (e) => (e?.logo_maj && e.marque ? `/api/marques-engin/${encodeURIComponent(e.marque.trim().toLowerCase())}/logo?v=${encodeURIComponent(e.logo_maj)}` : null);

// Plateforme de suivi GPS des camions et engins (Allo GPS, serveur S4)
export const GPS_URL = 'https://s4.allogps.com';
