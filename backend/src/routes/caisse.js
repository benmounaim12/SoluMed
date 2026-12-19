// Registre de caisse : recettes et dépenses saisies librement (catégorie, tiers, mode de paiement, remarque),
// solde courant depuis le solde d'ouverture, visa des opérations (une opération validée n'est plus modifiable).
import { Router } from 'express';
import { q } from '../db.js';
import { wrap, bad, notFound, str, isUuid, isDate, money, round2 } from '../util.js';
import { need } from '../perms.js';
import { journaliser, dhs, jj } from '../audit.js';

export const caisseRouter = Router();
const MODES = ['especes', 'cheque', 'virement', 'effet'];
const SIGNE = `CASE WHEN e.sens = 'recette' THEN e.montant ELSE -e.montant END`;
const ouverture = async () => (await q(`SELECT solde::float AS solde, to_char(date_ouverture, 'YYYY-MM-DD') AS date FROM caisse_ouverture WHERE id = 1`)).rows[0] || { solde: 0, date: '2000-01-01' };

// ---------------------------------------------------------------- Registre
caisseRouter.get('/caisse', need('caisse', 'voir'), wrap(async (req, res) => {
  const ouv = await ouverture();
  const du = isDate(req.query.du) ? req.query.du : null, au = isDate(req.query.au) ? req.query.au : null;
  const params = [];
  const filtres = [];
  if (isUuid(req.query.categorie)) { params.push(req.query.categorie); filtres.push(`e.categorie_id = $${params.length}`); }
  if (req.query.sens === 'recette' || req.query.sens === 'depense') { params.push(req.query.sens); filtres.push(`e.sens = $${params.length}`); }
  if (req.query.q) { params.push('%' + String(req.query.q).slice(0, 60) + '%'); filtres.push(`(e.libelle ILIKE $${params.length} OR e.tiers ILIKE $${params.length} OR e.reference ILIKE $${params.length} OR e.remarque ILIKE $${params.length})`); }
  if (req.query.a_valider === '1') filtres.push('e.valide_le IS NULL');
  // Engin ou camion : « e:<id> » (avec le camion de voyages rattaché à cet engin), « c:<id> », ou « aucun »
  const v = /^([ec]):([0-9a-f-]{36})$/i.exec(String(req.query.vehicule || ''));
  if (req.query.vehicule === 'aucun') filtres.push('e.engin_id IS NULL AND e.camion_id IS NULL');
  else if (v && isUuid(v[2])) {
    params.push(v[2]);
    filtres.push(v[1] === 'e' ? `(e.engin_id = $${params.length} OR e.camion_id = (SELECT camion_id FROM engins WHERE id = $${params.length}))` : `e.camion_id = $${params.length}`);
  }
  // Solde courant calculé sur toutes les opérations (ordre : date, puis saisie), puis filtré
  const rows = (await q(`SELECT * FROM (
      SELECT e.*, to_char(e.date_ecriture, 'YYYY-MM-DD') AS date, c.libelle AS categorie,
        COALESCE(en.code || ' · ' || en.designation, ca.code || ' · ' || ca.immatriculation) AS vehicule,
        chf.nom AS chauffeur_nom, to_char(e.paie_mois, 'YYYY-MM') AS paie_mois_txt,
        uc.nom AS saisi_par, um.nom AS modifie_par_nom, uv.nom AS valide_par_nom,
        round($${params.length + 1} + sum(${SIGNE}) OVER (ORDER BY e.date_ecriture, e.cree_le, e.id), 2)::float AS solde
      FROM caisse_ecritures e LEFT JOIN caisse_categories c ON c.id = e.categorie_id
        LEFT JOIN engins en ON en.id = e.engin_id LEFT JOIN camions ca ON ca.id = e.camion_id LEFT JOIN chauffeurs chf ON chf.id = e.chauffeur_id
        LEFT JOIN utilisateurs uc ON uc.id = e.cree_par LEFT JOIN utilisateurs um ON um.id = e.modifie_par LEFT JOIN utilisateurs uv ON uv.id = e.valide_par
      WHERE e.date_ecriture >= $${params.length + 2}) e
    WHERE ($${params.length + 3}::date IS NULL OR e.date_ecriture >= $${params.length + 3}) AND ($${params.length + 4}::date IS NULL OR e.date_ecriture <= $${params.length + 4})
      ${filtres.length ? 'AND ' + filtres.join(' AND ') : ''}
    ORDER BY e.date_ecriture, e.cree_le, e.id`, [...params, ouv.solde, ouv.date, du, au])).rows;
  const tot = (await q(`SELECT
      COALESCE(sum(${SIGNE}) FILTER (WHERE $2::date IS NOT NULL AND e.date_ecriture < $2), 0)::float AS avant,
      COALESCE(sum(e.montant) FILTER (WHERE e.sens = 'recette' AND ($2::date IS NULL OR e.date_ecriture >= $2) AND ($3::date IS NULL OR e.date_ecriture <= $3)), 0)::float AS recettes,
      COALESCE(sum(e.montant) FILTER (WHERE e.sens = 'depense' AND ($2::date IS NULL OR e.date_ecriture >= $2) AND ($3::date IS NULL OR e.date_ecriture <= $3)), 0)::float AS depenses,
      COALESCE(sum(${SIGNE}), 0)::float AS total,
      count(*) FILTER (WHERE e.valide_le IS NULL)::int AS a_valider
    FROM caisse_ecritures e WHERE e.date_ecriture >= $1`, [ouv.date, du, au])).rows[0];
  const debut = round2(ouv.solde + tot.avant);
  res.json({
    ouverture: ouv, ecritures: rows, a_valider: tot.a_valider,
    solde_debut: du ? debut : ouv.solde, recettes: tot.recettes, depenses: tot.depenses,
    solde_fin: round2((du ? debut : ouv.solde) + tot.recettes - tot.depenses), solde_actuel: round2(ouv.solde + tot.total),
  });
}));

