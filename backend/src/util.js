export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const bad = (m) => new HttpError(400, m);
export const forbidden = (m = 'Accès refusé.') => new HttpError(403, m);
export const notFound = (m = 'Introuvable.') => new HttpError(404, m);

export const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v) => typeof v === 'string' && UUID.test(v);
export const uuidOrNull = (v) => (v === '' || v == null ? null : (isUuid(v) ? v : (() => { throw bad('Identifiant invalide.'); })()));
export const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(new Date(v + 'T00:00:00Z'));
export const str = (v, max = 200) => (v == null ? null : String(v).trim().slice(0, max) || null);
export const money = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return NaN;
  return Math.round(n * 100) / 100;
};
export const round2 = (n) => Math.round(n * 100) / 100;

// Traduction des erreurs PostgreSQL en messages lisibles
export function pgMessage(e) {
  if (!e || !e.code) return null;
  switch (e.code) {
    case '23505':
      if ((e.constraint || '').includes('uq_article_reference')) return 'Un article porte déjà cette référence.';
      if ((e.constraint || '').includes('uq_article_code_barres')) return 'Un article porte déjà ce code-barres.';
      return 'Cet enregistrement existe déjà.';
    case '23503': return 'Opération impossible : des données y sont encore rattachées (ou l\'élément lié n\'existe pas).';
    case '23514':
      return 'Une valeur ne respecte pas les règles de saisie.';
    case 'P0001': return e.message;
    case '22P02': case '22007': case '22003': return 'Valeur invalide.';
    default: return null;
  }
}

// Met à jour des colonnes facultatives uniquement si la clé est présente dans le corps de la requête.
// `spec` : { colonne: longueur_max } — colonnes fixées dans le code (jamais issues de la requête).
export async function majOptionnels(run, table, id, body, spec) {
  const cols = Object.keys(spec).filter((k) => body && Object.prototype.hasOwnProperty.call(body, k));
  if (!cols.length) return;
  await run(`UPDATE ${table} SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...cols.map((k) => str(body[k], spec[k]))]);
}

// Lien de suivi GPS d'un véhicule (lien de partage de la plateforme GPS) : https uniquement
export function lienGps(v) {
  const s = str(v, 500);
  if (!s) return null;
  if (!/^https:\/\/[^\s]+$/i.test(s)) throw bad('Le lien GPS doit commencer par https://');
  return s;
}
