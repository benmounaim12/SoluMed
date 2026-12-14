import { q } from './db.js';

// Écrit une ligne dans le journal d'activité. Ne fait jamais échouer l'opération principale.
export async function journaliser(ctx, { action, entite, entiteId = null, libelle, details = null }) {
  try {
    await q(`INSERT INTO journal_activite (utilisateur_id, utilisateur_nom, utilisateur_trigramme, action, entite, entite_id, libelle, details)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [ctx.id, ctx.nom, ctx.trigramme || null, action, entite, entiteId ? String(entiteId) : null, libelle, details ? JSON.stringify(details) : null]);
  } catch (e) { console.error('journal d\'activité :', e.message); }
}

const norm = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v == null ? '' : String(v));
const numero = (v) => (v !== '' && v != null && !Number.isNaN(Number(v)) ? String(Number(v)) : norm(v));

// Liste des champs modifiés : [{ champ, avant, apres }]. `champs` : { cle: 'Libellé affiché' }.
export function changements(avant, apres, champs, numeriques = []) {
  const f = (cle, o) => (numeriques.includes(cle) ? numero(o?.[cle]) : norm(o?.[cle]));
  return Object.entries(champs).filter(([cle]) => f(cle, avant) !== f(cle, apres))
    .map(([cle, champ]) => ({ champ, avant: norm(avant?.[cle]), apres: norm(apres?.[cle]) }));
}

export const dhs = (n) => Number(n || 0).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' Dhs';
export const jj = (d) => { const s = norm(d); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s.split('-').reverse().join('/') : s; };