async function lireEcriture(b) {
  const ouv = await ouverture();
  const sens = b.sens === 'recette' ? 'recette' : b.sens === 'depense' ? 'depense' : null;
  if (!sens) throw bad('Choisissez recette ou dépense.');
  const montant = money(b.montant);
  if (!(montant > 0)) throw bad('Indiquez un montant.');
  if (!isDate(b.date_ecriture)) throw bad('Date invalide.');
  if (b.date_ecriture < ouv.date) throw bad(`La date est antérieure à l'ouverture du registre (${jj(ouv.date)}).`);
  const libelle = str(b.libelle, 200); if (!libelle) throw bad('Indiquez le libellé.');
  const mode = MODES.includes(b.mode) ? b.mode : 'especes';
  let categorie = null;
  if (b.categorie_id) {
    if (!isUuid(b.categorie_id)) throw bad('Catégorie invalide.');
    const c = (await q('SELECT sens FROM caisse_categories WHERE id = $1', [b.categorie_id])).rows[0];
    if (!c) throw bad('Catégorie invalide.');
    if (c.sens !== sens) throw bad(`Cette catégorie est une catégorie de ${c.sens === 'recette' ? 'recettes' : 'dépenses'}.`);
    categorie = b.categorie_id;
  }
  // Engin du parc ou camion de voyages (facultatif) ; un camion rattaché à un engin est enregistré sur l'engin
  let engin = null, camion = null;
  if (b.engin_id) {
    if (!isUuid(b.engin_id) || !(await q('SELECT 1 FROM engins WHERE id = $1', [b.engin_id])).rowCount) throw bad('Engin introuvable.');
    engin = b.engin_id;
  } else if (b.camion_id) {
    if (!isUuid(b.camion_id)) throw bad('Camion introuvable.');
    const ca = (await q('SELECT c.id, e.id AS engin_id FROM camions c LEFT JOIN engins e ON e.camion_id = c.id WHERE c.id = $1', [b.camion_id])).rows[0];
    if (!ca) throw bad('Camion introuvable.');
    if (ca.engin_id) engin = ca.engin_id; else camion = ca.id;
  }
  // Paie d'un chauffeur (avance ou salaire) : dépense rattachée au chauffeur et au mois de paie
  let chauffeur = null, paieMois = null;
  if (b.chauffeur_id) {
    if (sens !== 'depense') throw bad('Un versement à un chauffeur est une dépense.');
    if (!isUuid(b.chauffeur_id) || !(await q('SELECT 1 FROM chauffeurs WHERE id = $1', [b.chauffeur_id])).rowCount) throw bad('Chauffeur introuvable.');
    const pm = /^(\d{4})-(\d{2})/.exec(String(b.paie_mois || ''));
    if (!pm) throw bad('Indiquez le mois de paie du chauffeur.');
    chauffeur = b.chauffeur_id; paieMois = `${pm[1]}-${pm[2]}-01`;
    if (!categorie) categorie = (await q(`SELECT id FROM caisse_categories WHERE sens = 'depense' AND lower(libelle) = lower('Salaires et avances chauffeurs')`)).rows[0]?.id || null;
  }
  return { date_ecriture: b.date_ecriture, libelle, sens, montant, mode, reference: str(b.reference, 60), categorie_id: categorie, tiers: str(b.tiers, 200), remarque: str(b.remarque, 500),
    engin_id: engin, camion_id: camion, chauffeur_id: chauffeur, paie_mois: paieMois };
}
const CHAMPS = ['date_ecriture', 'libelle', 'sens', 'montant', 'mode', 'reference', 'categorie_id', 'tiers', 'remarque', 'engin_id', 'camion_id', 'chauffeur_id', 'paie_mois'];

