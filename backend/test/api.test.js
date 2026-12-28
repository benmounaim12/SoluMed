import test from 'node:test';
import assert from 'node:assert/strict';
process.env.LOGIN_RATE_LIMIT = '1000';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://gestion:gestion@localhost:5432/pieces_test';
if (!/test/.test(process.env.DATABASE_URL)) throw new Error('Les tests réinitialisent la base : utilise une base dont le nom contient « test ».');
const { createApp } = await import('../src/server.js');
const { pool } = await import('../src/db.js');
const { migrate } = await import('../scripts/migrate.js');
const { seedDemo } = await import('../scripts/seed-demo.js');

let server, base;
test.before(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(() => {});
  await seedDemo();
  server = createApp().listen(0); base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { server.close(); await pool.end(); });

class Client {
  constructor() { this.cookie = ''; }
  async req(method, url, body) {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', cookie: this.cookie },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = r.headers.get('set-cookie'); if (sc) this.cookie = sc.split(';')[0];
    const text = await r.text(); let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, body: json };
  }
  get(u) { return this.req('GET', u); } post(u, b) { return this.req('POST', u, b ?? {}); } put(u, b) { return this.req('PUT', u, b); } del(u) { return this.req('DELETE', u); }
}
async function login(email, pw = 'Demo2026!') {
  const c = new Client(); const r = await c.post('/api/auth/login', { email, mot_de_passe: pw });
  assert.equal(r.status, 200, 'login ' + email); c.me = r.body; return c;
}

test('connexion : mauvais mot de passe, sans session, protection CSRF', async () => {
  const c = new Client();
  assert.equal((await c.post('/api/auth/login', { email: 'gerant@exemple.ma', mot_de_passe: 'faux' })).status, 401);
  assert.equal((await c.get('/api/articles')).status, 401);
  const g = await login('gerant@exemple.ma');
  assert.equal(g.me.societe.raison_sociale, 'Pièces Démo SARL');
  const sansEntete = await fetch(base + '/api/articles', { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: g.cookie }, body: '{}' });
  assert.equal(sansEntete.status, 403);
});

test('clients : code automatique, ICE contrôlé, client comptoir protégé', async () => {
  const g = await login('gerant@exemple.ma');
  const r = await g.post('/api/clients', { nom: 'Transports Fès Nord', ice: '003344556000077', plafond_credit: 50000 });
  assert.equal(r.status, 201); assert.equal(r.body.code, 'CL00005'); assert.equal(r.body.solde, 0);
  assert.equal((await g.post('/api/clients', { nom: 'ICE faux', ice: '123' })).status, 400);
  const comptoir = (await g.get('/api/clients')).body[0];
  assert.equal(comptoir.type, 'comptoir');
  assert.equal((await g.del('/api/clients/' + comptoir.id)).status, 400);
});

test('rôles : le gérant est verrouillé, on ne donne pas plus de droits qu\'on en a, il reste un gérant', async () => {
  const g = await login('gerant@exemple.ma');
  const { roles } = (await g.get('/api/roles')).body;
  const gerant = roles.find((r) => r.code === 'gerant'), magasinier = roles.find((r) => r.code === 'magasinier');
  assert.equal((await g.put('/api/roles/' + gerant.id, { libelle: 'Gérant', perms: {} })).status, 403);
  const moi = (await g.get('/api/utilisateurs')).body.find((u) => u.email === 'gerant@exemple.ma');
  assert.equal((await g.put('/api/utilisateurs/' + moi.id, { nom: moi.nom, email: moi.email, role_id: magasinier.id })).status, 400);
  assert.equal((await g.del('/api/utilisateurs/' + moi.id)).status, 400);
});

// ============================================================ Lots 2 à 4
const art = async (c, ref) => (await c.get('/api/articles?q=' + encodeURIComponent(ref))).body.find((a) => a.reference === ref);
const cli = async (c, nom) => (await c.get('/api/clients?q=' + encodeURIComponent(nom))).body[0];
const an = new Date().getFullYear();

