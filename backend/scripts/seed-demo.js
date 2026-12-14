// Données fictives de démonstration (mot de passe commun : DEMO_PASSWORD, par défaut Demo2026!)
import { fileURLToPath } from 'node:url';
import { pool } from '../src/db.js';
import { hash } from '../src/auth.js';
import { migrate } from './migrate.js';
import { historiqueDemo } from './historique-demo.js';
import { readFileSync } from 'node:fs';

// Catalogue réel de Jaya Machine (liste du 01/12/2026), converti par data/convertir_jaya.py
export async function chargerCatalogueJaya(c, utilisateurId) {
  const { articles } = JSON.parse(readFileSync(new URL('../data/catalogue-jaya.json', import.meta.url), 'utf8'));
  const ids = { familles: new Map(), marques: new Map() };
  const idDe = async (table, libelle) => {
    if (!libelle) return null;
    if (!ids[table].has(libelle)) ids[table].set(libelle, (await c.query(`INSERT INTO ${table} (libelle) VALUES ($1) ON CONFLICT (libelle) DO UPDATE SET libelle = EXCLUDED.libelle RETURNING id`, [libelle])).rows[0].id);
    return ids[table].get(libelle);
  };
  for (const a of articles) {
    const id = (await c.query(`INSERT INTO articles (reference, designation, famille_id, marque_id, prix_achat, cmup, prix_vente_ht, taux_tva, stock_min, notes)
      VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8,$9) RETURNING id`,
      [a.reference, a.designation, await idDe('familles', a.famille), await idDe('marques', a.marque), a.prix_achat, a.prix_vente_ht, a.taux_tva,
        a.stock >= 10 ? 4 : a.stock >= 4 ? 2 : 1, a.prix_achat ? null : 'Prix d\'achat non indiqué dans la liste du 01/12/2026 : à compléter'])).rows[0].id;
    for (const o of a.oem) await c.query(`INSERT INTO article_references (article_id, type, reference, marque) VALUES ($1,'oem',$2,$3) ON CONFLICT DO NOTHING`, [id, o.reference, o.marque]);
    if (a.stock) await c.query(`INSERT INTO mouvements_stock (article_id, type, quantite, cout_unitaire, motif, utilisateur_id) VALUES ($1,'initial',$2,$3,'Stock au 01/12/2026',$4)`,
      [id, a.stock, a.prix_achat, utilisateurId]);
  }
  return articles.length;
}