caisseRouter.post('/caisse', need('caisse', 'creer'), wrap(async (req, res) => {
  const e = await lireEcriture(req.body || {});
  const r = (await q(`INSERT INTO caisse_ecritures (${CHAMPS.join(', ')}, cree_par) VALUES (${CHAMPS.map((_, i) => '$' + (i + 1)).join(', ')}, $${CHAMPS.length + 1}) RETURNING id`,
    [...CHAMPS.map((k) => e[k]), req.ctx.id])).rows[0];
  await journaliser(req.ctx, { action: 'creation', entite: 'caisse', entiteId: r.id, libelle: `Caisse : ${e.sens === 'recette' ? 'recette' : 'dépense'} de ${dhs(e.montant)} — ${e.libelle} (${jj(e.date_ecriture)})` });
  res.status(201).json(r);
}));

// Engins et camions pouvant être associés à une opération (un camion rattaché à un engin n'apparaît qu'une fois, comme engin)
caisseRouter.get('/caisse/vehicules', need('caisse', 'voir'), wrap(async (_req, res) => {
  const engins = (await q(`SELECT 'e:' || id AS id, code, designation AS libelle, 'engin' AS type, actif FROM engins ORDER BY actif DESC, lower(code)`)).rows;
  const camions = (await q(`SELECT 'c:' || c.id AS id, c.code, c.immatriculation AS libelle, 'camion' AS type, c.actif FROM camions c
    WHERE NOT EXISTS (SELECT 1 FROM engins e WHERE e.camion_id = c.id) ORDER BY c.actif DESC, lower(c.code)`)).rows;
  res.json([...engins, ...camions]);
}));
// Recettes et charges par engin / camion sur la période
caisseRouter.get('/caisse/par-vehicule', need('caisse', 'voir'), wrap(async (req, res) => {
  const du = isDate(req.query.du) ? req.query.du : null, au = isDate(req.query.au) ? req.query.au : null;
  res.json((await q(`SELECT CASE WHEN e.engin_id IS NOT NULL THEN 'e:' || e.engin_id ELSE 'c:' || e.camion_id END AS id,
      COALESCE(en.code, ca.code) AS code, COALESCE(en.designation, ca.immatriculation) AS libelle, CASE WHEN e.engin_id IS NOT NULL THEN 'engin' ELSE 'camion' END AS type,
      COALESCE(sum(e.montant) FILTER (WHERE e.sens = 'recette'), 0)::float AS recettes, COALESCE(sum(e.montant) FILTER (WHERE e.sens = 'depense'), 0)::float AS depenses,
      count(*)::int AS nb
    FROM caisse_ecritures e LEFT JOIN engins en ON en.id = e.engin_id LEFT JOIN camions ca ON ca.id = e.camion_id
    WHERE (e.engin_id IS NOT NULL OR e.camion_id IS NOT NULL) AND ($1::date IS NULL OR e.date_ecriture >= $1) AND ($2::date IS NULL OR e.date_ecriture <= $2)
    GROUP BY 1, 2, 3, 4 ORDER BY (COALESCE(sum(e.montant) FILTER (WHERE e.sens = 'depense'), 0)) DESC`, [du, au])).rows);
}));