test('location : parc, sortie, facture intermédiaire, retour avec facture finale (série FL), caution', async () => {
  const g = await login('gerant@exemple.ma'), mag = await login('magasin@exemple.ma');
  const client = (await g.get('/api/clients')).body.find((c) => c.type !== 'comptoir');
  assert.equal((await mag.post('/api/engins', { code: 'X', designation: 'X' })).status, 403);
  const e = await g.post('/api/engins', { code: 'PEL-01', designation: 'Mini-pelle 3,5 t', marque: 'Kubota', compteur_heures: 1200, tarif_jour: 1500, tarif_heure: 200, tarif_operateur_jour: 300, caution_defaut: 10000 });
  assert.equal(e.status, 201); assert.equal(e.body.statut, 'disponible');
  assert.equal((await g.post('/api/engins', { code: 'pel-01', designation: 'Doublon' })).status, 400);

  // tarif à la journée avec opérateur et transport
  const c = await g.post('/api/contrats', { client_id: client.id, engin_id: e.body.id, mode_tarif: 'jour', avec_operateur: true, transport_ht: 800,
    date_sortie: '2026-03-01', date_retour_prevue: '2026-03-20', chantier: 'Lotissement Al Amal', caution_mode: 'cheque', caution_reference: 'CH 4411' });
  assert.equal(c.status, 201); assert.equal(c.body.prix_unitaire, 1500); assert.equal(c.body.caution_montant, 10000); assert.equal(c.body.prix_operateur_jour, 300);
  const s = await g.post(`/api/contrats/${c.body.id}/sortie`, {});
  assert.equal(s.status, 200); assert.match(s.body.numero, /^CL-2026-\d{5}$/); assert.equal(s.body.caution_statut, 'encaissee'); assert.equal(s.body.compteur_sortie, 1200);
  assert.equal((await g.get('/api/engins/' + e.body.id)).body.statut, 'loue');
  // un second contrat sur le même engin ne peut pas sortir
  const c2 = await g.post('/api/contrats', { client_id: client.id, engin_id: e.body.id, date_sortie: '2026-03-05' });
  assert.equal((await g.post(`/api/contrats/${c2.body.id}/sortie`, {})).status, 400);
  // pas d'atelier dans Solution Med
  assert.equal((await g.post('/api/ordres', { pour: 'parc', engin_id: e.body.id, panne: 'vidange' })).status, 403);

  // facture intermédiaire du 1er au 10 mars : 10 jours de location + 10 jours d'opérateur
  const f1 = await g.post(`/api/contrats/${c.body.id}/facturer`, { au: '2026-03-10' });
  assert.equal(f1.status, 201);
  const d1 = (await g.get('/api/ventes/' + f1.body.document_id)).body;
  assert.equal(d1.activite, 'location'); assert.equal(d1.total_ht, 10 * 1500 + 10 * 300); assert.equal(d1.contrat.numero, s.body.numero);
  // une seconde facture attend la validation de la première
  assert.equal((await g.post(`/api/contrats/${c.body.id}/facturer`, { au: '2026-03-12' })).status, 400);
  const v1 = await g.post(`/api/ventes/${d1.id}/valider`, {});
  assert.equal(v1.status, 200); assert.match(v1.body.numero, /^FL-2026-\d{5}$/);

  // retour le 15 mars : facture finale (11 → 15 = 5 jours) + transport + carburant
  const r = await g.post(`/api/contrats/${c.body.id}/retour`, { date_retour: '2026-03-15', compteur_retour: 1262.5, carburant_ht: 450, etat_retour: 'RAS' });
  assert.equal(r.status, 200); assert.equal(r.body.contrat.statut, 'clos');
  const d2 = (await g.get('/api/ventes/' + r.body.document_id)).body;
  assert.equal(d2.total_ht, 5 * 1500 + 5 * 300 + 800 + 450);
  assert.equal((await g.post(`/api/contrats/${c.body.id}/facturer`, { au: '2026-03-20' })).status, 400);   // contrat clos
  const v2 = await g.post(`/api/ventes/${d2.id}/valider`, {});
  assert.match(v2.body.numero, /^FL-2026-\d{5}$/);
  const eng = (await g.get('/api/engins/' + e.body.id)).body;
  assert.equal(eng.statut, 'disponible'); assert.equal(eng.compteur_heures, 1262.5);
  assert.equal(eng.rentabilite.ca_ht, 15 * 1500 + 15 * 300 + 800 + 450);
  // caution restituée
  const cau = await g.post(`/api/contrats/${c.body.id}/caution`, { statut: 'restituee' });
  assert.equal(cau.body.caution_statut, 'restituee');
  assert.equal((await g.post(`/api/contrats/${c.body.id}/caution`, { statut: 'retenue' })).status, 400);
  // contrat PDF
  const pdf = await fetch(base + `/api/contrats/${c.body.id}/pdf`, { headers: { cookie: g.cookie, 'X-Requested-With': 'fetch' } });
  assert.equal(pdf.status, 200); assert.equal(pdf.headers.get('content-type'), 'application/pdf');

  // tarif horaire avec minimum de 5 h par jour : 3 jours, compteur +12 h → 15 h facturées
  await g.del('/api/contrats/' + c2.body.id);
  const ch = await g.post('/api/contrats', { client_id: client.id, engin_id: e.body.id, mode_tarif: 'heure', minimum_heures_jour: 5, date_sortie: '2026-04-01', caution_montant: 0 });
  assert.equal(ch.body.prix_unitaire, 200);
  await g.post(`/api/contrats/${ch.body.id}/sortie`, {});
  assert.equal((await g.post(`/api/contrats/${ch.body.id}/retour`, { date_retour: '2026-04-03' })).status, 400);   // compteur obligatoire
  const rh = await g.post(`/api/contrats/${ch.body.id}/retour`, { date_retour: '2026-04-03', compteur_retour: 1274.5 });
  assert.equal(rh.status, 200);
  assert.equal((await g.get('/api/ventes/' + rh.body.document_id)).body.total_ht, 15 * 200);
  // la facture brouillon supprimée libère la période ; la refacturation reste possible après retour ? non : contrat clos
  const liste = (await g.get('/api/ventes?activite=location')).body;
  assert.ok(liste.length >= 3 && liste.every((d) => d.activite === 'location'));
});

test('banque : virement client sur le compte, chèque remis puis impayé, frais, virement vers la caisse, rapprochement', async () => {
  const g = await login('gerant@exemple.ma'), com = await login('commercial@exemple.ma');
  assert.equal((await com.get('/api/banque/comptes')).status, 403);
  const bq = (await g.post('/api/banque/comptes', { nom: 'BMCE — compte courant', banque: 'BMCE', solde_initial: 100000, date_solde_initial: '2026-01-01', principal: true })).body;
  const caisse = (await g.post('/api/banque/comptes', { type: 'caisse', nom: 'Caisse magasin', solde_initial: 0, date_solde_initial: '2026-01-01' })).body;
  assert.equal(bq.solde, 100000);
  const client = (await g.get('/api/clients')).body.find((c) => c.type !== 'comptoir');
  // virement reçu : crédité tout de suite
  const v = await g.post('/api/reglements', { sens: 'client', client_id: client.id, mode: 'virement', montant: 1200, compte_id: bq.id, reference: 'VIR-88' });
  assert.equal(v.status, 201); assert.equal(v.body.compte_nom, 'BMCE — compte courant');
  // chèque : en portefeuille, rien en banque ; remis : crédité ; impayé : débité en retour
  const ch = (await g.post('/api/reglements', { sens: 'client', client_id: client.id, mode: 'cheque', montant: 500, reference: '7781', compte_id: bq.id })).body;
  let c1 = (await g.get('/api/banque/comptes')).body.find((c) => c.id === bq.id);
  assert.equal(c1.solde, 101200);
  await g.post(`/api/reglements/${ch.id}/statut`, { statut: 'encaisse', compte_id: bq.id });
  assert.equal((await g.get('/api/banque/comptes')).body.find((c) => c.id === bq.id).solde, 101700);
  await g.post(`/api/reglements/${ch.id}/statut`, { statut: 'impaye' });
  const ops = (await g.get(`/api/banque/operations?compte=${bq.id}`)).body;
  assert.ok(ops.operations.some((o) => o.nature === 'impaye' && o.sens === 'debit' && o.montant === 500));
  assert.equal(ops.cloture, 101200);
  // frais de tenue de compte, virement vers la caisse
  await g.post('/api/banque/operations', { compte_id: bq.id, nature: 'frais_bancaires', montant: 60, date_operation: '2026-11-30' });
  await g.post('/api/banque/operations', { compte_id: bq.id, nature: 'virement_interne', compte_destination_id: caisse.id, montant: 2000, date_operation: '2026-12-01' });
  const cs = (await g.get('/api/banque/comptes')).body;
  assert.equal(cs.find((c) => c.id === bq.id).solde, 101200 - 60 - 2000);
  assert.equal(cs.find((c) => c.id === caisse.id).solde, 2000);
  // rapprochement : le virement client rapproché ne peut plus être supprimé
  const opV = (await g.get(`/api/banque/operations?compte=${bq.id}`)).body.operations.find((o) => o.reglement_id === v.body.id);
  assert.equal((await g.post('/api/banque/rapprocher', { ids: [opV.id], releve: 'Relevé 11' })).status, 200);
  assert.equal((await g.del('/api/reglements/' + v.body.id)).status, 400);
  assert.equal((await g.get('/api/banque/comptes')).body.find((c) => c.id === bq.id).solde_rapproche, 101200);
});