// catalogue 'jaya' : vraies pièces et stock de Jaya Machine ; 'test' : dix articles fictifs (tests automatiques).
// historique : ajoute douze mois d'activité fictive.
export async function seedDemo({ historique = false, catalogue = 'test' } = {}) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    if (catalogue === 'solumed')
      await c.query(`UPDATE parametres_societe SET raison_sociale = 'Solution Med', activite = 'Location d''engins BTP et livraison de tout-venant', ville = 'Fès' WHERE id = 1`);
    else if (catalogue === 'jaya')
      await c.query(`UPDATE parametres_societe SET raison_sociale = 'JAYA Machines', activite = 'Pièces de rechange engins et poids lourds', ville = 'Fès' WHERE id = 1`);
    else
      await c.query(`UPDATE parametres_societe SET raison_sociale = 'Pièces Démo SARL', adresse = '12, zone industrielle', ville = 'Fès',
        telephone = '05 35 00 00 00', ice = '000000000000000', identifiant_fiscal = '00000000', rc = '00000', patente = '00000000' WHERE id = 1`);
    const h = await hash(process.env.DEMO_PASSWORD || 'Demo2026!');
    for (const [nom, email, role, tri] of [['Gérant Démo', 'gerant@exemple.ma', 'gerant', 'GER'], ['Commercial Démo', 'commercial@exemple.ma', 'commercial', 'COM'],
      ['Caissier Démo', 'caisse@exemple.ma', 'caissier', 'CAI'], ['Magasinier Démo', 'magasin@exemple.ma', 'magasinier', 'MAG'], ['Comptable Démo', 'compta@exemple.ma', 'comptable', 'CPT']])
      await c.query(`INSERT INTO utilisateurs (nom, email, mot_de_passe, trigramme, role_id) SELECT $1,$2,$3,$4,id FROM roles WHERE code = $5`, [nom, email, h, tri, role]);
    const gerant = (await c.query(`SELECT id FROM utilisateurs WHERE email = 'gerant@exemple.ma'`)).rows[0].id;

    if (catalogue === 'jaya') {
      await chargerCatalogueJaya(c, gerant);
      for (const [cat, marque, modele, motor] of [['engin_tp', 'Caterpillar', '320D', 'C6.4'], ['engin_tp', 'Caterpillar', '322BL', '3116'], ['engin_tp', 'Caterpillar', '950H', 'C7'],
        ['engin_tp', 'JCB', '3CX', 'Dieselmax 4.4'], ['engin_tp', 'JCB', '4CX', 'Dieselmax 4.4'], ['engin_tp', 'JCB', 'JS220', 'Isuzu 6HK1']])
        await c.query('INSERT INTO vehicules (categorie, marque, modele, motorisation) VALUES ($1,$2,$3,$4)', [cat, marque, modele, motor]);
      await c.query(`INSERT INTO article_compatibilites (article_id, vehicule_id) SELECT a.id, v.id FROM articles a, vehicules v WHERE a.reference = '7Y0606/7Y0603' AND v.modele = '322BL'`);
    } else {
      const fam = {}, mar = {}, veh = {};
      for (const f of ['Filtration', 'Freinage', 'Moteur', 'Hydraulique', 'Transmission', 'Électricité'])
        fam[f] = (await c.query('INSERT INTO familles (libelle) VALUES ($1) RETURNING id', [f])).rows[0].id;
      for (const m of ['Bosch', 'Mann-Filter', 'Fleetguard', 'Valeo', 'Origine constructeur'])
        mar[m] = (await c.query('INSERT INTO marques (libelle) VALUES ($1) RETURNING id', [m])).rows[0].id;
      for (const [k, cat, marque, modele, motor] of [['logan', 'auto', 'Dacia', 'Logan', '1.5 dCi'], ['hilux', 'utilitaire', 'Toyota', 'Hilux', '2.5 D-4D'],
        ['jcb', 'engin_tp', 'JCB', '3CX', 'Dieselmax 4.4'], ['cat', 'engin_tp', 'Caterpillar', '320D', 'C6.4'], ['mf', 'agricole', 'Massey Ferguson', '375', 'Perkins 4.236']])
        veh[k] = (await c.query('INSERT INTO vehicules (categorie, marque, modele, motorisation) VALUES ($1,$2,$3,$4) RETURNING id', [cat, marque, modele, motor])).rows[0].id;

      const articles = [
        ['FH-0001', 'Filtre à huile', 'Filtration', 'Mann-Filter', 38, 65, 40, 10, ['8200768913'], ['logan']],
        ['FH-0002', 'Filtre à huile moteur', 'Filtration', 'Fleetguard', 95, 160, 25, 6, ['320/04133', 'LF16015'], ['jcb']],
        ['FG-0001', 'Filtre à gasoil', 'Filtration', 'Fleetguard', 120, 195, 18, 5, ['32/925869'], ['jcb']],
        ['FA-0001', 'Filtre à air extérieur', 'Filtration', 'Origine constructeur', 410, 620, 6, 2, ['32/917302'], ['jcb']],
        ['PF-0001', 'Jeu de plaquettes avant', 'Freinage', 'Bosch', 160, 260, 12, 4, ['410602286R'], ['logan']],
        ['PF-0002', 'Jeu de plaquettes avant', 'Freinage', 'Valeo', 290, 450, 3, 4, ['04465-0K240'], ['hilux']],
        ['HY-0001', 'Joint de vérin hydraulique (kit)', 'Hydraulique', 'Origine constructeur', 540, 850, 4, 2, ['991/00106'], ['jcb']],
        ['HY-0002', 'Flexible hydraulique 1/2"', 'Hydraulique', 'Origine constructeur', 180, 320, 0, 3, [], ['cat']],
        ['MO-0001', 'Courroie d\'alternateur', 'Moteur', 'Bosch', 85, 150, 15, 5, ['2440830'], ['mf']],
        ['EL-0001', 'Démarreur 12V', 'Électricité', 'Valeo', 1450, 2100, 2, 1, ['2873K405'], ['mf']],
      ];
      for (const [ref, des, f, m, pa, pv, stock, min, oem, vs] of articles) {
        const id = (await c.query(`INSERT INTO articles (reference, designation, famille_id, marque_id, prix_achat, cmup, prix_vente_ht, stock_min, emplacement)
          VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8) RETURNING id`, [ref, des, fam[f], mar[m], pa, pv, min, 'A' + Math.ceil(Math.random() * 9)])).rows[0].id;
        for (const o of oem) await c.query(`INSERT INTO article_references (article_id, type, reference) VALUES ($1,'oem',$2)`, [id, o]);
        for (const v of vs) await c.query('INSERT INTO article_compatibilites (article_id, vehicule_id) VALUES ($1,$2)', [id, veh[v]]);
        if (stock) await c.query(`INSERT INTO mouvements_stock (article_id, type, quantite, cout_unitaire, motif, utilisateur_id) VALUES ($1,'initial',$2,$3,'Stock initial',$4)`, [id, stock, pa, gerant]);
      }
      const lien = (await c.query(`SELECT id FROM articles WHERE reference = 'FH-0002'`)).rows[0].id;
      await c.query(`INSERT INTO article_references (article_id, type, reference, marque) VALUES ($1,'equivalent','W 11 102/4','Mann-Filter')`, [lien]);
    }
    for (const [i, [nom, type, ice, ville, plafond, remise]] of [['Garage Atlas', 'professionnel', '001122334000055', 'Fès', 30000, 5],
      ['BTP Saïss Travaux', 'professionnel', '002233445000066', 'Meknès', 150000, 8], ['Ferme Oulad Ali', 'professionnel', null, 'Sefrou', 20000, 3],
      ['M. Karim Benali', 'particulier', null, 'Fès', null, 0]].entries())
      await c.query('INSERT INTO clients (code, type, nom, ice, ville, plafond_credit, remise_defaut, delai_paiement_j) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        ['CL' + String(i + 1).padStart(5, '0'), type, nom, ice, ville, plafond, remise, type === 'professionnel' ? 30 : 0]);
    for (const [i, [nom, ville, pays]] of [['Distri Filtres Maroc', 'Casablanca', 'Maroc'], ['Engins Parts Europe', 'Valence', 'Espagne']].entries())
      await c.query('INSERT INTO fournisseurs (code, nom, ville, pays, delai_paiement_j) VALUES ($1,$2,$3,$4,60)', ['FR' + String(i + 1).padStart(5, '0'), nom, ville, pays]);
    if (catalogue === 'solumed') await demoSolumed(c, h);
    else if (historique) await historiqueDemo(c);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}

