import { Router } from 'express';
import { q, tx } from '../db.js';
import { wrap, bad, notFound, str, isUuid, money, round2 } from '../util.js';
import { need } from '../perms.js';
import { journaliser } from '../audit.js';
import { lireLignes, totaux, enregistrerLignes, controlerPrix, sortirStock } from '../documents.js';
import { detailVente } from './ventes.js';

export const comptoirRouter = Router();
const MODES = ['especes', 'carte', 'cheque', 'virement'];

async function sessionOuverte(c = { query: q }) {
  const s = (await c.query(`SELECT s.*, u.nom AS ouverte_par_nom FROM caisse_sessions s JOIN utilisateurs u ON u.id = s.ouverte_par WHERE s.fermee_le IS NULL`)).rows[0];
  if (!s) return null;
  const t = (await c.query(`SELECT count(*)::int AS nb, COALESCE(sum(total_ttc), 0) AS total FROM documents_vente WHERE session_id = $1 AND statut = 'valide'`, [s.id])).rows[0];
  const modes = (await c.query(`SELECT r.mode, sum(i.montant) AS montant FROM imputations i JOIN reglements r ON r.id = i.reglement_id
    JOIN documents_vente d ON d.id = i.document_vente_id OR d.id IN (SELECT source_id FROM documents_vente_liens WHERE cible_id = i.document_vente_id)
    WHERE d.session_id = $1 GROUP BY r.mode`, [s.id])).rows;
  const parMode = Object.fromEntries(MODES.map((m) => [m, Number(modes.find((x) => x.mode === m)?.montant || 0)]));
  return { ...s, nb_tickets: t.nb, total: Number(t.total), par_mode: parMode, especes_attendues: round2(Number(s.fond_initial) + parMode.especes) };
}

comptoirRouter.get('/comptoir/session', need('comptoir', 'voir'), wrap(async (_req, res) => res.json(await sessionOuverte())));

comptoirRouter.get('/comptoir/sessions', need('comptoir', 'voir'), wrap(async (_req, res) => {
  res.json((await q(`SELECT s.*, uo.trigramme AS ouverte_tri, uf.trigramme AS fermee_tri,
      (SELECT count(*) FROM documents_vente d WHERE d.session_id = s.id AND d.statut = 'valide')::int AS nb_tickets,
      (SELECT COALESCE(sum(total_ttc), 0) FROM documents_vente d WHERE d.session_id = s.id AND d.statut = 'valide') AS total
    FROM caisse_sessions s JOIN utilisateurs uo ON uo.id = s.ouverte_par LEFT JOIN utilisateurs uf ON uf.id = s.fermee_par ORDER BY s.ouverte_le DESC LIMIT 60`)).rows);
}));

comptoirRouter.post('/comptoir/ouvrir', need('comptoir', 'creer'), wrap(async (req, res) => {
  const fond = money(req.body?.fond_initial ?? 0);
  if (!(fond >= 0)) throw bad('Fond de caisse invalide.');
  if (await sessionOuverte()) throw bad('La caisse est déjà ouverte.');
  await q('INSERT INTO caisse_sessions (ouverte_par, fond_initial) VALUES ($1,$2)', [req.ctx.id, fond]);
  await journaliser(req.ctx, { action: 'caisse', entite: 'caisse', libelle: `Ouverture de caisse, fond ${fond.toFixed(2)} Dhs` });
  res.status(201).json(await sessionOuverte());
}));