test('tout-venant : matériaux, camions, chauffeurs, tarif client, voyages, facture mensuelle FV, gasoil, marges', async () => {
  const g = await login('gerant@exemple.ma'), com = await login('commercial@exemple.ma');
  const client = (await g.get('/api/clients')).body.find((c) => c.type !== 'comptoir');
  const carriere = (await g.get('/api/fournisseurs')).body[0];
  assert.equal((await com.post('/api/materiaux', { code: 'X', libelle: 'X' })).status, 403);
  const tv = (await g.post('/api/materiaux', { code: 'TV-0315', libelle: 'Tout-venant 0/31,5', unite: 'm3', prix_vente_m3: 60, prix_achat_m3: 25, carriere_id: carriere.id })).body;
  const ch = (await g.post('/api/chauffeurs', { nom: 'Driss', prime_voyage: 50 })).body;
  const cam = (await g.post('/api/camions', { code: 'CAM-01', immatriculation: '12345-A-1', capacite_m3: 20, chauffeur_id: ch.id })).body;
  const st = (await g.post('/api/camions', { code: 'ST-01', immatriculation: '999-B-2', capacite_m3: 16, sous_traitant: 'Transport Atlas', cout_voyage_st: 300 })).body;

  // au m³ : prix du matériau, volume = capacité du camion, chauffeur du camion, coût carrière calculé
  const v1 = await g.post('/api/voyages', { client_id: client.id, materiau_id: tv.id, camion_id: cam.id, chantier: 'Lotissement Al Fath', date: '2026-11-05' });
  assert.equal(v1.status, 201); assert.match(v1.body.numero, /^BV-2026-\d{5}$/);
  assert.equal(v1.body.mode, 'm3'); assert.equal(v1.body.quantite, 20); assert.equal(v1.body.montant_ht, 1200);
  assert.equal(v1.body.chauffeur_nom, 'Driss'); assert.equal(v1.body.cout_materiau, 500); assert.equal(v1.body.prime_chauffeur, 50); assert.equal(v1.body.marge_ht, 650);
  // tarif négocié au voyage pour ce client et ce chantier
  assert.equal((await g.post('/api/tarifs-voyage', { client_id: client.id, materiau_id: tv.id, chantier: 'Lotissement Al Fath', mode: 'voyage', prix: 1100 })).status, 201);
  const pr = (await g.get(`/api/voyages/prix?client=${client.id}&materiau=${tv.id}&chantier=lotissement al fath`)).body;
  assert.equal(pr.prix, 1100); assert.equal(pr.mode, 'voyage');
  // série de 3 voyages avec le camion sous-traité : coût du sous-traitant, pas de prime
  const s = await g.post('/api/voyages/serie', { nombre: 3, client_id: client.id, materiau_id: tv.id, camion_id: st.id, chantier: 'Lotissement Al Fath', date: '2026-11-06' });
  assert.equal(s.status, 201); assert.equal(s.body.ids.length, 3);
  const v2 = (await g.get('/api/voyages/' + s.body.ids[0])).body;
  assert.equal(v2.mode, 'voyage'); assert.equal(v2.montant_ht, 1100); assert.equal(v2.cout_transport_st, 300); assert.equal(v2.prime_chauffeur, 0); assert.equal(v2.cout_materiau, 400);
  // à la tonne sans poids : refusé
  assert.equal((await g.post('/api/voyages', { client_id: client.id, materiau_id: tv.id, camion_id: cam.id, mode: 'tonne', prix_unitaire: 40 })).status, 400);
  // le commercial ne voit pas les coûts
  const vc = (await com.get('/api/voyages/' + v1.body.id)).body;
  assert.equal(vc.marge_ht, undefined); assert.equal(vc.cout_materiau, undefined);
  // un voyage annulé n'est pas facturé
  const v3 = await g.post('/api/voyages', { client_id: client.id, materiau_id: tv.id, camion_id: cam.id, date: '2026-11-07' });
  await g.post(`/api/voyages/${v3.body.id}/annuler`, { motif: 'Erreur de saisie' });

  // facture mensuelle : 2 lignes (1 au m³, 1 groupée au voyage)
  const f = await g.post('/api/voyages/facturer', { client_id: client.id, du: '2026-11-01', au: '2026-11-30' });
  assert.equal(f.status, 201);
  const d = (await g.get('/api/ventes/' + f.body.document_id)).body;
  assert.equal(d.activite, 'voyage'); assert.equal(d.lignes.length, 2); assert.equal(d.total_ht, 1200 + 3 * 1100); assert.equal(d.voyages.nb, 4);
  assert.equal((await g.post('/api/voyages/facturer', { client_id: client.id, du: '2026-11-01', au: '2026-11-30' })).status, 400);   // déjà sur une facture
  assert.equal((await g.put('/api/voyages/' + v1.body.id, { client_id: client.id, materiau_id: tv.id })).status, 400);              // figé
  // brouillon supprimé : les voyages se libèrent ; refacturer puis valider : série FV, voyages « facturés »
  await g.del('/api/ventes/' + d.id);
  const f2 = await g.post('/api/voyages/facturer', { client_id: client.id, du: '2026-11-01', au: '2026-11-30' });
  const val = await g.post(`/api/ventes/${f2.body.document_id}/valider`, {});
  assert.equal(val.status, 200); assert.match(val.body.numero, /^FV-2026-\d{5}$/);
  assert.equal((await g.get('/api/voyages/' + v1.body.id)).body.statut, 'facture');
  // relevé PDF et bon de livraison PDF
  for (const u of [`/api/voyages-recap/pdf?document=${val.body.id}`, `/api/voyages/${v1.body.id}/pdf`]) {
    const r = await fetch(base + u, { headers: { cookie: g.cookie, 'X-Requested-With': 'fetch' } });
    assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'application/pdf');
  }
  // carrière : montant dû ; gasoil par camion
  const rel = (await g.get('/api/carrieres/releve?du=2026-11-01&au=2026-11-30')).body;
  assert.equal(rel.lignes.reduce((t, l) => t + Number(l.montant), 0), 500 + 3 * 400);
  await g.post('/api/gasoil', { camion_id: cam.id, date: '2026-11-05', litres: 100, montant: 1150 });
  const gz = (await g.get('/api/gasoil?du=2026-11-01&au=2026-11-30')).body;
  const pc = gz.par_camion.find((x) => x.id === cam.id);
  assert.equal(pc.montant, 1150); assert.equal(pc.voyages, 1); assert.equal(pc.par_voyage, 1150);
  assert.ok(!gz.par_camion.some((x) => x.id === st.id));                                                                   // camion sous-traité : pas de gasoil
});

test('photos des engins et logos des marques', async () => {
  const g = await login('gerant@exemple.ma'), com = await login('commercial@exemple.ma');
  const e = (await g.post('/api/engins', { code: 'PH-01', designation: 'Engin photo', marque: 'MarqueTest', categorie: 'Pelle' })).body;
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  assert.equal((await com.put(`/api/engins/${e.id}/photo`, { image: png })).status, 403);
  assert.equal((await g.put(`/api/engins/${e.id}/photo`, { image: 'data:text/html;base64,PGI+' })).status, 400);
  assert.equal((await g.put(`/api/engins/${e.id}/photo`, { image: png })).status, 200);
  assert.equal((await g.put('/api/marques-engin/logo', { nom: 'MarqueTest', image: png })).status, 200);
  const x = (await g.get('/api/engins/' + e.id)).body;
  assert.ok(x.photo_maj); assert.ok(x.logo_maj);
  const r = await fetch(base + `/api/engins/${e.id}/photo`, { headers: { cookie: g.cookie, 'X-Requested-With': 'fetch' } });
  assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/png');
  const l = await fetch(base + '/api/marques-engin/marquetest/logo', { headers: { cookie: g.cookie, 'X-Requested-With': 'fetch' } });
  assert.equal(l.status, 200);
});

