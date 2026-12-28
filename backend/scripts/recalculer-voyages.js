// Recalcule la quantité facturée, le montant et le coût carrière des voyages déjà saisis, avec les règles actuelles :
//  - quantité : au m³ le volume livré, à la tonne le poids pesé, au voyage 1, à l'unité la quantité saisie ;
//  - coût carrière (sauf montant payé saisi sur le BL) : quantité achetée (volume / poids réels, sinon capacité du camion) × prix d'achat ACTUEL du matériau.
// Un voyage facturé garde sa quantité et son prix (la facture ne change pas) : seul son coût est recalculé.
// Usage (dans le conteneur) :
//   node scripts/recalculer-voyages.js                       aperçu de tous les voyages
//   node scripts/recalculer-voyages.js --depuis=2026-12-01   aperçu à partir d'une date
//   node scripts/recalculer-voyages.js --depuis=2026-12-01 --confirmer   applique
import { pool } from '../src/db.js';

const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1];
const depuis = arg('depuis') || null, confirmer = process.argv.includes('--confirmer');
const r2 = (x) => Math.round(x * 100) / 100;
const n = (x) => (x == null ? null : Number(x));

const vs = (await pool.query(`SELECT v.id, v.numero, v.date, v.statut, v.document_id, v.mode, v.quantite, v.prix_unitaire, v.volume_m3, v.poids_t, v.cout_materiau, v.cout_saisi,
    m.unite, m.prix_achat_m3, c.capacite_m3, c.capacite_t
  FROM voyages v JOIN materiaux m ON m.id = v.materiau_id LEFT JOIN camions c ON c.id = v.camion_id
  WHERE v.statut <> 'annule' AND ($1::date IS NULL OR v.date >= $1) ORDER BY v.date, v.numero`, [depuis])).rows;

const changes = [];
for (const v of vs) {
  const facture = !!v.document_id || v.statut === 'facture';
  let q = n(v.quantite);
  if (!facture) {
    q = v.mode === 'm3' ? (n(v.volume_m3) ?? q) : v.mode === 'tonne' ? (n(v.poids_t) ?? q) : q;
  }
  const qa = !['m3', 'tonne'].includes(v.unite) ? (v.mode === 'unite' ? q : 0)
    : v.unite === 'tonne' ? (n(v.poids_t) ?? (v.mode === 'tonne' ? q : n(v.capacite_t) ?? 0))
    : (n(v.volume_m3) ?? (v.mode === 'm3' ? q : n(v.capacite_m3) ?? 0));
  // Montant réellement payé à la carrière saisi sur le BL : on le garde
  const cout = v.cout_saisi ? r2(Number(v.cout_materiau)) : r2(qa * Number(v.prix_achat_m3 || 0));
  if (r2(q) !== r2(Number(v.quantite)) || cout !== r2(Number(v.cout_materiau))) {
    changes.push({ id: v.id, numero: v.numero, date: v.date.toISOString?.().slice(0, 10) ?? v.date, facture,
      quantite: [Number(v.quantite), r2(q)], montant: [r2(Number(v.quantite) * Number(v.prix_unitaire)), r2(q * Number(v.prix_unitaire))], cout: [Number(v.cout_materiau), cout] });
  }
}

console.log(`${vs.length} voyage(s) examiné(s)${depuis ? ` depuis le ${depuis}` : ''} — ${changes.length} à corriger.`);
for (const c of changes.slice(0, 60)) {
  console.log(`${c.numero}  ${c.date}${c.facture ? '  (facturé : coût seul)' : ''}  quantité ${c.quantite[0]} → ${c.quantite[1]}  montant ${c.montant[0]} → ${c.montant[1]}  coût ${c.cout[0]} → ${c.cout[1]}`);
}
if (changes.length > 60) console.log(`… et ${changes.length - 60} autre(s).`);
if (!confirmer) { console.log('Aperçu seulement. Ajoutez --confirmer pour appliquer.'); await pool.end(); process.exit(0); }
for (const c of changes) await pool.query('UPDATE voyages SET quantite = $2, cout_materiau = $3 WHERE id = $1', [c.id, c.quantite[1], c.cout[1]]);
console.log(`${changes.length} voyage(s) corrigé(s).`);
await pool.end();