comptoirRouter.post('/comptoir/cloturer', need('comptoir', 'valider'), wrap(async (req, res) => {
  const s = await sessionOuverte();
  if (!s) throw bad('Aucune caisse ouverte.');
  const comptees = money(req.body?.especes_comptees);
  if (!(comptees >= 0)) throw bad('Indique les espèces comptées dans le tiroir.');
  await q(`UPDATE caisse_sessions SET fermee_le = now(), fermee_par = $2, especes_comptees = $3, especes_attendues = $4, notes = $5 WHERE id = $1`,
    [s.id, req.ctx.id, comptees, s.especes_attendues, str(req.body?.notes, 500)]);
  const ecart = round2(comptees - s.especes_attendues);
  await journaliser(req.ctx, { action: 'caisse', entite: 'caisse', entiteId: s.id,
    libelle: `Clôture de caisse : ${s.nb_tickets} ticket(s), ${s.total.toFixed(2)} Dhs ; espèces attendues ${s.especes_attendues.toFixed(2)}, comptées ${comptees.toFixed(2)}, écart ${ecart.toFixed(2)}` });
  res.json({ ...s, especes_comptees: comptees, ecart });
}));

// Encaissement d'un ticket : numéro, sortie de stock et règlement(s) dans la même transaction
comptoirRouter.post('/comptoir/tickets', need('comptoir', 'creer'), wrap(async (req, res) => {
  const b = req.body || {};
  const id = await tx(async (c) => {
    const s = (await c.query('SELECT id FROM caisse_sessions WHERE fermee_le IS NULL FOR UPDATE')).rows[0];
    if (!s) throw bad('Ouvre la caisse avant d\'encaisser.');
    const client = isUuid(b.client_id) ? (await c.query('SELECT id, remise_defaut FROM clients WHERE id = $1', [b.client_id])).rows[0]
      : (await c.query(`SELECT id, remise_defaut FROM clients WHERE type = 'comptoir' LIMIT 1`)).rows[0];
    if (!client) throw bad('Client introuvable.');
    const tvaDefaut = (await c.query('SELECT tva_defaut FROM parametres_societe WHERE id = 1')).rows[0].tva_defaut;
    const lignes = await lireLignes(c, b.lignes, { remiseDefaut: client.remise_defaut, tvaDefaut });
    controlerPrix(lignes, req.ctx, b.derogation === true);
    const t = totaux(lignes, 0);

    // paiements : les modes hors espèces sont exacts ; les espèces couvrent le reste, avec rendu monnaie
    const paiements = (Array.isArray(b.paiements) ? b.paiements : []).map((p) => ({ mode: p.mode, montant: p.mode === 'especes' && (p.montant == null || p.montant === '') ? 0 : money(p.montant), reference: str(p.reference, 60), banque: str(p.banque, 60) }));
    if (!paiements.length) throw bad('Indique le mode de paiement.');
    if (paiements.some((p) => !MODES.includes(p.mode) || !(p.montant >= 0))) throw bad('Paiement invalide.');
    const horsEspeces = round2(paiements.filter((p) => p.mode !== 'especes').reduce((x, p) => x + p.montant, 0));
    if (horsEspeces > t.total_ttc + 0.001) throw bad('Les paiements par carte, chèque ou virement dépassent le total.');
    const partEspeces = round2(t.total_ttc - horsEspeces);
    const recu = paiements.some((p) => p.mode === 'especes') ? money(b.montant_recu ?? paiements.find((p) => p.mode === 'especes').montant) : 0;
    if (partEspeces > 0.001 && !(recu >= partEspeces - 0.001)) throw bad(`Il manque ${round2(partEspeces - (recu || 0)).toFixed(2)} Dhs.`);

    const numero = (await c.query(`SELECT prochain_numero('ticket', current_date) AS n`)).rows[0].n;
    const d = (await c.query(`INSERT INTO documents_vente (type, numero, statut, date, client_id, total_ht, total_tva, total_ttc, session_id, mode_paiement, montant_recu, cree_par, valide_par, valide_le)
      VALUES ('ticket', $1, 'valide', current_date, $2, $3, $4, $5, $6, $7, $8, $9, $9, now()) RETURNING id`,
      [numero, client.id, t.total_ht, t.total_tva, t.total_ttc, s.id, paiements.map((p) => p.mode).join('+'), partEspeces > 0 ? recu : null, req.ctx.id])).rows[0];
    await enregistrerLignes(c, 'lignes_vente', d.id, lignes);
    await sortirStock(c, { docId: d.id, type: 'ticket', lignes, ctx: req.ctx, derogation: b.derogation === true });
    const aEnregistrer = [...paiements.filter((p) => p.mode !== 'especes' && p.montant > 0), ...(partEspeces > 0 ? [{ mode: 'especes', montant: partEspeces }] : [])];
    for (const p of aEnregistrer) {
      const r = (await c.query(`INSERT INTO reglements (sens, client_id, date, mode, montant, reference, banque, statut, cree_par) VALUES ('client',$1,current_date,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [client.id, p.mode, p.montant, p.reference, p.banque, p.mode === 'cheque' ? 'en_portefeuille' : 'encaisse', req.ctx.id])).rows[0];
      await c.query('INSERT INTO imputations (reglement_id, document_vente_id, montant) VALUES ($1,$2,$3)', [r.id, d.id, p.montant]);
    }
    return d.id;
  });
  const d = await detailVente(id, req.ctx);
  res.status(201).json({ ...d, rendu: d.montant_recu != null ? round2(d.montant_recu - (d.total_ttc - d.reglements.filter((r) => r.mode !== 'especes').reduce((s, r) => s + Number(r.montant), 0))) : 0 });
}));

// Facture sur demande à partir d'un ticket : pas de seconde sortie de stock, l'encaissement passe sur la facture
comptoirRouter.post('/comptoir/tickets/:id/facture', need('comptoir', 'creer'), wrap(async (req, res) => {
  const fid = await tx(async (c) => {
    const t = (await c.query(`SELECT * FROM documents_vente WHERE id = $1 AND type = 'ticket' FOR UPDATE`, [req.params.id])).rows[0];
    if (!t) throw notFound('Ticket introuvable.');
    if (t.statut !== 'valide') throw bad('Ticket non valide.');
    const deja = (await c.query(`SELECT d.numero FROM documents_vente_liens k JOIN documents_vente d ON d.id = k.cible_id WHERE k.source_id = $1 AND d.type = 'facture'`, [t.id])).rows[0];
    if (deja) throw bad(`Ce ticket a déjà été facturé (${deja.numero}).`);
    const clientId = isUuid(req.body?.client_id) ? req.body.client_id : t.client_id;
    const client = (await c.query('SELECT id FROM clients WHERE id = $1', [clientId])).rows[0];
    if (!client) throw bad('Client introuvable.');
    const numero = (await c.query(`SELECT prochain_numero('facture', current_date) AS n`)).rows[0].n;
    const f = (await c.query(`INSERT INTO documents_vente (type, numero, statut, date, echeance, client_id, total_ht, total_tva, total_ttc, notes, cree_par, valide_par, valide_le)
      VALUES ('facture', $1, 'valide', current_date, current_date, $2, $3, $4, $5, $6, $7, $7, now()) RETURNING id`,
      [numero, client.id, t.total_ht, t.total_tva, t.total_ttc, `Facture du ticket ${t.numero} — payée`, req.ctx.id])).rows[0];
    const lignes = (await c.query('SELECT * FROM lignes_vente WHERE document_id = $1 ORDER BY ordre', [t.id])).rows;
    await enregistrerLignes(c, 'lignes_vente', f.id, lignes);
    await c.query('INSERT INTO documents_vente_liens (source_id, cible_id) VALUES ($1,$2)', [t.id, f.id]);
    await c.query('UPDATE imputations SET document_vente_id = $1 WHERE document_vente_id = $2', [f.id, t.id]);
    await c.query('UPDATE reglements SET client_id = $1 WHERE id IN (SELECT reglement_id FROM imputations WHERE document_vente_id = $2)', [client.id, f.id]);
    return { id: f.id, numero, ticket: t.numero };
  });
  await journaliser(req.ctx, { action: 'validation', entite: 'facture', entiteId: fid.id, libelle: `Facture ${fid.numero} éditée depuis le ticket ${fid.ticket}` });
  res.status(201).json({ id: fid.id, numero: fid.numero });
}));