test("portail groupe : synthèse en lecture seule protégée par jeton", async () => {
  const url = base + "/api/groupe/synthese";
  delete process.env.GROUPE_TOKEN;
  assert.equal((await fetch(url)).status, 404);
  process.env.GROUPE_TOKEN = "jeton_de_test_0123456789abcdef0123456789";
  assert.equal((await fetch(url, { headers: { Authorization: "Bearer mauvais" } })).status, 401);
  const r = await fetch(url, { headers: { Authorization: "Bearer " + process.env.GROUPE_TOKEN } });
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.equal(typeof d.tresorerie.total, "number");
  assert.equal(d.mensuel.length, 12);
  assert.ok(Array.isArray(d.alertes) && Array.isArray(d.indicateurs));
  assert.equal(typeof d.encours_clients.total, "number");
  delete process.env.GROUPE_TOKEN;
});

test("connexion directe depuis JIM Cockpit : laissez-passer signé, lié au domaine, à usage unique", async () => {
  const { createHmac, randomBytes } = await import("node:crypto");
  const SECRET = "jeton_de_test_0123456789abcdef0123456789";
  process.env.GROUPE_TOKEN = SECRET;
  const host = new URL(base).host;
  const jeton = (email, h = host, exp = Date.now() + 60000) => {
    const charge = Buffer.from(JSON.stringify({ email, exp, n: randomBytes(8).toString("hex") })).toString("base64url");
    const cle = createHmac("sha256", SECRET).update("sso|" + h).digest();
    return charge + "." + createHmac("sha256", cle).update(charge).digest("base64url");
  };
  const url = (j, suite = "/banque") => base + "/api/auth/sso?jeton=" + j + "&suite=" + encodeURIComponent(suite);
  const j = jeton("gerant@exemple.ma");
  const r = await fetch(url(j), { redirect: "manual" });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("location"), "/banque");
  const cookie = r.headers.get("set-cookie").split(";")[0];
  assert.equal((await fetch(base + "/api/auth/me", { headers: { cookie } })).status, 200);
  assert.equal((await fetch(url(j), { redirect: "manual" })).status, 400, "usage unique");
  assert.equal((await fetch(url(jeton("gerant@exemple.ma", "autre.domaine.ma")), { redirect: "manual" })).status, 400, "lié au domaine");
  assert.equal((await fetch(url(jeton("gerant@exemple.ma", host, Date.now() - 1000)), { redirect: "manual" })).status, 400, "expiré");
  assert.equal((await fetch(url(jeton("inconnu@exemple.ma")), { redirect: "manual" })).status, 400);
  const ext = await fetch(url(jeton("gerant@exemple.ma"), "//evil.com"), { redirect: "manual" });
  assert.equal(ext.headers.get("location"), "/");
  delete process.env.GROUPE_TOKEN;
  assert.equal((await fetch(url(jeton("gerant@exemple.ma")), { redirect: "manual" })).status, 400, "désactivé sans GROUPE_TOKEN");
});

test("import des camions depuis Allo GPS : simulation, création, complément, rapprochement par immatriculation", async () => {
  const g = await login("gerant@exemple.ma");
  const lignes = [{ immatriculation: "35223-D-40", marque: "VOLVO 400", gps_id: "354002395701335" }, { immatriculation: "970601 WW", marque: "SITRAK C7 H440", compteur_km: 4141.6 }];
  const sim = await g.post("/api/camions/import-gps", { lignes, simulation: true });
  assert.equal(sim.status, 200, JSON.stringify(sim.body));
  assert.deepEqual(sim.body.plan.map((l) => l.action), ["creer", "creer"]);
  const r = await g.post("/api/camions/import-gps", { lignes });
  assert.equal(r.body.crees, 2);
  // même immatriculation écrite autrement : reconnue, complétée (kilométrage), pas de doublon
  const r2 = await g.post("/api/camions/import-gps", { lignes: [{ immatriculation: "35223 D 40", compteur_km: 352345.92 }], simulation: true });
  assert.equal(r2.body.plan[0].action, "completer");
  assert.equal((await g.post("/api/camions/import-gps", { lignes: [{ immatriculation: "35223 D 40", compteur_km: 352345.92 }] })).body.completes, 1);
  assert.equal((await g.post("/api/camions/import-gps", { lignes: [{ immatriculation: "35223-D-40", gps_dernier_signal: "2026-12-15 18:26:56", gps_installe_le: "2026-10-01", gps_expire_le: "2027-10-01" }] })).body.completes, 1);
  const cams = (await g.get("/api/camions?tous=1")).body;
  const c = cams.find((x) => x.immatriculation === "35223-D-40");
  assert.equal(c.gps_id, "354002395701335"); assert.equal(Number(c.compteur_km), 352345.92);
  assert.equal(c.gps_signal_txt, "15/12/2026 18:26"); assert.ok(c.gps_expire_jours > 0); assert.match(c.code, /^CAM-\d+$/);
  assert.equal((await g.post("/api/camions/import-gps", { lignes: [lignes[0], { ...lignes[0] }] })).status, 400, "doublon refusé");
});

