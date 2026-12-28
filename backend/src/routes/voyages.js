// Livraison de tout-venant : matériaux, camions, chauffeurs, tarifs clients, voyages (bons de livraison),
// gasoil, facture mensuelle récapitulative (série FV), relevé des carrières, marges.
import { Router } from 'express';
import { q, tx } from '../db.js';
import { lienGps } from '../util.js';
import { wrap, bad, notFound, str, isUuid, isDate, money, round2 } from '../util.js';
import { need, needAny, can } from '../perms.js';
import { journaliser } from '../audit.js';
import { totaux, enregistrerLignes } from '../documents.js';
import { pdfBonVoyage, pdfRecapVoyages } from '../pdf.js';
import { lireImage, envoyerImage } from './location.js';

export const voyagesRouter = Router();
const lecture = needAny([['voyages', 'voir'], ['flotte', 'voir']]);
const num = (v, nom, { min = 0, vide = null } = {}) => {
  if (v === '' || v == null) return vide;
  const n = Number(v); if (!Number.isFinite(n) || n < min) throw bad(`${nom} invalide.`); return n;
};
const aujourdhui = () => new Date().toISOString().slice(0, 10);
const voitCouts = (ctx) => can(ctx, 'prix_achat', 'voir');

// ---------------------------------------------------------------- Référentiels génériques (matériaux, chauffeurs, camions)
const telephone = (v) => {
  const t = str(v, 40);
  if (t && !/^[+0-9 ().-]{6,40}$/.test(t)) throw bad('Numéro de téléphone invalide (chiffres, espaces, + seulement).');
  return t;
};
// Unités des matériaux ; un matériau qui n'est ni au m³ ni à la tonne se facture « à l'unité du matériau » (mode 'unite')
const UNITES = ['m3', 'tonne', 'kg', 'sac', 'big_bag', 'unite', 'litre', 'm2', 'ml'];
const MODES = ['voyage', 'm3', 'tonne', 'unite'];
const modeMateriau = (u) => (u === 'm3' || u === 'tonne' ? u : 'unite');
const REF = {
  materiaux: {
    cols: ['code', 'libelle', 'unite', 'prix_vente_m3', 'prix_achat_m3', 'carriere_id', 'taux_tva', 'actif'],
    lire: (b) => {
      const code = str(b.code, 30), libelle = str(b.libelle, 200);
      if (!code || !libelle) throw bad('Indique le code et le libellé du matériau.');
      if (b.carriere_id && !isUuid(b.carriere_id)) throw bad('Carrière invalide.');
      return [code, libelle, UNITES.includes(b.unite) ? b.unite : 'm3', num(b.prix_vente_m3, 'Prix de vente'), num(b.prix_achat_m3, 'Prix d\'achat'), b.carriere_id || null,
        num(b.taux_tva, 'TVA', { vide: 20 }), b.actif !== false];
    },
    sel: `SELECT m.*, f.nom AS carriere_nom FROM materiaux m LEFT JOIN fournisseurs f ON f.id = m.carriere_id`, ordre: 'm.actif DESC, m.libelle', alias: 'm',
  },
  chauffeurs: {
    cols: ['nom', 'telephone', 'cin', 'permis', 'prime_voyage', 'salaire_fixe', 'actif'],
    lire: (b) => { const nom = str(b.nom, 120); if (!nom) throw bad('Indique le nom du chauffeur.');
      return [nom, telephone(b.telephone), str(b.cin, 20), str(b.permis, 40), num(b.prime_voyage, 'Prime', { vide: 0 }), num(b.salaire_fixe, 'Salaire fixe', { vide: 0 }), b.actif !== false]; },
    // Ce mois-ci : voyages livrés ou facturés, primes gagnées, et total salaire fixe + primes
    sel: `SELECT c.*, m.voyages_mois, m.primes_mois, round(c.salaire_fixe + m.primes_mois, 2) AS total_mois,
      (SELECT id FROM camions k WHERE k.chauffeur_id = c.id) AS camion_id, (SELECT code FROM camions k WHERE k.chauffeur_id = c.id) AS camion_code,
      (SELECT immatriculation FROM camions k WHERE k.chauffeur_id = c.id) AS camion_immat, (SELECT telephone FROM camions k WHERE k.chauffeur_id = c.id) AS camion_tel,
      (SELECT maj FROM chauffeur_pieces p WHERE p.chauffeur_id = c.id AND p.face = 'recto') AS piece_recto, (SELECT maj FROM chauffeur_pieces p WHERE p.chauffeur_id = c.id AND p.face = 'verso') AS piece_verso FROM chauffeurs c
      CROSS JOIN LATERAL (SELECT count(*)::int AS voyages_mois, COALESCE(sum(v.prime_chauffeur), 0) AS primes_mois FROM voyages v
        WHERE v.chauffeur_id = c.id AND v.statut IN ('livre', 'facture') AND v.date >= date_trunc('month', current_date)) m`, ordre: 'c.actif DESC, c.nom', alias: 'c',
    // Camion attribué (un seul par chauffeur) ; un chauffeur qui part libère son camion, qui garde sa ligne de téléphone
    apres: async (b, id) => {
      if (b.actif === false) { await q('UPDATE camions SET chauffeur_id = NULL WHERE chauffeur_id = $1', [id]); return; }
      if (b.camion_id === undefined) return;
      if (b.camion_id && !isUuid(b.camion_id)) throw bad('Camion invalide.');
      await q('UPDATE camions SET chauffeur_id = NULL WHERE chauffeur_id = $1 AND id IS DISTINCT FROM $2', [id, b.camion_id || null]);
      if (b.camion_id) {
        if (!(await q('SELECT 1 FROM camions WHERE id = $1', [b.camion_id])).rowCount) throw bad('Camion introuvable.');
        await q('UPDATE camions SET chauffeur_id = $2 WHERE id = $1', [b.camion_id, id]);
      }
    },
  },
  camions: {
    cols: ['code', 'immatriculation', 'marque', 'capacite_m3', 'capacite_t', 'chauffeur_id', 'sous_traitant', 'cout_voyage_st', 'actif', 'lien_gps', 'telephone'],
    lire: (b) => {
      const code = str(b.code, 30), immat = str(b.immatriculation, 30);
      if (!code || !immat) throw bad('Indique le code et l\'immatriculation du camion.');
      if (b.chauffeur_id && !isUuid(b.chauffeur_id)) throw bad('Chauffeur invalide.');
      return [code, immat, str(b.marque, 60), num(b.capacite_m3, 'Capacité'), num(b.capacite_t, 'Charge utile'), b.chauffeur_id || null,
        str(b.sous_traitant, 120), num(b.cout_voyage_st, 'Coût du sous-traitant'), b.actif !== false, lienGps(b.lien_gps), telephone(b.telephone)];
    },
    // Un chauffeur ne conduit qu'un camion : s'il était sur un autre camion, il en est retiré
    avant: async (b, id) => {
      if (!b.chauffeur_id) return;
      const ch = (await q('SELECT nom, actif FROM chauffeurs WHERE id = $1', [b.chauffeur_id])).rows[0];
      if (!ch) throw bad('Chauffeur introuvable.');
      if (!ch.actif) throw bad(`${ch.nom} n'est plus actif : réactivez-le d'abord.`);
      await q('UPDATE camions SET chauffeur_id = NULL WHERE chauffeur_id = $1 AND id IS DISTINCT FROM $2', [b.chauffeur_id, id]);
    },
    // Un camion de la société peut aussi être au parc de location : on indique sa fiche engin et s'il est loué en ce moment
    sel: `SELECT c.*, ch.nom AS chauffeur_nom, ch.telephone AS chauffeur_tel_perso, eg.id AS engin_id, eg.code AS engin_code,
        to_char(c.gps_dernier_signal, 'DD/MM/YYYY HH24:MI') AS gps_signal_txt,
        round(extract(epoch FROM ((now() AT TIME ZONE 'Africa/Casablanca') - c.gps_dernier_signal)) / 3600)::int AS gps_signal_heures,
        (c.gps_expire_le - current_date)::int AS gps_expire_jours,
        EXISTS (SELECT 1 FROM contrats_location cl WHERE cl.engin_id = eg.id AND cl.statut = 'en_cours') AS en_location
      FROM camions c LEFT JOIN chauffeurs ch ON ch.id = c.chauffeur_id LEFT JOIN engins eg ON eg.camion_id = c.id`, ordre: 'c.actif DESC, c.code', alias: 'c',
  },
};
// Prix d'achat, coût de sous-traitance et salaire fixe : réservés aux profils qui voient les coûts
const cacherCouts = (ctx, r) => { if (r && !voitCouts(ctx)) { delete r.prix_achat_m3; delete r.cout_voyage_st; delete r.salaire_fixe; delete r.total_mois; } return r; };
for (const [table, R] of Object.entries(REF)) {
  voyagesRouter.get(`/${table}`, lecture, wrap(async (req, res) => {
    const rows = (await q(`${R.sel} ${req.query.tous === '1' ? '' : `WHERE ${R.alias}.actif`} ORDER BY ${R.ordre}`)).rows;
    res.json(rows.map((r) => cacherCouts(req.ctx, r)));
  }));
  voyagesRouter.post(`/${table}`, need('flotte', 'creer'), wrap(async (req, res) => {
    const v = R.lire(req.body || {});
    if (R.avant) await R.avant(req.body || {}, null);
    const id = (await q(`INSERT INTO ${table} (${R.cols.join(', ')}) VALUES (${R.cols.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING id`, v)).rows[0].id;
    await journaliser(req.ctx, { action: 'creation', entite: table, entiteId: id, libelle: `${table === 'materiaux' ? 'Matériau' : table === 'camions' ? 'Camion' : 'Chauffeur'} ${v[0]} ajouté` });
    if (R.apres) await R.apres(req.body || {}, id);
    res.status(201).json(cacherCouts(req.ctx, (await q(`${R.sel} WHERE ${R.alias}.id = $1`, [id])).rows[0]));
  }));
  voyagesRouter.put(`/${table}/:id`, need('flotte', 'modifier'), wrap(async (req, res) => {
    if (!isUuid(req.params.id)) throw notFound();
    const cur = (await q(`SELECT * FROM ${table} WHERE id = $1`, [req.params.id])).rows[0];
    if (!cur) throw notFound();
    const b = { ...req.body };
    if (!voitCouts(req.ctx)) { if (table === 'materiaux') b.prix_achat_m3 = cur.prix_achat_m3; if (table === 'camions') b.cout_voyage_st = cur.cout_voyage_st; if (table === 'chauffeurs') b.salaire_fixe = cur.salaire_fixe; }
    const v = R.lire(b);
    if (R.avant) await R.avant(b, req.params.id);
    await q(`UPDATE ${table} SET ${R.cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [req.params.id, ...v]);
    if (R.apres) await R.apres(b, req.params.id);
    res.json(cacherCouts(req.ctx, (await q(`${R.sel} WHERE ${R.alias}.id = $1`, [req.params.id])).rows[0]));
  }));
}

// ---------------------------------------------------------------- Paie des chauffeurs
// Dû du mois = salaire fixe + primes des voyages livrés ou facturés ; versé = dépenses de caisse rattachées au chauffeur pour ce mois (avances, salaire)
voyagesRouter.get('/chauffeurs/paie', need('prix_achat', 'voir'), wrap(async (req, res) => {
  const m = /^(\d{4})-(\d{2})$/.exec(String(req.query.mois || '')); if (!m) throw bad('Mois invalide.');
  const debut = `${m[1]}-${m[2]}-01`;
  const rows = (await q(`SELECT ch.id, ch.nom, ch.actif, ch.salaire_fixe, ch.prime_voyage, k.code AS camion_code, k.immatriculation AS camion_immat,
      v.nb AS voyages, v.primes, p.verse, p.nb_versements, f.fonds_en_main
    FROM chauffeurs ch LEFT JOIN camions k ON k.chauffeur_id = ch.id
    CROSS JOIN LATERAL (SELECT count(*)::int AS nb, COALESCE(sum(prime_chauffeur), 0) AS primes FROM voyages
      WHERE chauffeur_id = ch.id AND statut IN ('livre', 'facture') AND date >= $1::date AND date < ($1::date + interval '1 month')) v
    CROSS JOIN LATERAL (SELECT COALESCE(sum(montant), 0) AS verse, count(*)::int AS nb_versements FROM (
        SELECT montant FROM caisse_ecritures WHERE chauffeur_id = ch.id AND paie_mois = $1::date
        UNION ALL SELECT montant FROM fonds_chauffeur_depenses WHERE chauffeur_id = ch.id AND paie_mois = $1::date) x) p
    -- Fonds de route encore en main (remis − rendu − dépensé) : à retenir sur la paie, ou dû par la caisse s'il est négatif
    CROSS JOIN LATERAL (SELECT round(
        COALESCE((SELECT sum(CASE WHEN sens = 'depense' THEN montant ELSE -montant END) FROM caisse_ecritures WHERE fonds_chauffeur_id = ch.id), 0)
      - COALESCE((SELECT sum(montant) FROM fonds_chauffeur_depenses WHERE chauffeur_id = ch.id), 0), 2)::float AS fonds_en_main) f
    WHERE ch.actif OR v.nb > 0 OR p.nb_versements > 0 OR f.fonds_en_main <> 0 ORDER BY ch.actif DESC, ch.nom`, [debut])).rows
    .map((r) => { const du = round2(Number(r.salaire_fixe) + Number(r.primes)); return { ...r, du, reste: round2(du - Number(r.verse)) }; });
  const versements = (await q(`SELECT * FROM (
      SELECT e.id, 'caisse' AS type, e.chauffeur_id, to_char(e.date_ecriture, 'YYYY-MM-DD') AS date, e.libelle, e.montant, e.mode, e.valide_le, e.cree_le
      FROM caisse_ecritures e WHERE e.paie_mois = $1::date AND e.chauffeur_id IS NOT NULL
      UNION ALL SELECT d.id, 'retenue', d.chauffeur_id, to_char(d.date_depense, 'YYYY-MM-DD'), d.libelle, d.montant, 'retenue', NULL, d.cree_le
      FROM fonds_chauffeur_depenses d WHERE d.paie_mois = $1::date) x ORDER BY date, cree_le`, [debut])).rows;
  res.json({ mois: debut, chauffeurs: rows, versements });
}));

// Retenue du reliquat des fonds de route sur la paie : le chauffeur garde l'argent qu'il a en main, compté comme versé pour le mois
// (au plus ce qu'il a en main et ce qui reste à lui payer)
voyagesRouter.post('/chauffeurs/paie/retenue', need('prix_achat', 'voir'), need('caisse', 'creer'), wrap(async (req, res) => {
  const b = req.body || {};
  const m = /^(\d{4})-(\d{2})/.exec(String(b.mois || '')); if (!m) throw bad('Mois invalide.');
  if (!isUuid(b.chauffeur_id)) throw bad('Chauffeur introuvable.');
  const date = isDate(b.date) ? b.date : new Date().toISOString().slice(0, 10);
  const mois = `${m[1]}-${m[2]}-01`;
  const r = await tx(async (c) => {
    const ch = (await c.query('SELECT id, nom FROM chauffeurs WHERE id = $1 FOR UPDATE', [b.chauffeur_id])).rows[0];
    if (!ch) throw bad('Chauffeur introuvable.');
    const enMain = Number((await c.query(`SELECT COALESCE((SELECT sum(CASE WHEN sens = 'depense' THEN montant ELSE -montant END) FROM caisse_ecritures WHERE fonds_chauffeur_id = $1), 0)
      - COALESCE((SELECT sum(montant) FROM fonds_chauffeur_depenses WHERE chauffeur_id = $1), 0) AS m`, [ch.id])).rows[0].m);
    if (!(enMain > 0)) throw bad(`${ch.nom} n'a pas de reliquat de fonds de route en main.`);
    const montant = b.montant != null && b.montant !== '' ? money(b.montant) : round2(enMain);
    if (!(montant > 0)) throw bad('Montant invalide.');
    if (montant > enMain + 0.005) throw bad(`${ch.nom} n'a que ${String(round2(enMain)).replace('.', ',')} Dhs en main.`);
    const cat = (await c.query(`SELECT id FROM caisse_categories WHERE sens = 'depense' AND lower(libelle) = lower('Salaires et avances chauffeurs')`)).rows[0]?.id || null;
    const lib = `Reliquat de fonds de route retenu sur la paie de ${m[2]}/${m[1]}`;
    const d = (await c.query(`INSERT INTO fonds_chauffeur_depenses (chauffeur_id, date_depense, libelle, montant, categorie_id, paie_mois, cree_par) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [ch.id, date, lib, montant, cat, mois, req.ctx.id])).rows[0];
    return { id: d.id, montant, nom: ch.nom };
  });
  await journaliser(req.ctx, { action: 'creation', entite: 'chauffeurs', entiteId: b.chauffeur_id, libelle: `Paie ${m[2]}/${m[1]} de ${r.nom} : reliquat de fonds de route retenu (${String(r.montant).replace('.', ',')} Dhs)` });
  res.status(201).json(r);
}));

// ---------------------------------------------------------------- Pièce d'identité du chauffeur (photo recto / verso)
// Donnée personnelle : visible et modifiable seulement par ceux qui gèrent la flotte
const FACES = ['recto', 'verso'];
voyagesRouter.get('/chauffeurs/:id/piece/:face', need('flotte', 'modifier'), wrap(async (req, res) => {
  if (!isUuid(req.params.id) || !FACES.includes(req.params.face)) throw notFound();
  envoyerImage(res, (await q('SELECT data, type FROM chauffeur_pieces WHERE chauffeur_id = $1 AND face = $2', [req.params.id, req.params.face])).rows[0]);
}));
voyagesRouter.put('/chauffeurs/:id/piece/:face', need('flotte', 'modifier'), wrap(async (req, res) => {
  if (!isUuid(req.params.id) || !FACES.includes(req.params.face)) throw notFound();
  const ch = (await q('SELECT nom FROM chauffeurs WHERE id = $1', [req.params.id])).rows[0]; if (!ch) throw notFound();
  const img = lireImage(req.body?.image, ['image/jpeg', 'image/png', 'image/webp']);
  await q(`INSERT INTO chauffeur_pieces (chauffeur_id, face, data, type) VALUES ($1,$2,$3,$4) ON CONFLICT (chauffeur_id, face) DO UPDATE SET data = $3, type = $4, maj = now()`,
    [req.params.id, req.params.face, img.buf, img.type]);
  await journaliser(req.ctx, { action: 'modification', entite: 'chauffeurs', entiteId: req.params.id, libelle: `Pièce d'identité (${req.params.face}) de ${ch.nom} enregistrée` });
  res.json({ ok: true });
}));
voyagesRouter.delete('/chauffeurs/:id/piece/:face', need('flotte', 'modifier'), wrap(async (req, res) => {
  if (!isUuid(req.params.id) || !FACES.includes(req.params.face)) throw notFound();
  await q('DELETE FROM chauffeur_pieces WHERE chauffeur_id = $1 AND face = $2', [req.params.id, req.params.face]);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- Import des camions depuis Allo GPS
// Lignes collées depuis la plateforme GPS (analysées côté navigateur) : immatriculation, marque/modèle, identifiant du boîtier, kilométrage.
// Rapprochement par immatriculation (sans espaces ni tirets) ; simulation d'abord, puis import des lignes cochées.
const cleImmat = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
voyagesRouter.post('/camions/import-gps', need('flotte', 'creer'), wrap(async (req, res) => {
  const lignes = req.body?.lignes;
  if (!Array.isArray(lignes) || !lignes.length || lignes.length > 300) throw bad('Aucune ligne à importer.');
  const dateOk = (v) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const propres = lignes.map((l) => ({ immatriculation: str(l.immatriculation, 30), marque: str(l.marque, 60), gps_id: l.gps_id ? str(String(l.gps_id), 40) : null,
    compteur_km: l.compteur_km == null || l.compteur_km === '' ? null : num(l.compteur_km, 'Kilométrage'),
    gps_dernier_signal: l.gps_dernier_signal && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(l.gps_dernier_signal) ? l.gps_dernier_signal.replace('T', ' ') : null,
    gps_installe_le: dateOk(l.gps_installe_le), gps_expire_le: dateOk(l.gps_expire_le) }));
  if (propres.some((l) => !l.immatriculation || cleImmat(l.immatriculation).length < 4)) throw bad('Immatriculation manquante ou invalide.');
  const vues = new Set();
  for (const l of propres) { const k = cleImmat(l.immatriculation); if (vues.has(k)) throw bad(`Immatriculation en double : ${l.immatriculation}.`); vues.add(k); }
  const existants = (await q(`SELECT id, code, immatriculation, marque, gps_id, compteur_km, to_char(gps_dernier_signal, 'YYYY-MM-DD HH24:MI:SS') AS gps_dernier_signal,
    to_char(gps_installe_le, 'YYYY-MM-DD') AS gps_installe_le, to_char(gps_expire_le, 'YYYY-MM-DD') AS gps_expire_le FROM camions`)).rows;
  const parImmat = new Map(existants.map((c) => [cleImmat(c.immatriculation), c]));
  const plan = propres.map((l) => {
    const c = parImmat.get(cleImmat(l.immatriculation));
    if (!c) return { ...l, action: 'creer' };
    const diff = (k) => l[k] && String(l[k]).slice(0, 16) !== String(c[k] || '').slice(0, 16);
    const change = (l.marque && !c.marque) || (l.gps_id && l.gps_id !== c.gps_id) || (l.compteur_km != null && Number(l.compteur_km) !== Number(c.compteur_km))
      || diff('gps_dernier_signal') || diff('gps_installe_le') || diff('gps_expire_le');
    return { ...l, action: change ? 'completer' : 'identique', camion: { id: c.id, code: c.code, marque: c.marque } };
  });
  if (req.body.simulation) return res.json({ plan });
  const bilan = await tx(async (cl) => {
    // Codes CAM-NN à la suite des codes existants
    let n = existants.reduce((m, c) => Math.max(m, Number((/^CAM-(\d+)$/i.exec(c.code) || [])[1] || 0)), 0);
    const out = { crees: 0, completes: 0 };
    for (const l of plan) {
      if (l.action === 'creer') {
        n += 1;
        await cl.query('INSERT INTO camions (code, immatriculation, marque, gps_id, compteur_km, gps_dernier_signal, gps_installe_le, gps_expire_le) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
          [`CAM-${String(n).padStart(2, '0')}`, l.immatriculation, l.marque, l.gps_id, l.compteur_km, l.gps_dernier_signal, l.gps_installe_le, l.gps_expire_le]);
        out.crees += 1;
      } else if (l.action === 'completer') {
        await cl.query(`UPDATE camions SET marque = COALESCE(marque, $2), gps_id = COALESCE($3, gps_id), compteur_km = COALESCE($4, compteur_km),
            gps_dernier_signal = COALESCE($5, gps_dernier_signal), gps_installe_le = COALESCE($6, gps_installe_le), gps_expire_le = COALESCE($7, gps_expire_le) WHERE id = $1`,
          [l.camion.id, l.marque, l.gps_id, l.compteur_km, l.gps_dernier_signal, l.gps_installe_le, l.gps_expire_le]);
        out.completes += 1;
      }
    }
    return out;
  });
  await journaliser(req.ctx, { action: 'creation', entite: 'camions', libelle: `Import Allo GPS : ${bilan.crees} camion(s) créé(s), ${bilan.completes} complété(s)` });
  res.json(bilan);
}));

// ---------------------------------------------------------------- Tarifs négociés par client
voyagesRouter.get('/tarifs-voyage', lecture, wrap(async (req, res) => {
  const p = [], w = [];
  if (isUuid(req.query.client)) { p.push(req.query.client); w.push(`t.client_id = $${p.length}`); }
  res.json((await q(`SELECT t.*, cl.nom AS client_nom, m.libelle AS materiau_libelle, m.code AS materiau_code FROM tarifs_voyage t
    JOIN clients cl ON cl.id = t.client_id JOIN materiaux m ON m.id = t.materiau_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY cl.nom, m.libelle, t.chantier NULLS FIRST`, p)).rows);
}));
voyagesRouter.post('/tarifs-voyage', need('voyages', 'modifier'), wrap(async (req, res) => {
  const b = req.body || {};
  if (!isUuid(b.client_id) || !isUuid(b.materiau_id)) throw bad('Choisis le client et le matériau.');
  if (!MODES.includes(b.mode)) throw bad('Mode de facturation invalide.');
  const prix = num(b.prix, 'Prix'); if (prix == null) throw bad('Indique le prix.');
  const r = (await q(`INSERT INTO tarifs_voyage (client_id, materiau_id, chantier, mode, prix) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [b.client_id, b.materiau_id, str(b.chantier, 200), b.mode, money(prix)])).rows[0];
  res.status(201).json(r);
}));
voyagesRouter.delete('/tarifs-voyage/:id', need('voyages', 'modifier'), wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  await q('DELETE FROM tarifs_voyage WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
}));

// Prix proposé : tarif du client pour ce chantier, sinon pour tous ses chantiers, sinon prix du matériau
async function prixPropose(run, { client_id, materiau_id, chantier, mode }) {
  const t = (await run(`SELECT prix, mode FROM tarifs_voyage WHERE client_id = $1 AND materiau_id = $2 AND ($3::text IS NULL OR mode = $3)
      AND (chantier IS NULL OR lower(chantier) = lower($4)) ORDER BY chantier IS NULL, cree_le DESC LIMIT 1`, [client_id, materiau_id, mode || null, chantier || ''])).rows[0];
  if (t) return { prix: Number(t.prix), mode: t.mode, source: 'tarif client' };
  const m = (await run('SELECT prix_vente_m3, unite FROM materiaux WHERE id = $1', [materiau_id])).rows[0];
  return { prix: m?.prix_vente_m3 == null ? null : Number(m.prix_vente_m3), mode: modeMateriau(m?.unite || 'm3'), source: 'prix du matériau' };
}
voyagesRouter.get('/voyages/prix', need('voyages', 'creer'), wrap(async (req, res) => {
  if (!isUuid(req.query.client) || !isUuid(req.query.materiau)) return res.json({ prix: null });
  res.json(await prixPropose(q, { client_id: req.query.client, materiau_id: req.query.materiau, chantier: str(req.query.chantier, 200), mode: req.query.mode }));
}));

// ---------------------------------------------------------------- Voyages
const VSEL = `SELECT v.*, cl.nom AS client_nom, cl.code AS client_code, m.libelle AS materiau_libelle, m.code AS materiau_code, m.unite AS materiau_unite,
    f.nom AS carriere_nom, ca.code AS camion_code, ca.immatriculation AS camion_immat, ch.nom AS chauffeur_nom, d.numero AS facture_numero, d.statut AS facture_statut,
    round(v.quantite * v.prix_unitaire, 2) AS montant_ht,
    round(v.quantite * v.prix_unitaire - v.cout_materiau - v.prime_chauffeur - v.cout_transport_st, 2) AS marge_ht,
    u.trigramme AS cree_par_tri
  FROM voyages v JOIN clients cl ON cl.id = v.client_id JOIN materiaux m ON m.id = v.materiau_id LEFT JOIN fournisseurs f ON f.id = v.carriere_id
  LEFT JOIN camions ca ON ca.id = v.camion_id LEFT JOIN chauffeurs ch ON ch.id = v.chauffeur_id LEFT JOIN documents_vente d ON d.id = v.document_id
  LEFT JOIN utilisateurs u ON u.id = v.cree_par`;
const masquer = (ctx, v) => { if (!voitCouts(ctx)) { delete v.cout_materiau; delete v.prime_chauffeur; delete v.cout_transport_st; delete v.marge_ht; } return v; };

voyagesRouter.get('/voyages', need('voyages', 'voir'), wrap(async (req, res) => {
  const p = [], w = [];
  const add = (sql, val) => { p.push(val); w.push(sql.replace('?', `$${p.length}`)); };
  if (isDate(req.query.du)) add('v.date >= ?', req.query.du);
  if (isDate(req.query.au)) add('v.date <= ?', req.query.au);
  if (isUuid(req.query.client)) add('v.client_id = ?', req.query.client);
  if (isUuid(req.query.camion)) add('v.camion_id = ?', req.query.camion);
  if (isUuid(req.query.chauffeur)) add('v.chauffeur_id = ?', req.query.chauffeur);
  if (isUuid(req.query.carriere)) add('v.carriere_id = ?', req.query.carriere);
  if (['prevu', 'livre', 'facture', 'annule'].includes(req.query.statut)) add('v.statut = ?', req.query.statut);
  if (req.query.a_facturer === '1') w.push(`v.statut = 'livre' AND v.document_id IS NULL`);
  const t = str(req.query.q, 80);
  if (t) add(`(v.numero ILIKE '%' || ? || '%' OR cl.nom ILIKE '%' || $${p.length + 1} || '%' OR v.chantier ILIKE '%' || $${p.length + 1} || '%' OR ca.immatriculation ILIKE '%' || $${p.length + 1} || '%' OR v.bon_carriere ILIKE '%' || $${p.length + 1} || '%')`, t);
  const rows = (await q(`${VSEL} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY v.date DESC, v.heure DESC NULLS LAST, v.cree_le DESC LIMIT 2000`, p)).rows;
  const actifs = rows.filter((v) => v.statut !== 'annule');
  const somme = (k) => round2(actifs.reduce((s, v) => s + Number(v[k] || 0), 0));
  const resume = { nb: actifs.length, m3: somme('volume_m3'), tonnes: somme('poids_t'), ca_ht: somme('montant_ht') };
  if (voitCouts(req.ctx)) Object.assign(resume, { cout_materiau: somme('cout_materiau'), primes: somme('prime_chauffeur'), sous_traitance: somme('cout_transport_st'), marge_ht: somme('marge_ht') });
  res.json({ voyages: rows.map((v) => masquer(req.ctx, v)), resume });
}));

voyagesRouter.get('/voyages/:id', need('voyages', 'voir'), wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  const v = (await q(`${VSEL} WHERE v.id = $1`, [req.params.id])).rows[0];
  if (!v) throw notFound();
  res.json(masquer(req.ctx, v));
}));

// Lecture d'un bon : prix proposé, coûts calculés (achat matériau, prime chauffeur, camion sous-traité)
async function lireVoyage(c, b, ctx, cur = null) {
  if (!isUuid(b.client_id)) throw bad('Choisis le client.');
  if (!isUuid(b.materiau_id)) throw bad('Choisis le matériau.');
  const client = (await c.query('SELECT id FROM clients WHERE id = $1 AND actif', [b.client_id])).rows[0];
  if (!client) throw bad('Client introuvable.');
  const mat = (await c.query('SELECT * FROM materiaux WHERE id = $1', [b.materiau_id])).rows[0];
  if (!mat) throw bad('Matériau introuvable.');
  const camion = isUuid(b.camion_id) ? (await c.query('SELECT * FROM camions WHERE id = $1', [b.camion_id])).rows[0] : null;
  if (b.camion_id && !camion) throw bad('Camion introuvable.');
  const chauffeurId = isUuid(b.chauffeur_id) ? b.chauffeur_id : camion?.chauffeur_id || null;
  const chauffeur = chauffeurId ? (await c.query('SELECT * FROM chauffeurs WHERE id = $1', [chauffeurId])).rows[0] : null;
  const carriereId = isUuid(b.carriere_id) ? b.carriere_id : mat.carriere_id;
  const chantier = str(b.chantier, 200);
  const mode = MODES.includes(b.mode) ? b.mode : null;
  if (mode === 'unite' && ['m3', 'tonne'].includes(mat.unite)) throw bad(`Ce matériau se compte ${mat.unite === 'm3' ? 'au m³' : 'à la tonne'} : choisissez ce mode.`);
  const propose = await prixPropose((s, p) => c.query(s, p), { client_id: client.id, materiau_id: mat.id, chantier, mode });
  const modeF = mode || propose.mode;
  const volume = num(b.volume_m3, 'Volume'), poids = num(b.poids_t, 'Poids');
  // Quantité facturée : au m³ le volume livré, à la tonne le poids pesé (ils priment sur une ancienne quantité renvoyée à la modification),
  // sinon la quantité saisie ; au m³ sans volume, la capacité du camion
  const qSaisie = num(b.quantite, 'Quantité');
  const quantite = modeF === 'm3' ? (volume ?? qSaisie ?? (camion?.capacite_m3 ? Number(camion.capacite_m3) : null))
    : modeF === 'tonne' ? (poids ?? qSaisie) : modeF === 'voyage' ? (qSaisie ?? 1) : qSaisie;
  if (!(quantite > 0)) throw bad(modeF === 'tonne' ? 'Indique le poids livré (bon de pesée).' : modeF === 'm3' ? 'Indique le volume livré (m³).' : modeF === 'unite' ? 'Indique la quantité livrée.' : 'Quantité invalide.');
  const prix = num(b.prix_unitaire, 'Prix', { vide: propose.mode === modeF ? propose.prix : null });
  if (prix == null) throw bad(`Aucun prix ${modeF === 'voyage' ? 'au voyage' : modeF === 'm3' ? 'au m³' : modeF === 'tonne' ? 'à la tonne' : 'à l\'unité'} pour ce client : indique le prix.`);
  // coûts : quantité achetée à la carrière (m³ ou tonnes réels, sinon capacité du camion ; autre unité : la quantité livrée)
  const qteAchat = !['m3', 'tonne'].includes(mat.unite) ? (modeF === 'unite' ? quantite : 0) : mat.unite === 'tonne' ? (poids ?? (modeF === 'tonne' ? quantite : camion?.capacite_t ? Number(camion.capacite_t) : 0))
    : (volume ?? (modeF === 'm3' ? quantite : camion?.capacite_m3 ? Number(camion.capacite_m3) : 0));
  const volumeF = volume ?? (mat.unite === 'm3' && qteAchat > 0 ? round2(qteAchat) : null);
  const poidsF = poids ?? (mat.unite === 'tonne' && qteAchat > 0 ? round2(qteAchat) : null);
  // Coût de l'achat à la carrière : le montant réellement payé s'il est saisi sur le BL, sinon l'estimation quantité achetée × prix d'achat.
  // Un compte qui ne voit pas les coûts ne le change pas (le montant saisi auparavant est gardé).
  const estime = round2(qteAchat * Number(mat.prix_achat_m3 || 0));
  let coutMat = estime, coutSaisi = false;
  if (voitCouts(ctx) && b.achat_montant !== undefined) {
    if (b.achat_montant !== '' && b.achat_montant != null) { coutMat = money(b.achat_montant); coutSaisi = true; if (!(coutMat >= 0)) throw bad('Montant payé à la carrière invalide.'); }
  } else if (cur?.cout_saisi) { coutMat = Number(cur.cout_materiau); coutSaisi = true; }
  // Qui a payé la carrière : le chauffeur (fonds de route), la caisse, ou à crédit
  let payePar = voitCouts(ctx) && b.achat_paye_par !== undefined ? (['chauffeur', 'caisse', 'credit'].includes(b.achat_paye_par) ? b.achat_paye_par : null) : (cur?.achat_paye_par ?? null);
  if (payePar === 'chauffeur' && !chauffeur && coutMat > 0) throw bad('Choisissez le chauffeur qui a payé la carrière, ou « payé par la caisse ».');
  if (payePar === 'chauffeur' && camion?.sous_traitant && coutMat > 0) throw bad('Un camion sous-traitant : l\'achat ne se paie pas sur les fonds de route d\'un chauffeur de la société.');
  const statut = ['prevu', 'livre'].includes(b.statut) ? b.statut : (cur?.statut === 'prevu' ? 'prevu' : 'livre');
  return {
    date: isDate(b.date) ? b.date : aujourdhui(), heure: /^\d{1,2}:\d{2}/.test(b.heure || '') ? b.heure : null, statut,
    client_id: client.id, chantier, materiau_id: mat.id, carriere_id: carriereId || null, camion_id: camion?.id || null, chauffeur_id: chauffeur?.id || null,
    mode: modeF, quantite: round2(quantite), volume_m3: volumeF, poids_t: poidsF, prix_unitaire: money(prix), taux_tva: Number(mat.taux_tva),
    cout_materiau: coutMat, cout_saisi: coutSaisi, achat_paye_par: payePar, prime_chauffeur: chauffeur && !camion?.sous_traitant ? Number(chauffeur.prime_voyage) : 0,
    cout_transport_st: camion?.sous_traitant ? Number(camion.cout_voyage_st || 0) : 0,
    bon_carriere: str(b.bon_carriere, 60), signe_par: str(b.signe_par, 120), notes: str(b.notes, 1000),
    ...{ _qa: round2(qteAchat) },
  };
}
// Quantité achetée (pour le paiement de l'achat) : ôtée avant l'écriture en base
const sansQa = (v) => { const { _qa, ...r } = v; return [r, _qa]; };

// Paiement de l'achat à la carrière tenu à jour depuis le BL : dépense du chauffeur sur ses fonds de route, ou dépense au registre de caisse
async function syncAchat(c, id, ctx) {
  const v = (await c.query(`SELECT v.*, m.libelle AS materiau_libelle, m.unite FROM voyages v JOIN materiaux m ON m.id = v.materiau_id WHERE v.id = $1`, [id])).rows[0];
  const qa = Number(v.volume_m3 ?? v.poids_t ?? (v.mode === 'unite' ? v.quantite : 0)) || null;
  const lib = `Achat carrière — BL ${v.numero} · ${v.materiau_libelle}`;
  const cat = (await c.query(`SELECT id FROM caisse_categories WHERE sens = 'depense' AND lower(libelle) = lower('Achat carrière (tout-venant)')`)).rows[0]?.id || null;
  const actif = v.statut !== 'annule' && Number(v.cout_materiau) > 0;
  const veutChauffeur = actif && v.achat_paye_par === 'chauffeur' && v.chauffeur_id, veutCaisse = actif && v.achat_paye_par === 'caisse';
  // Registre de caisse (une dépense visée ne change plus d'ici)
  const ec = (await c.query('SELECT * FROM caisse_ecritures WHERE voyage_id = $1', [id])).rows[0];
  if (ec && ec.valide_le && (!veutCaisse || Number(ec.montant) !== Number(v.cout_materiau) || String(ec.date_ecriture?.toISOString?.().slice(0, 10) ?? ec.date_ecriture) !== String(v.date?.toISOString?.().slice(0, 10) ?? v.date)))
    throw bad(`L'achat carrière de ce BL est déjà visé au registre de caisse : retirez d'abord le visa pour le modifier.`);
  if (veutCaisse) {
    const vals = [v.date, lib, v.cout_materiau, cat, v.carriere_id, v.materiau_id, qa, v.bon_carriere];
    if (ec) await c.query(`UPDATE caisse_ecritures SET date_ecriture = $2, libelle = $3, montant = $4, categorie_id = $5, fournisseur_id = $6, tiers = (SELECT nom FROM fournisseurs WHERE id = $6),
        materiau_id = $7, quantite = $8, reference = $9, modifie_par = $10, modifie_le = now() WHERE id = $1`, [ec.id, ...vals, ctx.id]);
    else await c.query(`INSERT INTO caisse_ecritures (date_ecriture, libelle, sens, montant, mode, categorie_id, fournisseur_id, tiers, materiau_id, quantite, reference, voyage_id, cree_par)
        VALUES ($1, $2, 'depense', $3, 'especes', $4, $5, (SELECT nom FROM fournisseurs WHERE id = $5), $6, $7, $8, $9, $10)`, [...vals, id, ctx.id]);
  } else if (ec) await c.query('DELETE FROM caisse_ecritures WHERE id = $1', [ec.id]);
  // Fonds de route du chauffeur
  if (veutChauffeur) {
    await c.query(`INSERT INTO fonds_chauffeur_depenses (chauffeur_id, date_depense, libelle, montant, categorie_id, fournisseur_id, materiau_id, quantite, reference, voyage_id, cree_par)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      ON CONFLICT (voyage_id) DO UPDATE SET chauffeur_id = EXCLUDED.chauffeur_id, date_depense = EXCLUDED.date_depense, libelle = EXCLUDED.libelle, montant = EXCLUDED.montant,
        categorie_id = EXCLUDED.categorie_id, fournisseur_id = EXCLUDED.fournisseur_id, materiau_id = EXCLUDED.materiau_id, quantite = EXCLUDED.quantite, reference = EXCLUDED.reference,
        modifie_par = EXCLUDED.cree_par, modifie_le = now()`,
      [v.chauffeur_id, v.date, lib, v.cout_materiau, cat, v.carriere_id, v.materiau_id, qa, v.bon_carriere, id, ctx.id]);
  } else await c.query('DELETE FROM fonds_chauffeur_depenses WHERE voyage_id = $1', [id]);
}

voyagesRouter.post('/voyages', need('voyages', 'creer'), wrap(async (req, res) => {
  const r = await tx(async (c) => {
    const [v] = sansQa(await lireVoyage(c, req.body || {}, req.ctx));
    v.numero = (await c.query(`SELECT prochain_numero('bon_voyage', $1) AS n`, [v.date])).rows[0].n;
    const cols = Object.keys(v);
    const id = (await c.query(`INSERT INTO voyages (${cols.join(', ')}, cree_par) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(',')}, $${cols.length + 1}) RETURNING id`,
      [...Object.values(v), req.ctx.id])).rows[0].id;
    await syncAchat(c, id, req.ctx);
    return { id, numero: v.numero };
  });
  res.status(201).json(masquer(req.ctx, (await q(`${VSEL} WHERE v.id = $1`, [r.id])).rows[0]));
}));

// Plusieurs voyages identiques d'un coup (même camion, même chantier, dans la journée)
voyagesRouter.post('/voyages/serie', need('voyages', 'creer'), wrap(async (req, res) => {
  const n = Number(req.body?.nombre);
  if (!Number.isInteger(n) || n < 1 || n > 50) throw bad('Nombre de voyages invalide (1 à 50).');
  const ids = await tx(async (c) => {
    const [v] = sansQa(await lireVoyage(c, req.body || {}, req.ctx));
    const cols = Object.keys(v), out = [];
    for (let i = 0; i < n; i++) {
      const numero = (await c.query(`SELECT prochain_numero('bon_voyage', $1) AS n`, [v.date])).rows[0].n;
      out.push((await c.query(`INSERT INTO voyages (${cols.join(', ')}, numero, cree_par) VALUES (${cols.map((_, k) => '$' + (k + 1)).join(',')}, $${cols.length + 1}, $${cols.length + 2}) RETURNING id`,
        [...Object.values(v), numero, req.ctx.id])).rows[0].id);
      await syncAchat(c, out.at(-1), req.ctx);
    }
    return out;
  });
  res.status(201).json({ ids });
}));

voyagesRouter.put('/voyages/:id', need('voyages', 'modifier'), wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  await tx(async (c) => {
    const cur = (await c.query('SELECT * FROM voyages WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!cur) throw notFound();
    if (cur.statut === 'facture' || cur.document_id) throw bad('Ce voyage est sur une facture : il ne se modifie plus (supprime la facture en brouillon ou fais un avoir).');
    if (cur.statut === 'annule') throw bad('Ce voyage est annulé.');
    const [v] = sansQa(await lireVoyage(c, req.body || {}, req.ctx, cur));
    await c.query(`UPDATE voyages SET ${Object.keys(v).map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [cur.id, ...Object.values(v)]);
    await syncAchat(c, cur.id, req.ctx);
  });
  res.json(masquer(req.ctx, (await q(`${VSEL} WHERE v.id = $1`, [req.params.id])).rows[0]));
}));

voyagesRouter.post('/voyages/:id/annuler', need('voyages', 'modifier'), wrap(async (req, res) => {
  const cur = (await q('SELECT numero, statut, document_id FROM voyages WHERE id = $1', [req.params.id])).rows[0];
  if (!cur) throw notFound();
  if (cur.document_id) throw bad('Ce voyage est sur une facture : retire-le d\'abord de la facture.');
  await tx(async (c) => {
    await c.query(`UPDATE voyages SET statut = 'annule', notes = concat_ws(E'\\n', notes, $2::text) WHERE id = $1`, [req.params.id, str(req.body?.motif, 300) && 'Annulé : ' + str(req.body.motif, 300)]);
    await syncAchat(c, req.params.id, req.ctx);   // l'achat payé (caisse ou fonds de route) disparaît avec le BL annulé
  });
  await journaliser(req.ctx, { action: 'annulation', entite: 'voyage', entiteId: req.params.id, libelle: `BL ${cur.numero} annulé` });
  res.json({ ok: true });
}));

voyagesRouter.get('/voyages/:id/pdf', need('voyages', 'voir'), wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  const v = (await q(`${VSEL} WHERE v.id = $1`, [req.params.id])).rows[0];
  if (!v) throw notFound();
  const buf = await pdfBonVoyage(v, { prix: req.query.prix === '1' });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${v.numero}.pdf"`);
  res.send(buf);
}));

// ---------------------------------------------------------------- Facture mensuelle récapitulative
// Voyages livrés et pas encore facturés d'un client sur la période → une facture brouillon (FV à la validation),
// une ligne par matériau / chantier / prix ; le détail des bons est joint en annexe (PDF récapitulatif).
voyagesRouter.post('/voyages/facturer', need('voyages', 'valider'), wrap(async (req, res) => {
  const b = req.body || {};
  if (!isUuid(b.client_id)) throw bad('Choisis le client.');
  if (!isDate(b.du) || !isDate(b.au) || b.au < b.du) throw bad('Période invalide.');
  if (!can(req.ctx, 'ventes', 'creer')) throw bad('Il faut aussi le droit « Ventes : créer » pour préparer la facture.');
  const docId = await tx(async (c) => {
    const vs = (await c.query(`SELECT v.*, m.libelle AS materiau_libelle, m.unite AS materiau_unite FROM voyages v JOIN materiaux m ON m.id = v.materiau_id
      WHERE v.client_id = $1 AND v.date BETWEEN $2 AND $3 AND v.statut = 'livre' AND v.document_id IS NULL ORDER BY v.date, v.cree_le FOR UPDATE OF v`, [b.client_id, b.du, b.au])).rows;
    if (!vs.length) throw bad('Aucun voyage livré à facturer pour ce client sur la période.');
    const groupes = new Map();
    for (const v of vs) {
      const k = [v.materiau_id, (v.chantier || '').toLowerCase(), v.mode, v.prix_unitaire, v.taux_tva].join('|');
      const g = groupes.get(k) || { v, quantite: 0, nb: 0 };
      g.quantite = round2(g.quantite + Number(v.quantite)); g.nb += 1; groupes.set(k, g);
    }
    const fmtD = (d) => d.split('-').reverse().join('/');
    const UNITE = { voyage: 'voyage(s)', m3: 'm³', tonne: 't' };
    const UNITE_MAT = { kg: 'kg', sac: 'sac(s)', big_bag: 'big bag(s)', unite: 'unité(s)', litre: 'litre(s)', m2: 'm²', ml: 'ml' };
    const uniteG = (v) => (v.mode === 'unite' ? UNITE_MAT[v.materiau_unite] || 'unité(s)' : UNITE[v.mode]);
    const lignes = [...groupes.values()].map((g, i) => ({
      ordre: i, article_id: null, designation: `${g.v.materiau_libelle}${g.v.chantier ? ' — chantier ' + g.v.chantier : ''} — ${g.nb} voyage(s)${g.v.mode !== 'voyage' ? `, ${g.quantite} ${uniteG(g.v)}` : ''} du ${fmtD(b.du)} au ${fmtD(b.au)}`,
      quantite: g.quantite, prix_unitaire_ht: Number(g.v.prix_unitaire), remise_pct: 0, taux_tva: Number(g.v.taux_tva),
      total_ht: round2(g.quantite * Number(g.v.prix_unitaire)), cout_unitaire: null }));
    const t = totaux(lignes, 0);
    const d = (await c.query(`INSERT INTO documents_vente (type, activite, date, client_id, reference_client, total_ht, total_tva, total_ttc, notes, retour_stock, cree_par)
      VALUES ('facture', 'voyage', $1, $2, $3, $4, $5, $6, $7, FALSE, $8) RETURNING id`,
      [isDate(b.date) ? b.date : aujourdhui(), b.client_id, str(b.reference_client, 80), t.total_ht, t.total_tva, t.total_ttc,
        `Livraisons de tout-venant du ${fmtD(b.du)} au ${fmtD(b.au)} : ${vs.length} bon(s) de livraison (détail en annexe).`, req.ctx.id])).rows[0];
    await enregistrerLignes(c, 'lignes_vente', d.id, lignes);
    await c.query(`UPDATE voyages SET document_id = $2 WHERE id = ANY($1)`, [vs.map((v) => v.id), d.id]);
    return d.id;
  });
  res.status(201).json({ document_id: docId });
}));

// Récapitulatif des bons d'une facture (annexe PDF) ou d'un client sur une période
voyagesRouter.get('/voyages-recap/pdf', need('voyages', 'voir'), wrap(async (req, res) => {
  const p = [], w = [`v.statut <> 'annule'`];
  if (isUuid(req.query.document)) { p.push(req.query.document); w.push(`v.document_id = $${p.length}`); }
  else {
    if (!isUuid(req.query.client) || !isDate(req.query.du) || !isDate(req.query.au)) throw bad('Indique le client et la période.');
    p.push(req.query.client, req.query.du, req.query.au); w.push('v.client_id = $1 AND v.date BETWEEN $2 AND $3');
  }
  const rows = (await q(`${VSEL} WHERE ${w.join(' AND ')} ORDER BY v.date, v.heure NULLS LAST, v.cree_le`, p)).rows;
  if (!rows.length) throw bad('Aucun voyage.');
  const doc = isUuid(req.query.document) ? (await q('SELECT numero, date FROM documents_vente WHERE id = $1', [req.query.document])).rows[0] : null;
  const buf = await pdfRecapVoyages(rows, { document: doc, du: req.query.du, au: req.query.au });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="releve-voyages.pdf"`);
  res.send(buf);
}));

// ---------------------------------------------------------------- Situation d'un camion sur une période
// Voyages de tout-venant, locations (le camion est aussi au parc d'engins), recettes et charges (caisse, fonds de route, gasoil, atelier), résultat.
voyagesRouter.get('/camions/:id/situation', lecture, wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  const du = isDate(req.query.du) ? req.query.du : null, au = isDate(req.query.au) ? req.query.au : null;
  const cam = (await q(`SELECT c.*, ch.nom AS chauffeur_nom, e.id AS engin_id, e.code AS engin_code, e.designation AS engin_designation, e.hors_service
    FROM camions c LEFT JOIN chauffeurs ch ON ch.id = c.chauffeur_id LEFT JOIN engins e ON e.camion_id = c.id WHERE c.id = $1`, [req.params.id])).rows[0];
  if (!cam) throw notFound();
  const P = [cam.id, du, au, cam.engin_id];
  const DANS = (col) => `($2::date IS NULL OR ${col} >= $2) AND ($3::date IS NULL OR ${col} <= $3)`;
  const couts = voitCouts(req.ctx);
  const voyages = can(req.ctx, 'voyages', 'voir')
    ? (await q(`${VSEL} WHERE v.camion_id = $1 AND ${DANS('v.date')} ORDER BY v.date DESC, v.heure DESC NULLS LAST, v.cree_le DESC LIMIT 500`, P.slice(0, 3))).rows.map((v) => masquer(req.ctx, v)) : null;
  const rv = (await q(`SELECT count(*)::int AS nb, count(DISTINCT v.date)::int AS jours, COALESCE(sum(v.quantite * v.prix_unitaire), 0) AS ca_ht,
      COALESCE(sum(v.volume_m3), 0) AS m3, COALESCE(sum(v.poids_t), 0) AS tonnes,
      COALESCE(sum(v.cout_materiau), 0) AS cout_materiau, COALESCE(sum(v.prime_chauffeur), 0) AS primes, COALESCE(sum(v.cout_transport_st), 0) AS sous_traitance,
      count(*) FILTER (WHERE v.statut = 'livre' AND v.document_id IS NULL)::int AS a_facturer
    FROM voyages v WHERE v.camion_id = $1 AND v.statut <> 'annule' AND ${DANS('v.date')}`, P.slice(0, 3))).rows[0];
  const parClient = (await q(`SELECT cl.id, cl.nom, count(*)::int AS nb, COALESCE(sum(v.quantite * v.prix_unitaire), 0)::float AS ca_ht
    FROM voyages v JOIN clients cl ON cl.id = v.client_id WHERE v.camion_id = $1 AND v.statut <> 'annule' AND ${DANS('v.date')} GROUP BY cl.id, cl.nom ORDER BY 4 DESC LIMIT 20`, P.slice(0, 3))).rows;
  // Locations : contrats de l'engin relié qui touchent la période, et chiffre d'affaires facturé sur la période
  let locations = [], caLocation = 0, joursLoues = 0;
  if (cam.engin_id) {
    locations = (await q(`SELECT c.id, c.numero, c.statut, c.date_sortie, c.date_retour, c.date_retour_prevue, c.chantier, cl.nom AS client_nom,
        GREATEST(0, LEAST(COALESCE(c.date_retour, current_date), COALESCE($3::date, current_date)) - GREATEST(c.date_sortie, COALESCE($2::date, c.date_sortie)) + 1)::int AS jours
      FROM contrats_location c JOIN clients cl ON cl.id = c.client_id
      WHERE $1::uuid IS NOT NULL AND c.engin_id = $4 AND c.statut IN ('en_cours', 'clos') AND ($3::date IS NULL OR c.date_sortie <= $3) AND ($2::date IS NULL OR COALESCE(c.date_retour, current_date) >= $2)
      ORDER BY c.date_sortie DESC`, P)).rows;
    joursLoues = locations.reduce((t, c) => t + c.jours, 0);
    caLocation = Number((await q(`SELECT COALESCE(sum(CASE d.type WHEN 'facture' THEN d.total_ht ELSE -d.total_ht END), 0) AS ca FROM documents_vente d
      WHERE $1::uuid IS NOT NULL AND d.statut = 'valide' AND d.activite = 'location' AND ${DANS('d.date')}
        AND (d.id IN (SELECT cf.document_id FROM contrat_factures cf JOIN contrats_location c ON c.id = cf.contrat_id WHERE c.engin_id = $4)
          OR d.document_origine_id IN (SELECT cf.document_id FROM contrat_factures cf JOIN contrats_location c ON c.id = cf.contrat_id WHERE c.engin_id = $4))`, P)).rows[0].ca);
  }
  const VEH = `(camion_id = $1 OR ($4::uuid IS NOT NULL AND engin_id = $4))`;
  let charges = null;
  if (couts) {
    const caisse = (await q(`SELECT e.sens, COALESCE(cc.libelle, 'Sans catégorie') AS categorie, sum(e.montant)::float AS montant, count(*)::int AS nb
      FROM caisse_ecritures e LEFT JOIN caisse_categories cc ON cc.id = e.categorie_id
      WHERE (e.camion_id = $1 OR ($4::uuid IS NOT NULL AND e.engin_id = $4)) AND e.fonds_chauffeur_id IS NULL AND e.voyage_id IS NULL AND ${DANS('e.date_ecriture')} GROUP BY 1, 2 ORDER BY 3 DESC`, P)).rows;
    const fonds = (await q(`SELECT COALESCE(cc.libelle, 'Dépenses du chauffeur') AS categorie, sum(d.montant)::float AS montant, count(*)::int AS nb
      FROM fonds_chauffeur_depenses d LEFT JOIN caisse_categories cc ON cc.id = d.categorie_id
      WHERE (d.camion_id = $1 OR ($4::uuid IS NOT NULL AND d.engin_id = $4)) AND d.paie_mois IS NULL AND d.voyage_id IS NULL AND ${DANS('d.date_depense')} GROUP BY 1 ORDER BY 2 DESC`, P)).rows;
    const g = (await q(`SELECT COALESCE(sum(litres), 0)::float AS litres, COALESCE(sum(montant), 0)::float AS montant, count(*)::int AS nb FROM pleins_gasoil WHERE ${VEH} AND ${DANS('date')}`, P)).rows[0];
    const atelier = cam.engin_id ? Number((await q(`SELECT COALESCE(sum(l.quantite * COALESCE(l.cout_unitaire, 0)), 0) AS c FROM lignes_reparation l JOIN ordres_reparation o ON o.id = l.ordre_id
      WHERE $1::uuid IS NOT NULL AND o.engin_id = $4 AND o.pour = 'parc' AND o.statut <> 'annule' AND ${DANS('o.date_entree')}`, P)).rows[0].c) : 0;
    const lignes = [
      ...(Number(rv.cout_materiau) ? [{ poste: 'Achat du matériau (voyages)', montant: round2(rv.cout_materiau) }] : []),
      ...(Number(rv.primes) ? [{ poste: 'Primes chauffeur (voyages)', montant: round2(rv.primes) }] : []),
      ...(Number(rv.sous_traitance) ? [{ poste: 'Sous-traitance du transport', montant: round2(rv.sous_traitance) }] : []),
      ...(g.montant ? [{ poste: `Gasoil (${String(round2(g.litres)).replace('.', ',')} l, ${g.nb} plein${g.nb > 1 ? 's' : ''})`, montant: round2(g.montant) }] : []),
      ...caisse.filter((x) => x.sens === 'depense').map((x) => ({ poste: `${x.categorie} — caisse`, montant: round2(x.montant), nb: x.nb })),
      ...fonds.map((x) => ({ poste: `${x.categorie} — payé par le chauffeur`, montant: round2(x.montant), nb: x.nb })),
      ...(atelier ? [{ poste: 'Atelier (réparations)', montant: round2(atelier) }] : []),
    ];
    const recettesCaisse = caisse.filter((x) => x.sens === 'recette').map((x) => ({ poste: `${x.categorie} — caisse`, montant: round2(x.montant), nb: x.nb }));
    charges = { lignes, recettes_caisse: recettesCaisse, total: round2(lignes.reduce((t, x) => t + x.montant, 0)), litres: g.litres };
  }
  const recettes = round2(Number(rv.ca_ht) + caLocation + (charges ? charges.recettes_caisse.reduce((t, x) => t + x.montant, 0) : 0));
  res.json({
    camion: cam, du, au, voyages, locations, par_client: parClient,
    resume: { voyages: rv.nb, jours_voyage: rv.jours, ca_voyages: round2(rv.ca_ht), m3: round2(rv.m3), tonnes: round2(rv.tonnes), a_facturer: rv.a_facturer,
      locations: locations.length, jours_loues: joursLoues, ca_location: round2(caLocation), recettes,
      ...(charges ? { charges: charges.total, resultat: round2(recettes - charges.total) } : {}) },
    charges,
  });
}));

// ---------------------------------------------------------------- Carrières : quantités et montants dus sur une période
voyagesRouter.get('/carrieres/releve', need('prix_achat', 'voir'), wrap(async (req, res) => {
  const du = isDate(req.query.du) ? req.query.du : aujourdhui().slice(0, 8) + '01', au = isDate(req.query.au) ? req.query.au : aujourdhui();
  res.json({ du, au, lignes: (await q(`SELECT f.id AS carriere_id, f.nom AS carriere, m.libelle AS materiau, count(*)::int AS voyages,
      COALESCE(sum(v.volume_m3), 0) AS m3, COALESCE(sum(v.poids_t), 0) AS tonnes, sum(v.cout_materiau) AS montant
    FROM voyages v JOIN materiaux m ON m.id = v.materiau_id LEFT JOIN fournisseurs f ON f.id = v.carriere_id
    WHERE v.statut <> 'annule' AND v.date BETWEEN $1 AND $2 GROUP BY f.id, f.nom, m.libelle ORDER BY f.nom NULLS LAST, m.libelle`, [du, au])).rows });
}));

// ---------------------------------------------------------------- Gasoil
voyagesRouter.get('/gasoil', need('flotte', 'voir'), wrap(async (req, res) => {
  const du = isDate(req.query.du) ? req.query.du : null, au = isDate(req.query.au) ? req.query.au : null;
  const rows = (await q(`SELECT g.*, ca.code AS camion_code, ca.immatriculation, e.code AS engin_code, e.designation AS engin_designation FROM pleins_gasoil g
    LEFT JOIN camions ca ON ca.id = g.camion_id LEFT JOIN engins e ON e.id = g.engin_id
    WHERE ($1::date IS NULL OR g.date >= $1) AND ($2::date IS NULL OR g.date <= $2) ORDER BY g.date DESC, g.cree_le DESC LIMIT 1000`, [du, au])).rows;
  // Par camion : litres, montant, voyages et gasoil moyen par voyage sur la période
  const parCamion = (await q(`SELECT ca.id, ca.code, ca.immatriculation,
      COALESCE((SELECT sum(litres) FROM pleins_gasoil g WHERE g.camion_id = ca.id AND ($1::date IS NULL OR g.date >= $1) AND ($2::date IS NULL OR g.date <= $2)), 0) AS litres,
      COALESCE((SELECT sum(montant) FROM pleins_gasoil g WHERE g.camion_id = ca.id AND ($1::date IS NULL OR g.date >= $1) AND ($2::date IS NULL OR g.date <= $2)), 0) AS montant,
      (SELECT count(*) FROM voyages v WHERE v.camion_id = ca.id AND v.statut <> 'annule' AND ($1::date IS NULL OR v.date >= $1) AND ($2::date IS NULL OR v.date <= $2))::int AS voyages
    FROM camions ca WHERE ca.actif AND ca.sous_traitant IS NULL ORDER BY ca.code`, [du, au])).rows
    .map((c) => ({ ...c, litres: Number(c.litres), montant: Number(c.montant), par_voyage: c.voyages ? round2(Number(c.montant) / c.voyages) : null }));
  res.json({ pleins: rows, par_camion: parCamion });
}));
voyagesRouter.post('/gasoil', need('voyages', 'creer'), wrap(async (req, res) => {
  const b = req.body || {};
  if (!isUuid(b.camion_id) && !isUuid(b.engin_id)) throw bad('Choisis le camion ou l\'engin.');
  const litres = num(b.litres, 'Litres'); const montant = num(b.montant, 'Montant');
  if (!(litres > 0) || montant == null) throw bad('Indique les litres et le montant.');
  const r = (await q(`INSERT INTO pleins_gasoil (camion_id, engin_id, date, litres, montant, kilometrage, station, reference, cree_par)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [isUuid(b.camion_id) ? b.camion_id : null, isUuid(b.engin_id) ? b.engin_id : null, isDate(b.date) ? b.date : aujourdhui(),
    litres, money(montant), num(b.kilometrage, 'Kilométrage'), str(b.station, 120), str(b.reference, 60), req.ctx.id])).rows[0];
  res.status(201).json(r);
}));
voyagesRouter.delete('/gasoil/:id', need('flotte', 'supprimer'), wrap(async (req, res) => {
  if (!isUuid(req.params.id)) throw notFound();
  await q('DELETE FROM pleins_gasoil WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- Tableau des voyages (accueil)
voyagesRouter.get('/voyages-resume', need('voyages', 'voir'), wrap(async (req, res) => {
  const r = (await q(`SELECT
      count(*) FILTER (WHERE date = current_date AND statut <> 'annule')::int AS jour,
      count(*) FILTER (WHERE date >= date_trunc('month', current_date) AND statut <> 'annule')::int AS mois,
      COALESCE(sum(quantite * prix_unitaire) FILTER (WHERE date >= date_trunc('month', current_date) AND statut <> 'annule'), 0) AS ca_mois,
      count(*) FILTER (WHERE statut = 'livre' AND document_id IS NULL)::int AS a_facturer,
      COALESCE(sum(quantite * prix_unitaire) FILTER (WHERE statut = 'livre' AND document_id IS NULL), 0) AS a_facturer_ht
    FROM voyages`)).rows[0];
  res.json({ jour: r.jour, mois: r.mois, ca_mois: round2(r.ca_mois), a_facturer: r.a_facturer, a_facturer_ht: round2(r.a_facturer_ht) });
}));