// Réglages (déclarés avant /caisse/:id) : solde d'ouverture et catégories
caisseRouter.put('/caisse/ouverture', need('caisse', 'valider'), wrap(async (req, res) => {
  const solde = money(req.body?.solde ?? 0);
  if (!Number.isFinite(solde)) throw bad('Solde invalide.');
  if (!isDate(req.body?.date)) throw bad('Date invalide.');
  const premier = (await q(`SELECT to_char(min(date_ecriture), 'YYYY-MM-DD') AS d FROM caisse_ecritures`)).rows[0].d;
  if (premier && req.body.date > premier) throw bad(`Des opérations existent dès le ${jj(premier)} : la date d'ouverture ne peut pas être après.`);
  const avant = await ouverture();
  await q('UPDATE caisse_ouverture SET solde = $1, date_ouverture = $2 WHERE id = 1', [solde, req.body.date]);
  await journaliser(req.ctx, { action: 'modification', entite: 'caisse', libelle: `Caisse : solde d'ouverture ${dhs(avant.solde)} au ${jj(avant.date)} → ${dhs(solde)} au ${jj(req.body.date)}` });
  res.json({ ok: true });
}));
caisseRouter.get('/caisse/categories', need('caisse', 'voir'), wrap(async (req, res) => {
  res.json((await q(`SELECT c.*, (SELECT count(*)::int FROM caisse_ecritures e WHERE e.categorie_id = c.id) AS nb
    FROM caisse_categories c WHERE c.actif OR $1 ORDER BY c.sens DESC, c.actif DESC, c.ordre, c.libelle`, [req.query.tous === '1'])).rows);
}));
caisseRouter.post('/caisse/categories', need('caisse', 'valider'), wrap(async (req, res) => {
  const libelle = str(req.body?.libelle, 80); if (!libelle) throw bad('Indiquez la catégorie.');
  const sens = req.body?.sens === 'recette' ? 'recette' : 'depense';
  if ((await q('SELECT 1 FROM caisse_categories WHERE sens = $1 AND lower(libelle) = lower($2)', [sens, libelle])).rowCount) throw bad('Cette catégorie existe déjà.');
  const r = (await q('INSERT INTO caisse_categories (sens, libelle, ordre) VALUES ($1,$2,(SELECT COALESCE(max(ordre),0)+1 FROM caisse_categories WHERE sens = $1)) RETURNING *', [sens, libelle])).rows[0];
  await journaliser(req.ctx, { action: 'creation', entite: 'caisse', libelle: `Caisse : catégorie « ${libelle} » ajoutée` });
  res.status(201).json(r);
}));
caisseRouter.put('/caisse/categories/:id', need('caisse', 'valider'), wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  const avant = (await q('SELECT * FROM caisse_categories WHERE id = $1', [req.params.id])).rows[0]; if (!avant) throw notFound();
  const libelle = req.body?.libelle !== undefined ? str(req.body.libelle, 80) : avant.libelle; if (!libelle) throw bad('Indiquez la catégorie.');
  const actif = req.body?.actif === undefined ? avant.actif : !!req.body.actif;
  if ((await q('SELECT 1 FROM caisse_categories WHERE sens = $1 AND lower(libelle) = lower($2) AND id <> $3', [avant.sens, libelle, avant.id])).rowCount) throw bad('Cette catégorie existe déjà.');
  await q('UPDATE caisse_categories SET libelle = $2, actif = $3 WHERE id = $1', [avant.id, libelle, actif]);
  res.json({ ok: true });
}));