test('registre de caisse : recettes et dépenses, solde courant, catégories, visa, droits', async () => {
  const g = await login('gerant@exemple.ma'), c = await login('commercial@exemple.ma');
  const auj = new Date().toISOString().slice(0, 10);
  const debut = auj.slice(0, 8) + '01';
  assert.equal((await g.put('/api/caisse/ouverture', { solde: 1000, date: debut })).status, 200);
  const cats = (await g.get('/api/caisse/categories')).body;
  const carburant = cats.find((x) => x.libelle === 'Carburant'), encaissement = cats.find((x) => x.libelle === 'Encaissement client');
  const r1 = await g.post('/api/caisse', { date_ecriture: debut, sens: 'recette', montant: 500, libelle: 'Règlement Ste X', categorie_id: encaissement.id, tiers: 'Ste X' });
  assert.equal(r1.status, 201, JSON.stringify(r1.body));
  const r2 = await g.post('/api/caisse', { date_ecriture: auj, sens: 'depense', montant: 300, libelle: 'Gasoil camion', categorie_id: carburant.id, mode: 'especes' });
  assert.equal(r2.status, 201);
  assert.equal((await g.post('/api/caisse', { date_ecriture: auj, sens: 'recette', montant: 10, libelle: 'X', categorie_id: carburant.id })).status, 400, 'catégorie de l\'autre sens');
  assert.equal((await g.post('/api/caisse', { date_ecriture: '2000-01-01', sens: 'recette', montant: 10, libelle: 'X' })).status, 400, 'avant l\'ouverture');
  let reg = (await g.get(`/api/caisse?du=${debut}&au=${auj}`)).body;
  assert.equal(reg.solde_actuel, 1200); assert.equal(reg.recettes, 500); assert.equal(reg.depenses, 300);
  assert.equal(reg.ecritures.at(-1).solde, 1200); assert.equal(reg.a_valider, 2);
  // droits : le commercial n'a pas accès au registre
  assert.equal((await c.get('/api/caisse')).status, 403);
  // visa : une opération validée n'est plus modifiable
  assert.equal((await g.post('/api/caisse/valider', { ids: [r2.body.id] })).status, 200);
  assert.equal((await g.put('/api/caisse/' + r2.body.id, { date_ecriture: auj, sens: 'depense', montant: 350, libelle: 'Gasoil' })).status, 400);
  assert.equal((await g.del('/api/caisse/' + r2.body.id)).status, 400);
  assert.equal((await g.post(`/api/caisse/${r2.body.id}/devalider`)).status, 200);
  assert.equal((await g.put('/api/caisse/' + r2.body.id, { date_ecriture: auj, sens: 'depense', montant: 350, libelle: 'Gasoil camion' })).status, 200);
  reg = (await g.get('/api/caisse')).body;
  assert.equal(reg.solde_actuel, 1150);
  assert.equal((await g.del('/api/caisse/' + r1.body.id)).status, 200);
  // catégorie ajoutée
  assert.equal((await g.post('/api/caisse/categories', { sens: 'depense', libelle: 'Pourboires' })).status, 201);
  assert.equal((await g.post('/api/caisse/categories', { sens: 'depense', libelle: 'pourboires' })).status, 400);
});

test('registre de caisse : recettes et charges associées à un engin ou un camion, bilan par engin', async () => {
  const g = await login('gerant@exemple.ma');
  const auj = new Date().toISOString().slice(0, 10);
  const v = (await g.get('/api/caisse/vehicules')).body;
  const engin = v.find((x) => x.type === 'engin');
  assert.ok(engin, 'au moins un engin');
  const eid = engin.id.slice(2);
  const r1 = await g.post('/api/caisse', { date_ecriture: auj, sens: 'depense', montant: 450, libelle: 'Gasoil ' + engin.code, engin_id: eid });
  assert.equal(r1.status, 201, JSON.stringify(r1.body));
  assert.equal((await g.post('/api/caisse', { date_ecriture: auj, sens: 'recette', montant: 1200, libelle: 'Location au comptant', engin_id: eid })).status, 201);
  assert.equal((await g.post('/api/caisse', { date_ecriture: auj, sens: 'depense', montant: 10, libelle: 'X', engin_id: '00000000-0000-0000-0000-000000000000' })).status, 400);
  const lignes = (await g.get('/api/caisse?vehicule=' + engin.id)).body.ecritures;
  assert.equal(lignes.length, 2); assert.ok(lignes[0].vehicule.startsWith(engin.code));
  const bilan = (await g.get(`/api/caisse/par-vehicule?du=${auj}&au=${auj}`)).body.find((x) => x.id === engin.id);
  assert.equal(bilan.recettes, 1200); assert.equal(bilan.depenses, 450);
  const sans = (await g.get('/api/caisse?vehicule=aucun')).body.ecritures;
  assert.ok(sans.every((x) => !x.engin_id && !x.camion_id));
  // Retirer l'engin d'une opération
  assert.equal((await g.put('/api/caisse/' + r1.body.id, { date_ecriture: auj, sens: 'depense', montant: 450, libelle: 'Gasoil' })).status, 200);
  assert.equal((await g.get('/api/caisse?vehicule=' + engin.id)).body.ecritures.length, 1);
});