// Solution Med : carrière, matériaux, chauffeurs, camions, engins de location (données fictives)
async function demoSolumed(c, h) {
  await c.query(`INSERT INTO utilisateurs (nom, email, mot_de_passe, trigramme, role_id) SELECT 'Dispatcheur Démo', 'dispatch@exemple.ma', $1, 'DIS', id FROM roles WHERE code = 'dispatcheur'`, [h]);
  const carriere = (await c.query(`INSERT INTO fournisseurs (code, nom, ville, pays, delai_paiement_j) VALUES ('FR00003', 'Carrière Démo', 'Fès', 'Maroc', 30) RETURNING id`)).rows[0].id;
  for (const [code, lib, unite, pv, pa] of [['TV-0315', 'Tout-venant 0/31,5', 'm3', 60, 25], ['TV-040', 'Tout-venant 0/40', 'm3', 55, 22], ['SAB-01', 'Sable de concassage 0/4', 'm3', 90, 45],
    ['GRV-1525', 'Gravette 15/25', 'm3', 110, 60], ['TV-T', 'Tout-venant (pesée)', 'tonne', 35, 14]])
    await c.query('INSERT INTO materiaux (code, libelle, unite, prix_vente_m3, prix_achat_m3, carriere_id) VALUES ($1,$2,$3,$4,$5,$6)', [code, lib, unite, pv, pa, carriere]);
  const ch = [];
  for (const [nom, prime] of [['Chauffeur Démo 1', 50], ['Chauffeur Démo 2', 50], ['Chauffeur Démo 3', 40]])
    ch.push((await c.query('INSERT INTO chauffeurs (nom, prime_voyage) VALUES ($1,$2) RETURNING id', [nom, prime])).rows[0].id);
  for (const [i, [code, immat, cap]] of [['CAM-01', '00000-A-1', 20], ['CAM-02', '00000-A-2', 20], ['CAM-03', '00000-A-3', 16]].entries())
    await c.query('INSERT INTO camions (code, immatriculation, marque, capacite_m3, chauffeur_id) VALUES ($1,$2,$3,$4,$5)', [code, immat, 'Démo', cap, ch[i]]);
  await c.query(`INSERT INTO camions (code, immatriculation, capacite_m3, sous_traitant, cout_voyage_st) VALUES ('ST-01', '00000-B-9', 16, 'Transporteur Démo', 300)`);
  for (const [code, des, cat, j, m, hr, op, caut] of [['PEL-01', 'Pelle sur chenilles 21 t', 'Pelle', 2800, 60000, 350, 400, 20000], ['MPL-01', 'Mini-pelle 3,5 t', 'Mini-pelle', 1200, 25000, 180, 300, 10000],
    ['CHG-01', 'Chargeuse sur pneus 2,5 m³', 'Chargeuse', 2500, 55000, 320, 400, 20000], ['TPL-01', 'Tractopelle', 'Tractopelle', 1300, 28000, 190, 300, 10000],
    ['CMP-01', 'Compacteur monocylindre 10 t', 'Compacteur', 1800, 38000, 250, 300, 15000], ['NIV-01', 'Niveleuse', 'Niveleuse', 3200, 70000, 400, 450, 25000]])
    await c.query(`INSERT INTO engins (code, designation, categorie, marque, tarif_jour, tarif_mois, tarif_heure, tarif_operateur_jour, caution_defaut, compteur_heures)
      VALUES ($1,$2,$3,'Démo',$4,$5,$6,$7,$8, 1000)`, [code, des, cat, j, m, hr, op, caut]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  migrate().then(() => seedDemo({ historique: process.env.DEMO_HISTORIQUE !== 'false', catalogue: process.env.DEMO_CATALOGUE || 'solumed' })).then(() => { console.log('Données de démonstration chargées (mot de passe : Demo2026!).'); return pool.end(); })
    .catch((e) => { console.error(e.message); process.exit(1); });
}
