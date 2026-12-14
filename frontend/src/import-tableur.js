// Lecture d'un fichier Excel (.xlsx) ou CSV d'articles : repère la ligne d'en-tête (même sous un titre),
// reconnaît les intitulés usuels en français, convertit les prix TTC en HT et calcule un prix de vente par défaut.
import { readSheet } from 'read-excel-file/browser';
import { parseCSV } from './utils.js';

const sansAccent = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const CHAMPS = [
  ['prix_achat_ttc', /^(prix d achat|prix achat|pa|cout) ttc$/],
  ['prix_achat', /^(prix d achat|prix achat|pa|cout) ht$/],
  ['prix_achat_ambigu', /^(prix d achat|prix achat|p a|pa|prix d achat unitaire|cout d achat)$/],
  ['prix_vente_ht', /^(prix de vente|prix vente|pv)( ht)?$/],
  ['references_oem', /^(references? oem|oem|ref origine|references? constructeur|equivalences?)$/],
  ['reference', /^(reference|ref|code|code article|references?)$/],
  ['designation', /^(designation|libelle|article|description|nom)$/],
  ['stock', /^(stock|qte|quantite|qt|stock actuel)$/],
  ['famille', /^(famille|categorie|rayon)$/],
  ['marque', /^(marque|fabricant)$/],
  ['taux_tva', /^(tva|taux tva|taux de tva)$/],
  ['code_barres', /^(code barres?|ean|gencod)$/],
  ['emplacement', /^(emplacement|casier|rayonnage)$/],
];
const champDe = (h) => CHAMPS.find(([, re]) => re.test(sansAccent(h)))?.[0] || null;
const nombre = (v) => { if (typeof v === 'number') return v; const s = String(v ?? '').replace(/\s/g, '').replace(',', '.'); return s && Number.isFinite(Number(s)) ? Number(s) : ''; };
const absent = (v) => /^non indiqu|^n ?a$|^-$|^$/.test(sansAccent(v));

export async function lireTableur(file) {
  const rows = /\.xlsx$/i.test(file.name) ? await readSheet(file) : parseCSV(await file.text());
  // en-tête = première ligne qui contient une colonne référence et une colonne désignation
  const iEntete = rows.findIndex((r) => { const c = r.map(champDe); return c.includes('reference') && c.includes('designation'); });
  if (iEntete < 0) throw new Error('Colonnes « Référence » et « Désignation » introuvables dans le fichier.');
  const champs = rows[iEntete].map(champDe);
  const lignes = [];
  rows.slice(iEntete + 1).forEach((r, k) => {
    const o = { ligne: iEntete + k + 2 };
    champs.forEach((ch, j) => { if (ch) o[ch] = r[j] == null ? '' : String(r[j]).trim(); });
    if (!o.designation || absent(o.designation)) return;            // lignes de total, lignes vides
    if (absent(o.reference)) o.reference = '';
    for (const k2 of ['prix_achat', 'prix_achat_ttc', 'prix_achat_ambigu', 'prix_vente_ht', 'stock', 'taux_tva']) if (k2 in o) o[k2] = nombre(o[k2]);
    lignes.push(o);
  });
  return { lignes, colonnes: [...new Set(champs.filter(Boolean))], prixAmbigu: champs.includes('prix_achat_ambigu') };
}

// Prépare les lignes à envoyer : prix ambigu lu comme TTC ou HT, prix de vente = achat HT × (1 + coef %) pour les nouveaux articles
export function preparerLignes(lignes, { prixTtc, coef }) {
  return lignes.map(({ prix_achat_ambigu, ...l }) => {
    if (prix_achat_ambigu !== undefined && prix_achat_ambigu !== '') { if (prixTtc) l.prix_achat_ttc = prix_achat_ambigu; else l.prix_achat = prix_achat_ambigu; }
    const tva = l.taux_tva === '' || l.taux_tva == null ? 20 : Number(l.taux_tva);
    const ht = l.prix_achat !== '' && l.prix_achat != null ? Number(l.prix_achat) : l.prix_achat_ttc !== '' && l.prix_achat_ttc != null ? Number(l.prix_achat_ttc) / (1 + tva / 100) : null;
    if (ht != null && Number(coef) >= 0) l.prix_vente_defaut = Math.round(ht * (1 + Number(coef) / 100) * 100) / 100;
    return l;
  });
}