test('chauffeurs : salaire fixe, prime par voyage, téléphone, total du mois ; salaire caché sans droit aux coûts', async () => {
  const g = await login('gerant@exemple.ma');
  const r = await g.post('/api/chauffeurs', { nom: 'Chauffeur Test', telephone: '06 12 34 56 78', salaire_fixe: 3500, prime_voyage: 80 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.salaire_fixe, 3500); assert.equal(r.body.telephone, '06 12 34 56 78'); assert.equal(r.body.total_mois, 3500);
  assert.equal((await g.post('/api/chauffeurs', { nom: 'X', telephone: 'abc' })).status, 400);
  // Photo de la pièce d'identité (recto)
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  assert.equal((await g.put(`/api/chauffeurs/${r.body.id}/piece/recto`, { image: png })).status, 200);
  assert.equal((await g.put(`/api/chauffeurs/${r.body.id}/piece/recto`, { image: 'data:text/plain;base64,QQ==' })).status, 400);
  assert.equal((await g.get(`/api/chauffeurs/${r.body.id}/piece/recto`)).status, 200);
  assert.ok((await g.get('/api/chauffeurs?tous=1')).body.find((x) => x.id === r.body.id).piece_recto);
  const c = await login('commercial@exemple.ma');
  const liste = await c.get('/api/chauffeurs');
  if (liste.status === 200) { const x = liste.body.find((y) => y.id === r.body.id); if (x) assert.equal(x.salaire_fixe, undefined); }
  assert.equal((await c.get(`/api/chauffeurs/${r.body.id}/piece/recto`)).status, 403, 'pièce d\'identité réservée à la gestion de la flotte');
});

test('chauffeurs et camions : un chauffeur = un camion, téléphone pro au camion, paie du mois suivie par les versements de caisse', async () => {
  const g = await login('gerant@exemple.ma');
  const auj = new Date().toISOString().slice(0, 10), mois = auj.slice(0, 7);
  const a = (await g.post('/api/chauffeurs', { nom: 'Driss', salaire_fixe: 3000, prime_voyage: 50 })).body;
  const k1 = (await g.post('/api/camions', { code: 'CAM-T1', immatriculation: '11111-A-1', telephone: '0661000001', chauffeur_id: a.id })).body;
  assert.equal(k1.telephone, '0661000001');
  // Le même chauffeur mis sur un 2e camion : retiré du premier
  const k2 = (await g.post('/api/camions', { code: 'CAM-T2', immatriculation: '22222-A-1', chauffeur_id: a.id })).body;
  let cams = (await g.get('/api/camions?tous=1')).body;
  assert.equal(cams.find((x) => x.id === k1.id).chauffeur_id, null); assert.equal(cams.find((x) => x.id === k2.id).chauffeur_id, a.id);
  // Depuis la fiche chauffeur : attribution du camion 1
  assert.equal((await g.put('/api/chauffeurs/' + a.id, { ...a, camion_id: k1.id })).status, 200);
  let ch = (await g.get('/api/chauffeurs?tous=1')).body.find((x) => x.id === a.id);
  assert.equal(ch.camion_id, k1.id); assert.equal(ch.camion_tel, '0661000001');
  // Le chauffeur part : le camion est libéré, le numéro reste au camion
  assert.equal((await g.put('/api/chauffeurs/' + a.id, { ...a, actif: false })).status, 200);
  cams = (await g.get('/api/camions?tous=1')).body;
  assert.equal(cams.find((x) => x.id === k1.id).chauffeur_id, null); assert.equal(cams.find((x) => x.id === k1.id).telephone, '0661000001');
  assert.equal((await g.post('/api/camions', { code: 'CAM-T3', immatriculation: '33333-A-1', chauffeur_id: a.id })).status, 400, 'chauffeur inactif');
  await g.put('/api/chauffeurs/' + a.id, { ...a, actif: true, camion_id: k1.id });

  // Paie : 3 000 fixe, puis une avance de 1 000 au registre
  let p = (await g.get('/api/chauffeurs/paie?mois=' + mois)).body.chauffeurs.find((x) => x.id === a.id);
  assert.equal(p.du, 3000); assert.equal(p.reste, 3000);
  const av = await g.post('/api/caisse', { date_ecriture: auj, sens: 'depense', montant: 1000, libelle: 'Avance Driss', chauffeur_id: a.id, paie_mois: mois });
  assert.equal(av.status, 201, JSON.stringify(av.body));
  assert.equal((await g.post('/api/caisse', { date_ecriture: auj, sens: 'recette', montant: 10, libelle: 'X', chauffeur_id: a.id, paie_mois: mois })).status, 400);
  p = (await g.get('/api/chauffeurs/paie?mois=' + mois)).body;
  const pa = p.chauffeurs.find((x) => x.id === a.id);
  assert.equal(pa.verse, 1000); assert.equal(pa.reste, 2000); assert.equal(p.versements.filter((v) => v.chauffeur_id === a.id).length, 1);
  const reg = (await g.get('/api/caisse')).body.ecritures.find((e) => e.id === av.body.id);
  assert.equal(reg.categorie, 'Salaires et avances chauffeurs'); assert.equal(reg.chauffeur_nom, 'Driss');
});

test('caisse : fournisseur et matériau sur une dépense ; fonds de route d\'un chauffeur (remise, dépenses justifiées, reliquat)', async () => {
  const g = await login('gerant@exemple.ma');
  const auj = new Date().toISOString().slice(0, 10);
  const L = (await g.get('/api/caisse/listes')).body;
  let f = L.fournisseurs[0];
  if (!f) f = (await g.post('/api/fournisseurs', { nom: 'Carrière Test' })).body;
  let m = L.materiaux[0];
  if (!m) m = (await g.post('/api/materiaux', { code: 'TV-T', libelle: 'Tout-venant test', unite: 'm3', prix_achat_m3: 40 })).body;
  // Dépense de caisse : fournisseur choisi dans la liste, matériau et quantité
  const d = await g.post('/api/caisse', { date_ecriture: auj, sens: 'depense', montant: 800, libelle: 'Achat carrière', fournisseur_id: f.id, materiau_id: m.id, quantite: 20 });
  assert.equal(d.status, 201, JSON.stringify(d.body));
  const ligne = (await g.get('/api/caisse?fournisseur=' + f.id)).body.ecritures.find((e) => e.id === d.body.id);
  assert.equal(ligne.fournisseur_nom, f.nom); assert.equal(ligne.tiers, f.nom); assert.equal(Number(ligne.quantite), 20); assert.ok(ligne.materiau_libelle);

  // Fonds de route : 2 000 remis au chauffeur
  const ch = (await g.post('/api/chauffeurs', { nom: 'Hamid Route', salaire_fixe: 3000 })).body;
  const k = (await g.post('/api/camions', { code: 'CAM-R1', immatriculation: '44444-A-1', chauffeur_id: ch.id })).body;
  const avant = (await g.get('/api/caisse')).body.solde_actuel;
  const rem = await g.post('/api/caisse', { date_ecriture: auj, sens: 'depense', montant: 2000, libelle: 'Fonds de route Hamid', fonds_chauffeur_id: ch.id });
  assert.equal(rem.status, 201, JSON.stringify(rem.body));
  assert.equal((await g.get('/api/caisse')).body.solde_actuel, avant - 2000, 'l\'argent sort de la caisse');
  // Il paie la carrière (1 200) et le gasoil (500) : saisi à son retour, sur son camion par défaut
  const d1 = await g.post(`/api/caisse/fonds-chauffeurs/${ch.id}/depenses`, { date_depense: auj, montant: 1200, fournisseur_id: f.id, materiau_id: m.id, quantite: 30, reference: 'BC-778' });
  assert.equal(d1.status, 201, JSON.stringify(d1.body)); assert.equal(d1.body.depasse, 0);
  const cat = (await g.get('/api/caisse/categories')).body.find((c) => c.libelle === 'Carburant');
  assert.equal((await g.post(`/api/caisse/fonds-chauffeurs/${ch.id}/depenses`, { date_depense: auj, montant: 500, libelle: 'Gasoil', categorie_id: cat.id })).status, 201);
  let fc = (await g.get('/api/caisse/fonds-chauffeurs/' + ch.id)).body;
  assert.equal(fc.remis, 2000); assert.equal(fc.depense, 1700); assert.equal(fc.en_main, 300);
  assert.equal(fc.mouvements.length, 3); assert.equal(fc.mouvements.at(-1).en_main, 300);
  assert.ok(fc.mouvements.find((x) => x.reference === 'BC-778').libelle.includes(m.libelle));
  assert.equal((await g.get('/api/caisse')).body.solde_actuel, avant - 2000, 'ses dépenses ne sortent pas une 2e fois de la caisse');
  // Les dépenses comptent dans le bilan du camion
  const bil = (await g.get(`/api/caisse/par-vehicule?du=${auj}&au=${auj}`)).body.find((x) => x.id === 'c:' + k.id);
  assert.equal(bil.depenses, 1700);
  // Reliquat : il ne peut pas rendre plus que ce qu'il a ; il rend 300
  assert.equal((await g.post('/api/caisse', { date_ecriture: auj, sens: 'recette', montant: 301, libelle: 'Reliquat', fonds_chauffeur_id: ch.id })).status, 400);
  const ret = await g.post('/api/caisse', { date_ecriture: auj, sens: 'recette', montant: 300, libelle: 'Reliquat Hamid', fonds_chauffeur_id: ch.id });
  assert.equal(ret.status, 201);
  fc = (await g.get('/api/caisse/fonds-chauffeurs')).body.find((x) => x.id === ch.id);
  assert.equal(fc.en_main, 0); assert.equal(fc.rendu, 300);
  assert.equal((await g.get('/api/caisse')).body.ecritures.find((e) => e.id === ret.body.id).categorie, 'Reliquat rendu par un chauffeur');
  // La remise ne se supprime plus : ses fonds ont été dépensés
  assert.equal((await g.del('/api/caisse/' + rem.body.id)).status, 400);
  // Paie et fonds de route en même temps : refusé
  assert.equal((await g.post('/api/caisse', { date_ecriture: auj, sens: 'depense', montant: 10, libelle: 'X', chauffeur_id: ch.id, paie_mois: auj.slice(0, 7), fonds_chauffeur_id: ch.id })).status, 400);
});

test('paie des chauffeurs : reliquat des fonds de route retenu sur la paie, puis solde', async () => {
  const g = await login('gerant@exemple.ma');
  const auj = new Date().toISOString().slice(0, 10), mois = auj.slice(0, 7);
  const ch = (await g.post('/api/chauffeurs', { nom: 'Saïd Paie', salaire_fixe: 3000 })).body;
  await g.post('/api/caisse', { date_ecriture: auj, sens: 'depense', montant: 1000, libelle: 'Fonds Saïd', fonds_chauffeur_id: ch.id });
  await g.post(`/api/caisse/fonds-chauffeurs/${ch.id}/depenses`, { date_depense: auj, montant: 600, libelle: 'Carrière' });
  let p = (await g.get('/api/chauffeurs/paie?mois=' + mois)).body.chauffeurs.find((x) => x.id === ch.id);
  assert.equal(p.fonds_en_main, 400); assert.equal(p.reste, 3000);
  const r = await g.post('/api/chauffeurs/paie/retenue', { chauffeur_id: ch.id, mois, date: auj });
  assert.equal(r.status, 201, JSON.stringify(r.body)); assert.equal(r.body.montant, 400);
  p = (await g.get('/api/chauffeurs/paie?mois=' + mois)).body;
  const pc = p.chauffeurs.find((x) => x.id === ch.id);
  assert.equal(Number(pc.verse), 400); assert.equal(pc.reste, 2600); assert.equal(pc.fonds_en_main, 0);
  assert.ok(p.versements.some((v) => v.chauffeur_id === ch.id && v.type === 'retenue'));
  assert.equal((await g.get('/api/caisse/fonds-chauffeurs/' + ch.id)).body.en_main, 0);
  assert.equal((await g.post('/api/chauffeurs/paie/retenue', { chauffeur_id: ch.id, mois })).status, 400, 'plus rien en main');
  // Solde du mois au registre de caisse
  assert.equal((await g.post('/api/caisse', { date_ecriture: auj, sens: 'depense', montant: 2600, libelle: 'Salaire Saïd', chauffeur_id: ch.id, paie_mois: mois })).status, 201);
  assert.equal((await g.get('/api/chauffeurs/paie?mois=' + mois)).body.chauffeurs.find((x) => x.id === ch.id).reste, 0);
});

test('matériaux à d\'autres unités (sac) et situation d\'un camion (voyages, charges, résultat)', async () => {
  const g = await login('gerant@exemple.ma');
  const auj = new Date().toISOString().slice(0, 10);
  const m = await g.post('/api/materiaux', { code: 'CIM-35', libelle: 'Ciment CPJ 35', unite: 'sac', prix_vente_m3: 80, prix_achat_m3: 65 });
  assert.equal(m.status, 201, JSON.stringify(m.body));
  assert.equal((await g.post('/api/materiaux', { code: 'X-1', libelle: 'X', unite: 'brouette' })).body.unite ?? 'm3', 'm3', 'unité inconnue : m³');
  const cl = (await g.get('/api/clients')).body.find((c) => c.type !== 'comptoir');
  const ch = (await g.post('/api/chauffeurs', { nom: 'Driss Situation', prime_voyage: 50 })).body;
  const k = (await g.post('/api/camions', { code: 'CAM-S1', immatriculation: '55555-A-1', chauffeur_id: ch.id, capacite_m3: 20 })).body;
  // Prix proposé à l'unité du matériau ; quantité obligatoire
  const pr = (await g.get(`/api/voyages/prix?client=${cl.id}&materiau=${m.body.id}`)).body;
  assert.equal(pr.mode, 'unite'); assert.equal(pr.prix, 80);
  assert.equal((await g.post('/api/voyages', { client_id: cl.id, materiau_id: m.body.id, camion_id: k.id, date: auj })).status, 400);
  const v = await g.post('/api/voyages', { client_id: cl.id, materiau_id: m.body.id, camion_id: k.id, date: auj, quantite: 100 });
  assert.equal(v.status, 201, JSON.stringify(v.body));
  const vv = (await g.get('/api/voyages?camion=' + k.id)).body.voyages[0];
  assert.equal(vv.mode, 'unite'); assert.equal(Number(vv.montant_ht), 8000); assert.equal(Number(vv.cout_materiau), 6500); assert.equal(vv.materiau_unite, 'sac');
  assert.equal((await g.get(`/api/voyages/${v.body.id}/pdf`)).status, 200);
  // Charges : gasoil et caisse sur le camion
  await g.post('/api/gasoil', { camion_id: k.id, date: auj, litres: 100, montant: 1200 });
  await g.post('/api/caisse', { date_ecriture: auj, sens: 'depense', montant: 300, libelle: 'Pneu', camion_id: k.id });
  const s = (await g.get(`/api/camions/${k.id}/situation?du=${auj}&au=${auj}`)).body;
  assert.equal(s.resume.voyages, 1); assert.equal(s.resume.ca_voyages, 8000);
  assert.equal(s.resume.charges, 6500 + 50 + 1200 + 300);
  assert.equal(s.resume.resultat, 8000 - 8050);
  assert.equal(s.voyages.length, 1); assert.equal(s.par_client[0].nb, 1);
  // Camion aussi au parc de location (engin relié) : locations et atelier comptés, sur toute la période comme sur un mois
  const en = await g.post('/api/engins', { code: 'CAM-S1-P', designation: 'Camion benne', categorie: 'Camion benne', tarif_jour: 1500 });
  assert.equal(en.status, 201, JSON.stringify(en.body));
  await pool.query('UPDATE engins SET camion_id = $1 WHERE id = $2', [k.id, en.body.id]);
  for (const qs of ['', `?du=${auj}&au=${auj}`]) {
    const s2 = await g.get(`/api/camions/${k.id}/situation${qs}`);
    assert.equal(s2.status, 200, JSON.stringify(s2.body));
    assert.equal(s2.body.camion.engin_id, en.body.id); assert.ok(Array.isArray(s2.body.locations));
  }
});

test('fiche fournisseur : chargements à la carrière, dépenses en caisse et par un chauffeur', async () => {
  const g = await login('gerant@exemple.ma');
  const auj = new Date().toISOString().slice(0, 10);
  const f = (await g.post('/api/fournisseurs', { nom: 'Carrière Fiche' })).body;
  const m = (await g.post('/api/materiaux', { code: 'GR-F', libelle: 'Gravette fiche', unite: 'm3', prix_vente_m3: 90, prix_achat_m3: 40, carriere_id: f.id })).body;
  const cl = (await g.get('/api/clients')).body.find((c) => c.type !== 'comptoir');
  const k = (await g.post('/api/camions', { code: 'CAM-F1', immatriculation: '66666-A-1', capacite_m3: 20 })).body;
  assert.equal((await g.post('/api/voyages', { client_id: cl.id, materiau_id: m.id, camion_id: k.id, date: auj, carriere_id: f.id, volume_m3: 20 })).status, 201);
  await g.post('/api/caisse', { date_ecriture: auj, sens: 'depense', montant: 500, libelle: 'Achat comptant', fournisseur_id: f.id, materiau_id: m.id, quantite: 10 });
  const r = await g.get(`/api/fournisseurs/${f.id}/fiche?du=${auj}&au=${auj}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.resume.voyages, 1); assert.equal(r.body.resume.m3, 20); assert.equal(r.body.resume.cout_voyages, 800);
  assert.equal(r.body.resume.paye_comptant, 500); assert.equal(r.body.materiaux[0].libelle, 'Gravette fiche');
  assert.equal((await g.get(`/api/fournisseurs/${f.id}/fiche`)).status, 200, 'sans période');
});

test('voyage modifié : quantité, montant et coût carrière recalculés (pas ceux de l\'ancienne version)', async () => {
  const g = await login('gerant@exemple.ma');
  const auj = new Date().toISOString().slice(0, 10);
  const m = (await g.post('/api/materiaux', { code: 'SB-M', libelle: 'Sable marge', unite: 'm3', prix_vente_m3: 100, prix_achat_m3: 40 })).body;
  const cl = (await g.get('/api/clients')).body.find((c) => c.type !== 'comptoir');
  const k = (await g.post('/api/camions', { code: 'CAM-M1', immatriculation: '77777-A-1', capacite_m3: 20 })).body;
  const v = (await g.post('/api/voyages', { client_id: cl.id, materiau_id: m.id, camion_id: k.id, date: auj, mode: 'm3', volume_m3: 20 })).body;
  let x = (await g.get('/api/voyages?camion=' + k.id)).body.voyages[0];
  assert.equal(Number(x.montant_ht), 2000); assert.equal(Number(x.cout_materiau), 800); assert.equal(Number(x.marge_ht), 1200);
  // Le formulaire renvoie tout le voyage (ancienne quantité, ancien coût) avec un volume corrigé à 15 m³
  assert.equal((await g.put('/api/voyages/' + v.id, { ...x, volume_m3: 15 })).status, 200);
  x = (await g.get('/api/voyages?camion=' + k.id)).body.voyages[0];
  assert.equal(Number(x.quantite), 15); assert.equal(Number(x.montant_ht), 1500); assert.equal(Number(x.cout_materiau), 600); assert.equal(Number(x.marge_ht), 900);
  // Changement de matériau : le coût suit le nouveau prix d'achat
  const m2 = (await g.post('/api/materiaux', { code: 'GR-M', libelle: 'Gravier marge', unite: 'm3', prix_vente_m3: 120, prix_achat_m3: 70 })).body;
  await g.put('/api/voyages/' + v.id, { ...x, materiau_id: m2.id, prix_unitaire: 120 });
  x = (await g.get('/api/voyages?camion=' + k.id)).body.voyages[0];
  assert.equal(Number(x.cout_materiau), 1050); assert.equal(Number(x.marge_ht), 15 * 120 - 1050);
});

test('voyage : achat à la carrière payé par le chauffeur (fonds de route) ou par la caisse, puis livraison', async () => {
  const g = await login('gerant@exemple.ma');
  const auj = new Date().toISOString().slice(0, 10);
  const f = (await g.post('/api/fournisseurs', { nom: 'Carrière Achat' })).body;
  const m = (await g.post('/api/materiaux', { code: 'TR-M', libelle: 'Transport mètres', unite: 'm3', prix_vente_m3: 75, carriere_id: f.id })).body;   // pas de prix d'achat
  const cl = (await g.get('/api/clients')).body.find((c) => c.type !== 'comptoir');
  const ch = (await g.post('/api/chauffeurs', { nom: 'Mhamed Achat', prime_voyage: 50 })).body;
  const k = (await g.post('/api/camions', { code: 'CAM-A1', immatriculation: '88888-A-1', chauffeur_id: ch.id, capacite_m3: 25 })).body;
  await g.post('/api/caisse', { date_ecriture: auj, sens: 'depense', montant: 2000, libelle: 'Fonds Mhamed', fonds_chauffeur_id: ch.id });
  // Le chauffeur paie 900 à la carrière (bon 133657), livre 25 m³ à 75
  const v = (await g.post('/api/voyages', { client_id: cl.id, materiau_id: m.id, camion_id: k.id, date: auj, mode: 'm3', volume_m3: 25, carriere_id: f.id, bon_carriere: '133657', achat_montant: 900, achat_paye_par: 'chauffeur' })).body;
  let x = (await g.get('/api/voyages?camion=' + k.id)).body.voyages[0];
  assert.equal(Number(x.montant_ht), 1875); assert.equal(Number(x.cout_materiau), 900); assert.equal(Number(x.marge_ht), 1875 - 900 - 50);
  let fc = (await g.get('/api/caisse/fonds-chauffeurs/' + ch.id)).body;
  assert.equal(fc.depense, 900); assert.equal(fc.en_main, 1100);
  const dep = fc.mouvements.find((d) => d.voyage_id === v.id); assert.ok(dep.libelle.includes(v.numero)); assert.equal(dep.reference, '133657');
  assert.equal((await g.del('/api/caisse/fonds-chauffeurs/depenses/' + dep.id)).status, 400, 'se modifie depuis le BL');
  // Le volume change, le montant payé reste celui saisi
  await g.put('/api/voyages/' + v.id, { ...x, volume_m3: 24 });
  x = (await g.get('/api/voyages?camion=' + k.id)).body.voyages[0];
  assert.equal(Number(x.cout_materiau), 900); assert.equal(Number(x.montant_ht), 1800);
  // Finalement payé par la caisse : la dépense passe du chauffeur au registre de caisse
  const avant = (await g.get('/api/caisse')).body.solde_actuel;
  await g.put('/api/voyages/' + v.id, { ...x, achat_montant: 950, achat_paye_par: 'caisse' });
  assert.equal((await g.get('/api/caisse/fonds-chauffeurs/' + ch.id)).body.en_main, 2000);
  const caisse = (await g.get('/api/caisse')).body;
  assert.equal(caisse.solde_actuel, avant - 950);
  const ec = caisse.ecritures.find((e) => e.voyage_id === v.id);
  assert.equal(ec.categorie, 'Achat carrière (tout-venant)'); assert.equal(ec.fournisseur_nom, 'Carrière Achat'); assert.equal(ec.voyage_numero, v.numero);
  assert.equal((await g.del('/api/caisse/' + ec.id)).status, 400);
  // La situation du camion ne compte l'achat qu'une fois
  const s = (await g.get(`/api/camions/${k.id}/situation?du=${auj}&au=${auj}`)).body;
  assert.equal(s.resume.charges, 950 + 50);
  // BL annulé : l'achat payé disparaît de la caisse
  await g.post(`/api/voyages/${v.id}/annuler`, {});
  assert.equal((await g.get('/api/caisse')).body.solde_actuel, avant);
});