async function ecritureModifiable(id) {
  if (!isUuid(id)) throw notFound();
  const e = (await q('SELECT * FROM caisse_ecritures WHERE id = $1', [id])).rows[0];
  if (!e) throw notFound();
  if (e.valide_le) throw bad('Cette opération est validée : retirez d\'abord la validation pour la modifier.');
  return e;
}
caisseRouter.put('/caisse/:id', need('caisse', 'modifier'), wrap(async (req, res) => {
  const avant = await ecritureModifiable(req.params.id);
  const e = await lireEcriture(req.body || {});
  await q(`UPDATE caisse_ecritures SET ${CHAMPS.map((k, i) => `${k} = $${i + 2}`).join(', ')}, modifie_par = $${CHAMPS.length + 2}, modifie_le = now() WHERE id = $1`,
    [avant.id, ...CHAMPS.map((k) => e[k]), req.ctx.id]);
  await journaliser(req.ctx, { action: 'modification', entite: 'caisse', entiteId: avant.id,
    libelle: `Caisse modifiée : ${e.libelle} — ${dhs(avant.montant)} → ${dhs(e.montant)}`, details: { avant: { date: avant.date_ecriture, libelle: avant.libelle, sens: avant.sens, montant: avant.montant } } });
  res.json({ ok: true });
}));
caisseRouter.delete('/caisse/:id', need('caisse', 'supprimer'), wrap(async (req, res) => {
  const e = await ecritureModifiable(req.params.id);
  await q('DELETE FROM caisse_ecritures WHERE id = $1', [e.id]);
  await journaliser(req.ctx, { action: 'suppression', entite: 'caisse', entiteId: e.id, libelle: `Caisse : opération supprimée — ${e.libelle}, ${dhs(e.montant)} (${jj(e.date_ecriture)})` });
  res.json({ ok: true });
}));

// Visa : validées par le gérant (droit « Registre de caisse · valider ») ; plus modifiables ni supprimables ensuite
caisseRouter.post('/caisse/valider', need('caisse', 'valider'), wrap(async (req, res) => {
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).filter(isUuid).slice(0, 500);
  if (!ids.length) throw bad('Aucune opération choisie.');
  const r = await q('UPDATE caisse_ecritures SET valide_par = $2, valide_le = now() WHERE id = ANY($1) AND valide_le IS NULL RETURNING montant, sens', [ids, req.ctx.id]);
  await journaliser(req.ctx, { action: 'validation', entite: 'caisse', libelle: `Caisse : ${r.rowCount} opération(s) validée(s)` });
  res.json({ validees: r.rowCount });
}));
caisseRouter.post('/caisse/:id/devalider', need('caisse', 'valider'), wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  const e = (await q('UPDATE caisse_ecritures SET valide_par = NULL, valide_le = NULL WHERE id = $1 AND valide_le IS NOT NULL RETURNING *', [req.params.id])).rows[0];
  if (!e) throw notFound();
  await journaliser(req.ctx, { action: 'modification', entite: 'caisse', entiteId: e.id, libelle: `Caisse : validation retirée — ${e.libelle}, ${dhs(e.montant)}` });
  res.json({ ok: true });
}));

