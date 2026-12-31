// PDF des documents de vente et d'achat (pdfmake, polices Roboto embarquées : aucun navigateur côté serveur).
import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { q } from './db.js';
import { LIBELLE_TYPE, montantEnLettres } from './documents.js';

const require = createRequire(import.meta.url);
const PdfPrinter = require('pdfmake');
const vfs = require('pdfmake/build/vfs_fonts');
const f = (n) => Buffer.from((vfs.pdfMake ? vfs.pdfMake.vfs : vfs)[n], 'base64');
const printer = new PdfPrinter({ Roboto: { normal: f('Roboto-Regular.ttf'), bold: f('Roboto-Medium.ttf'), italics: f('Roboto-Italic.ttf'), bolditalics: f('Roboto-MediumItalic.ttf') } });

const GRAPHITE = '#12171E', ORANGE = '#D7261E', SIGNAL = '#E2392A', ACIER = '#566070', TRAIT = '#DCE1E8';
const n2 = (n) => Number(n || 0).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/ | /g, ' ');
const nq = (n) => Number(n || 0).toLocaleString('fr-FR', { maximumFractionDigits: 2 }).replace(/ | /g, ' ');
const jj = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '');

function enPdf(def) {
  return new Promise((resolve, reject) => {
    const doc = printer.createPdfKitDocument(def);
    const parts = [];
    doc.on('data', (c) => parts.push(c)); doc.on('end', () => resolve(Buffer.concat(parts))); doc.on('error', reject);
    doc.end();
  });
}

// Logo de la société (MARQUE=ghantrav → backend/marques/ghantrav/logo-pdf.png ; sinon monogramme Solution Med)
const fichierLogo = process.env.MARQUE && /^[a-z0-9-]+$/.test(process.env.MARQUE) && existsSync(new URL(`../marques/${process.env.MARQUE}/logo-pdf.png`, import.meta.url))
  ? new URL(`../marques/${process.env.MARQUE}/logo-pdf.png`, import.meta.url) : new URL('./logo-pdf.png', import.meta.url);
const logoLarge = fichierLogo.pathname.includes('/marques/');
const logo = { image: 'data:image/png;base64,' + readFileSync(fichierLogo).toString('base64'), width: logoLarge ? 150 : 52 };

function entete(soc, titre, numero, infos) {
  return [
    { columns: [
      { width: logoLarge ? 160 : 76, ...logo },
      { width: '*', stack: [
        { text: soc.raison_sociale.toUpperCase(), bold: true, fontSize: 14 },
        { text: [soc.adresse, soc.ville].filter(Boolean).join(' · '), color: ACIER },
        { text: [soc.telephone && 'Tél. ' + soc.telephone, soc.email].filter(Boolean).join(' · '), color: ACIER },
      ] },
      { width: 'auto', alignment: 'right', stack: [
        { text: titre.toUpperCase(), bold: true, fontSize: 18 },
        { text: numero, bold: true, color: ORANGE, fontSize: 12 },
        ...infos.map((t) => ({ text: t, color: ACIER })),
      ] },
    ] },
    { canvas: [{ type: 'rect', x: 0, y: 8, w: 515, h: 3, color: SIGNAL }], margin: [0, 0, 0, 12] },
  ];
}

const pied = (soc) => (page, pages) => ({
  margin: [40, 0, 40, 0],
  stack: [
    { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 0.5, lineColor: TRAIT }] },
    { text: [soc.raison_sociale, soc.rc && 'RC ' + soc.rc, soc.identifiant_fiscal && 'IF ' + soc.identifiant_fiscal, soc.patente && 'Patente ' + soc.patente,
      soc.cnss && 'CNSS ' + soc.cnss, soc.ice && 'ICE ' + soc.ice].filter(Boolean).join(' · '), alignment: 'center', fontSize: 7.5, color: ACIER, margin: [0, 4, 0, 0] },
    { text: `Page ${page} / ${pages}`, alignment: 'center', fontSize: 7.5, color: ACIER },
  ],
});

const cellH = (t, align = 'left') => ({ text: t, bold: true, color: '#FFFFFF', fillColor: GRAPHITE, fontSize: 8, alignment: align, margin: [0, 2, 0, 2] });

export async function pdfVente(d, { prix = false } = {}) {
  const soc = (await q('SELECT * FROM parametres_societe WHERE id = 1')).rows[0];
  const client = (await q('SELECT * FROM clients WHERE id = $1', [d.client_id])).rows[0];
  const montrerPrix = d.type === 'bl' ? prix : true;     // le BL sort sans prix, sauf demande
  const titre = LIBELLE_TYPE[d.type];
  const infos = [`Date : ${jj(d.date)}`];
  if (d.activite === 'location') infos.unshift('Location d\'engins');
  if (d.activite === 'atelier') infos.unshift('Atelier mécanique');
  if (d.activite === 'voyage') infos.unshift('Livraison de tout-venant');
  if (d.echeance) infos.push(`${d.type === 'devis' ? 'Valable jusqu\'au' : 'Échéance'} : ${jj(d.echeance)}`);

  const refs = [];
  if (d.sources?.length) refs.push(`${d.type === 'facture' ? 'Livraisons' : 'Origine'} : ${d.sources.map((s) => s.numero).join(', ')}`);
  if (d.type === 'avoir' && d.origine_numero) refs.push(`Facture d'origine : ${d.origine_numero}`);
  if (d.contrat) refs.push(`Contrat de location ${d.contrat.numero} — ${d.contrat.engin} (${d.contrat.engin_code})`);
  if (d.voyages) refs.push(`${d.voyages.nb} BL du ${jj(d.voyages.du)} au ${jj(d.voyages.au)} — détail dans le relevé joint`);
  if (d.ordre) refs.push(`Ordre de réparation ${d.ordre.numero}${d.ordre.vehicule ? ' — ' + d.ordre.vehicule : ''}${d.ordre.immatriculation ? ' · ' + d.ordre.immatriculation : ''}`);
  if (d.reference_client && !d.contrat && !d.ordre) refs.push(`Votre référence : ${d.reference_client}`);
  if (d.motif) refs.push(`Motif : ${d.motif}`);

  const body = [[cellH('Référence'), cellH('Désignation'), cellH('Qté', 'right'),
    ...(montrerPrix ? [cellH('P.U. HT', 'right'), cellH('Rem.', 'right'), cellH('Total HT', 'right')] : [])]];
  for (const l of d.lignes) body.push([
    { text: l.reference || '', fontSize: 8.5 }, { text: l.designation, fontSize: 8.5 }, { text: nq(l.quantite), alignment: 'right', fontSize: 8.5 },
    ...(montrerPrix ? [{ text: n2(l.prix_unitaire_ht), alignment: 'right', fontSize: 8.5 }, { text: Number(l.remise_pct) ? nq(l.remise_pct) + ' %' : '', alignment: 'right', fontSize: 8.5 },
      { text: n2(l.total_ht), alignment: 'right', fontSize: 8.5 }] : []),
  ]);

  const content = [
    ...entete(soc, titre, d.numero || 'BROUILLON', infos),
    { columns: [
      { width: '*', stack: refs.map((t) => ({ text: t, margin: [0, 0, 0, 2] })) },
      { width: 250, table: { widths: ['*'], body: [[{ stack: [
        { text: d.type === 'bl' ? 'LIVRÉ À' : 'CLIENT', fontSize: 7.5, color: ACIER, bold: true },
        { text: client.nom, bold: true, fontSize: 11 },
        client.adresse ? { text: client.adresse } : '',
        { text: [client.ville, client.ice && 'ICE ' + client.ice].filter(Boolean).join(' · ') },
        { text: `Client ${client.code}`, color: ACIER },
      ], margin: [6, 4, 6, 4] }]] }, layout: { hLineColor: () => TRAIT, vLineColor: () => TRAIT } },
    ], margin: [0, 0, 0, 14] },
    { table: { headerRows: 1, widths: montrerPrix ? [70, '*', 32, 58, 34, 64] : [80, '*', 50], body },
      layout: { hLineWidth: (i) => (i <= 1 ? 0 : 0.5), vLineWidth: () => 0, hLineColor: () => TRAIT, paddingTop: () => 4, paddingBottom: () => 4 } },
  ];

  if (montrerPrix) {
    const lignesTot = [['Total HT', n2(d.total_ht)]];
    if (Number(d.remise_globale_pct)) lignesTot.unshift([`Remise globale ${nq(d.remise_globale_pct)} %`, 'incluse']);
    for (const t of d.tva) lignesTot.push([`TVA ${nq(t.taux)} %`, n2(t.tva)]);
    content.push({ columns: [
      { width: '*', table: { body: [[{ text: 'Taux', color: ACIER, fontSize: 8 }, { text: 'Base HT', color: ACIER, fontSize: 8, alignment: 'right' }, { text: 'TVA', color: ACIER, fontSize: 8, alignment: 'right' }],
        ...d.tva.map((t) => [nq(t.taux) + ' %', { text: n2(t.base), alignment: 'right' }, { text: n2(t.tva), alignment: 'right' }])] }, layout: 'noBorders', margin: [0, 12, 0, 0] },
      { width: 210, margin: [0, 12, 0, 0], stack: [
        { table: { widths: ['*', 'auto'], body: lignesTot.map(([a, b]) => [a, { text: b, alignment: 'right' }]) }, layout: 'noBorders' },
        { table: { widths: ['*', 'auto'], body: [[{ text: `Total TTC`, bold: true, color: '#FFFFFF', fillColor: GRAPHITE, margin: [4, 4, 0, 4] },
          { text: `${n2(d.total_ttc)} Dhs`, bold: true, color: '#FF8A3D', fillColor: GRAPHITE, alignment: 'right', margin: [0, 4, 4, 4] }]] }, layout: 'noBorders', margin: [0, 4, 0, 0] },
      ] },
    ] });
    if (['facture', 'avoir', 'devis'].includes(d.type)) {
      const verbe = d.type === 'facture' ? 'Arrêtée la présente facture' : d.type === 'avoir' ? 'Arrêté le présent avoir' : 'Arrêté le présent devis';
      content.push({ table: { widths: ['*'], body: [[{ text: [`${verbe} à la somme de : `, { text: `${montantEnLettres(d.total_ttc)} TTC.`, bold: true }], fillColor: '#F2F4F7', margin: [6, 6, 6, 6] }]] },
        layout: 'noBorders', margin: [0, 14, 0, 0] });
    }
  }
  const bas = [];
  if (d.type === 'facture' && (soc.banque || soc.rib)) bas.push(`Règlement par virement : ${[soc.banque, soc.rib && 'RIB ' + soc.rib].filter(Boolean).join(' · ')}`);
  if (d.notes) bas.push(d.notes);
  if (soc.pied_document) bas.push(soc.pied_document);
  content.push({ columns: [
    { width: '*', stack: bas.map((t) => ({ text: t, color: ACIER, margin: [0, 0, 0, 3] })) },
    { width: 170, table: { widths: ['*'], heights: [60], body: [[{ text: d.type === 'bl' ? 'Reçu par (nom, date, signature)' : 'Cachet et signature', color: ACIER, fontSize: 8, alignment: 'center' }]] },
      layout: { hLineColor: () => TRAIT, vLineColor: () => TRAIT } },
  ], margin: [0, 18, 0, 0] });

  return enPdf({
    pageSize: 'A4', pageMargins: [40, 40, 40, 60], defaultStyle: { font: 'Roboto', fontSize: 9, color: '#161B22' },
    info: { title: `${titre} ${d.numero || 'brouillon'}` },
    watermark: d.statut === 'brouillon' ? { text: 'BROUILLON', color: '#C2410C', opacity: 0.08, bold: true } : d.statut === 'annule' ? { text: 'ANNULÉ', color: '#B42318', opacity: 0.1, bold: true } : undefined,
    content, footer: pied(soc),
  });
}

// Bon de commande adressé à un fournisseur (prix d'achat HT, TVA, total TTC)
export async function pdfCommandeFournisseur(d) {
  const soc = (await q('SELECT * FROM parametres_societe WHERE id = 1')).rows[0];
  const fo = (await q('SELECT * FROM fournisseurs WHERE id = $1', [d.fournisseur_id])).rows[0];
  const infos = [`Date : ${jj(d.date)}`];
  if (d.echeance) infos.push(`Livraison souhaitée : ${jj(d.echeance)}`);

  const body = [[cellH('Référence'), cellH('Désignation'), cellH('Qté', 'right'), cellH('P.U. HT', 'right'), cellH('Rem.', 'right'), cellH('Total HT', 'right')]];
  for (const l of d.lignes) body.push([
    { text: l.reference || '', fontSize: 8.5 }, { text: l.designation, fontSize: 8.5 }, { text: nq(l.quantite), alignment: 'right', fontSize: 8.5 },
    { text: n2(l.prix_unitaire_ht), alignment: 'right', fontSize: 8.5 }, { text: Number(l.remise_pct) ? nq(l.remise_pct) + ' %' : '', alignment: 'right', fontSize: 8.5 },
    { text: n2(l.total_ht), alignment: 'right', fontSize: 8.5 },
  ]);
  const lignesTot = [['Total HT', n2(d.total_ht)], ...d.tva.map((t) => [`TVA ${nq(t.taux)} %`, n2(t.tva)])];
  const bas = ['Merci de rappeler le numéro de ce bon de commande sur votre bon de livraison et votre facture.'];
  if (d.notes) bas.push(d.notes);

  const content = [
    ...entete(soc, 'Bon de commande', d.numero || 'BROUILLON', infos),
    { columns: [
      { width: '*', stack: [
        { text: 'LIVRAISON', fontSize: 7.5, color: ACIER, bold: true },
        { text: soc.raison_sociale, bold: true },
        { text: [soc.adresse, soc.ville].filter(Boolean).join(' · ') || '—' },
        soc.telephone ? { text: 'Tél. ' + soc.telephone } : '',
      ] },
      { width: 250, table: { widths: ['*'], body: [[{ stack: [
        { text: 'FOURNISSEUR', fontSize: 7.5, color: ACIER, bold: true },
        { text: fo.nom, bold: true, fontSize: 11 },
        fo.adresse ? { text: fo.adresse } : '',
        { text: [fo.ville, fo.pays && fo.pays !== 'Maroc' ? fo.pays : null, fo.ice && 'ICE ' + fo.ice].filter(Boolean).join(' · ') },
        { text: [fo.telephone && 'Tél. ' + fo.telephone, fo.email].filter(Boolean).join(' · ') },
        { text: `Fournisseur ${fo.code}`, color: ACIER },
      ], margin: [6, 4, 6, 4] }]] }, layout: { hLineColor: () => TRAIT, vLineColor: () => TRAIT } },
    ], margin: [0, 0, 0, 14] },
    { table: { headerRows: 1, widths: [70, '*', 32, 58, 34, 64], body },
      layout: { hLineWidth: (i) => (i <= 1 ? 0 : 0.5), vLineWidth: () => 0, hLineColor: () => TRAIT, paddingTop: () => 4, paddingBottom: () => 4 } },
    { columns: [
      { width: '*', text: '' },
      { width: 210, margin: [0, 12, 0, 0], stack: [
        { table: { widths: ['*', 'auto'], body: lignesTot.map(([a, b]) => [a, { text: b, alignment: 'right' }]) }, layout: 'noBorders' },
        { table: { widths: ['*', 'auto'], body: [[{ text: 'Total TTC', bold: true, color: '#FFFFFF', fillColor: GRAPHITE, margin: [4, 4, 0, 4] },
          { text: `${n2(d.total_ttc)} Dhs`, bold: true, color: '#FF8A3D', fillColor: GRAPHITE, alignment: 'right', margin: [0, 4, 4, 4] }]] }, layout: 'noBorders', margin: [0, 4, 0, 0] },
      ] },
    ] },
    { table: { widths: ['*'], body: [[{ text: ['Arrêté le présent bon de commande à la somme de : ', { text: `${montantEnLettres(d.total_ttc)} TTC.`, bold: true }], fillColor: '#F2F4F7', margin: [6, 6, 6, 6] }]] },
      layout: 'noBorders', margin: [0, 14, 0, 0] },
    { columns: [
      { width: '*', stack: bas.map((t) => ({ text: t, color: ACIER, margin: [0, 0, 0, 3] })) },
      { width: 170, table: { widths: ['*'], heights: [60], body: [[{ text: 'Cachet et signature', color: ACIER, fontSize: 8, alignment: 'center' }]] },
        layout: { hLineColor: () => TRAIT, vLineColor: () => TRAIT } },
    ], margin: [0, 18, 0, 0] },
  ];
  return enPdf({
    pageSize: 'A4', pageMargins: [40, 40, 40, 60], defaultStyle: { font: 'Roboto', fontSize: 9, color: '#161B22' },
    info: { title: `Bon de commande ${d.numero || 'brouillon'}` },
    watermark: d.statut === 'brouillon' ? { text: 'BROUILLON', color: '#C2410C', opacity: 0.08, bold: true } : d.statut === 'annule' ? { text: 'ANNULÉ', color: '#B42318', opacity: 0.1, bold: true } : undefined,
    content, footer: pied(soc),
  });
}

// ---------------------------------------------------------------- Location et atelier
const blocTiers = (titre, lignes) => ({ table: { widths: ['*'], body: [[{ stack: [
  { text: titre, fontSize: 7.5, color: ACIER, bold: true }, ...lignes.filter(Boolean)], margin: [6, 4, 6, 4] }]] },
  layout: { hLineColor: () => TRAIT, vLineColor: () => TRAIT } });
const tableau = (rows, widths) => ({ table: { widths, body: rows }, layout: { hLineWidth: (i) => (i === 0 ? 0 : 0.5), vLineWidth: () => 0, hLineColor: () => TRAIT, paddingTop: () => 4, paddingBottom: () => 4 } });
const kv = (a, b) => [{ text: a, color: ACIER }, { text: b == null || b === '' ? '—' : String(b) }];
const signatures = (gauche, droite) => ({ columns: [
  { width: '*', table: { widths: ['*'], heights: [70], body: [[{ text: gauche, color: ACIER, fontSize: 8, alignment: 'center' }]] }, layout: { hLineColor: () => TRAIT, vLineColor: () => TRAIT } },
  { width: 20, text: '' },
  { width: '*', table: { widths: ['*'], heights: [70], body: [[{ text: droite, color: ACIER, fontSize: 8, alignment: 'center' }]] }, layout: { hLineColor: () => TRAIT, vLineColor: () => TRAIT } },
], margin: [0, 18, 0, 0] });
const docDef = (soc, titre, numero, statut, content) => ({
  pageSize: 'A4', pageMargins: [40, 40, 40, 60], defaultStyle: { font: 'Roboto', fontSize: 9, color: '#161B22' },
  info: { title: `${titre} ${numero || 'brouillon'}` },
  watermark: statut === 'brouillon' ? { text: 'BROUILLON', color: '#C2410C', opacity: 0.08, bold: true } : statut === 'annule' ? { text: 'ANNULÉ', color: '#B42318', opacity: 0.1, bold: true } : undefined,
  content, footer: pied(soc),
});
const UNITE = { jour: 'par jour', mois: 'par mois', heure: 'par heure (compteur)' };
const MODES_P = { especes: 'espèces', cheque: 'chèque', lcn: 'LCN', virement: 'virement', carte: 'carte' };

// Contrat de location : à signer à la sortie de l'engin, avec l'état et le compteur
export async function pdfContrat(c) {
  const soc = (await q('SELECT * FROM parametres_societe WHERE id = 1')).rows[0];
  const infos = [`Sortie : ${jj(c.date_sortie)}`];
  if (c.date_retour_prevue) infos.push(`Retour prévu : ${jj(c.date_retour_prevue)}`);
  if (c.date_retour) infos.push(`Rendu le : ${jj(c.date_retour)}`);
  const conditions = [
    ['Tarif', `${n2(c.prix_unitaire)} Dhs HT ${UNITE[c.mode_tarif]}${c.mode_tarif === 'heure' && c.minimum_heures_jour ? `, minimum ${nq(c.minimum_heures_jour)} h par jour` : ''}`],
    ['Opérateur / chauffeur', c.avec_operateur ? `Oui — ${n2(c.prix_operateur_jour)} Dhs HT par jour` : 'Non (engin loué sans opérateur)'],
    ['Transport', Number(c.transport_ht) ? `${n2(c.transport_ht)} Dhs HT (aller et retour)` : 'À la charge du client'],
    ['TVA', `${nq(c.taux_tva)} %`],
    ['Carburant', 'À la charge du client ; le gasoil manquant au retour est refacturé'],
    ['Caution', Number(c.caution_montant) ? `${n2(c.caution_montant)} Dhs par ${MODES_P[c.caution_mode] || '—'}${c.caution_reference ? ' n° ' + c.caution_reference : ''} — restituée au retour de l'engin en bon état et après règlement` : 'Aucune'],
  ];
  const content = [
    ...entete(soc, 'Contrat de location', c.numero || 'BROUILLON', infos),
    { columns: [
      { width: '*', ...blocTiers('ENGIN LOUÉ', [
        { text: `${c.engin_designation} (${c.engin_code})`, bold: true, fontSize: 11 },
        { text: [c.engin_marque, c.engin_modele].filter(Boolean).join(' ') },
        { text: [c.engin_immatriculation && 'Immat. ' + c.engin_immatriculation, c.engin_numero_serie && 'N° série ' + c.engin_numero_serie].filter(Boolean).join(' · ') },
      ]) },
      { width: 14, text: '' },
      { width: '*', ...blocTiers('LOCATAIRE', [
        { text: c.client_nom, bold: true, fontSize: 11 },
        c.client_adresse ? { text: c.client_adresse } : null,
        { text: [c.client_ville, c.client_ice && 'ICE ' + c.client_ice, c.client_telephone && 'Tél. ' + c.client_telephone].filter(Boolean).join(' · ') },
        c.chantier ? { text: `Chantier : ${c.chantier}` } : null,
      ]) },
    ], margin: [0, 0, 0, 14] },
    { text: 'CONDITIONS', bold: true, color: ORANGE, margin: [0, 0, 0, 4] },
    tableau(conditions.map(([a, b]) => kv(a, b)), [130, '*']),
    { text: 'ÉTAT DE L\'ENGIN', bold: true, color: ORANGE, margin: [0, 14, 0, 4] },
    tableau([
      [{ text: '', color: ACIER }, { text: 'À la sortie', bold: true }, { text: 'Au retour', bold: true }],
      [{ text: 'Compteur horaire', color: ACIER }, c.compteur_sortie != null ? nq(c.compteur_sortie) + ' h' : '', c.compteur_retour != null ? nq(c.compteur_retour) + ' h' : ''],
      [{ text: 'Date', color: ACIER }, jj(c.date_sortie), jj(c.date_retour)],
      [{ text: 'Observations', color: ACIER }, c.etat_sortie || '\n\n', c.etat_retour || '\n\n'],
    ], [110, '*', '*']),
    { text: 'Le locataire reconnaît avoir reçu l\'engin en bon état de marche. Il en assume la garde, l\'utilise conformément à sa destination et le restitue dans l\'état où il l\'a reçu, '
      + 'à la date convenue. Toute panne, accident ou vol est signalé sans délai. Les dommages autres que l\'usure normale sont à sa charge. La location est facturée jusqu\'au retour effectif de l\'engin.',
    color: ACIER, fontSize: 8, margin: [0, 12, 0, 0] },
  ];
  if (c.notes) content.push({ text: c.notes, color: ACIER, margin: [0, 6, 0, 0] });
  if (soc.pied_document) content.push({ text: soc.pied_document, color: ACIER, margin: [0, 4, 0, 0] });
  content.push(signatures('Pour ' + soc.raison_sociale + ' (cachet et signature)', 'Le locataire — « lu et approuvé », signature'));
  return enPdf(docDef(soc, 'Contrat de location', c.numero, c.statut === 'brouillon' ? 'brouillon' : c.statut, content));
}

// Ordre de réparation : fiche de réception de l'engin et détail des travaux
export async function pdfOrdre(o, { prix = true } = {}) {
  const soc = (await q('SELECT * FROM parametres_societe WHERE id = 1')).rows[0];
  const infos = [`Entrée : ${jj(o.date_entree)}`];
  if (o.date_sortie_prevue && !o.date_sortie) infos.push(`Sortie prévue : ${jj(o.date_sortie_prevue)}`);
  if (o.date_sortie) infos.push(`Sortie : ${jj(o.date_sortie)}`);
  const montrer = prix && o.pour === 'client';
  const engin = o.pour === 'client'
    ? [{ text: o.vehicule || '—', bold: true, fontSize: 11 }, { text: [o.immatriculation && 'Immat. ' + o.immatriculation, o.numero_serie && 'N° série ' + o.numero_serie].filter(Boolean).join(' · ') }]
    : [{ text: `${o.engin_designation} (${o.engin_code})`, bold: true, fontSize: 11 }, { text: [o.engin_marque, o.engin_modele, o.engin_immatriculation].filter(Boolean).join(' · ') }];
  if (o.compteur != null) engin.push({ text: `Compteur : ${nq(o.compteur)} h` });
  const body = [[cellH('Type'), cellH('Désignation'), cellH('Qté / h', 'right'), ...(montrer ? [cellH('P.U. HT', 'right'), cellH('Rem.', 'right'), cellH('Total HT', 'right')] : [])]];
  const NAT = { piece: 'Pièce', main_oeuvre: 'Main-d\'œuvre', divers: 'Divers' };
  for (const l of o.lignes) body.push([
    { text: NAT[l.nature] + (l.reference ? '\n' + l.reference : ''), fontSize: 8 }, { text: l.designation, fontSize: 8.5 }, { text: nq(l.quantite), alignment: 'right', fontSize: 8.5 },
    ...(montrer ? [{ text: n2(l.prix_unitaire_ht), alignment: 'right', fontSize: 8.5 }, { text: Number(l.remise_pct) ? nq(l.remise_pct) + ' %' : '', alignment: 'right', fontSize: 8.5 },
      { text: n2(l.total_ht), alignment: 'right', fontSize: 8.5 }] : []),
  ]);
  if (o.lignes.length === 0) body.push([{ text: 'Aucune ligne pour le moment.', colSpan: montrer ? 6 : 3, color: ACIER }, ...Array(montrer ? 5 : 2).fill('')]);
  const content = [
    ...entete(soc, 'Ordre de réparation', o.numero, infos),
    { columns: [
      { width: '*', ...blocTiers(o.pour === 'client' ? 'ENGIN DU CLIENT' : 'ENGIN DU PARC', engin) },
      { width: 14, text: '' },
      { width: '*', ...blocTiers(o.pour === 'client' ? 'CLIENT' : 'RÉPARATION INTERNE', o.pour === 'client' ? [
        { text: o.client_nom, bold: true, fontSize: 11 },
        o.client_adresse ? { text: o.client_adresse } : null,
        { text: [o.client_ville, o.client_ice && 'ICE ' + o.client_ice, o.client_telephone && 'Tél. ' + o.client_telephone].filter(Boolean).join(' · ') },
      ] : [{ text: 'Entretien / réparation de notre parc de location' }]) },
    ], margin: [0, 0, 0, 12] },
    tableau([kv('Panne déclarée', o.panne), kv('Diagnostic', o.diagnostic), kv('Travaux réalisés', o.travaux), kv('Mécanicien(s)', o.mecaniciens)], [110, '*']),
    { text: 'PIÈCES ET MAIN-D\'ŒUVRE', bold: true, color: ORANGE, margin: [0, 14, 0, 4] },
    { table: { headerRows: 1, widths: montrer ? [62, '*', 40, 58, 34, 64] : [70, '*', 50], body },
      layout: { hLineWidth: (i) => (i <= 1 ? 0 : 0.5), vLineWidth: () => 0, hLineColor: () => TRAIT, paddingTop: () => 4, paddingBottom: () => 4 } },
  ];
  if (montrer && o.lignes.length) content.push({ columns: [{ width: '*', text: '' }, { width: 210, margin: [0, 10, 0, 0], table: { widths: ['*', 'auto'], body: [
    ['Total HT', { text: n2(o.total_ht), alignment: 'right' }], ...o.tva.map((t) => [`TVA ${nq(t.taux)} %`, { text: n2(t.tva), alignment: 'right' }]),
    [{ text: 'Total TTC estimé', bold: true }, { text: `${n2(o.total_ttc)} Dhs`, bold: true, alignment: 'right' }]] }, layout: 'noBorders' }] });
  if (o.facture_numero) content.push({ text: `Facturé : ${o.facture_numero}`, color: ACIER, margin: [0, 6, 0, 0] });
  if (o.pour === 'client') content.push({ text: 'Le client autorise les travaux décrits. Les pièces remplacées sont tenues à sa disposition pendant 8 jours. '
    + 'L\'engin est restitué après règlement de la facture.', color: ACIER, fontSize: 8, margin: [0, 12, 0, 0] });
  content.push(signatures('Réception / restitution — ' + soc.raison_sociale, o.pour === 'client' ? 'Le client — signature' : 'Chef d\'atelier'));
  return enPdf(docDef(soc, 'Ordre de réparation', o.numero, o.statut, content));
}

// ---------------------------------------------------------------- Tout-venant
const UNITE_V0 = { voyage: 'voyage', m3: 'm³', tonne: 't' };
const UNITES_MAT = { m3: 'm³', tonne: 't', kg: 'kg', sac: 'sac', big_bag: 'big bag', unite: 'unité', litre: 'litre', m2: 'm²', ml: 'ml' };
// Unité affichée d'un voyage : celle du mode, ou celle du matériau pour un voyage « à l'unité »
const uniteV = (v) => (v.mode === 'unite' ? UNITES_MAT[v.materiau_unite] || 'unité' : UNITE_V0[v.mode]);
// Bon de livraison d'un voyage : à faire signer au chantier (prix masqués par défaut)
export async function pdfBonVoyage(v, { prix = false } = {}) {
  const soc = (await q('SELECT * FROM parametres_societe WHERE id = 1')).rows[0];
  const infos = [`Date : ${jj(v.date)}${v.heure ? ' à ' + String(v.heure).slice(0, 5) : ''}`];
  const lignes = [
    kv('Matériau', `${v.materiau_libelle} (${v.materiau_code})`),
    kv('Quantité', `${nq(v.quantite)} ${uniteV(v)}${v.volume_m3 ? ` · ${nq(v.volume_m3)} m³` : ''}${v.poids_t ? ` · ${nq(v.poids_t)} t` : ''}`),
    kv('Chantier', v.chantier), kv('Camion', [v.camion_code, v.camion_immat].filter(Boolean).join(' — ')), kv('Chauffeur', v.chauffeur_nom),
    kv('Carrière', v.carriere_nom), kv('Bon de chargement / pesée', v.bon_carriere),
  ];
  if (prix) lignes.push(kv('Prix HT', `${n2(v.prix_unitaire)} Dhs / ${uniteV(v)} — total ${n2(v.montant_ht)} Dhs HT`));
  const content = [
    ...entete(soc, 'BL', v.numero, infos),
    { columns: [{ width: '*', ...blocTiers('CLIENT', [{ text: v.client_nom, bold: true, fontSize: 11 }, v.chantier ? { text: 'Chantier : ' + v.chantier } : null]) }], margin: [0, 0, 0, 12] },
    tableau(lignes, [150, '*']),
    { text: 'Le réceptionnaire reconnaît avoir reçu la marchandise ci-dessus en bon état et en quantité conforme.', color: ACIER, fontSize: 8, margin: [0, 12, 0, 0] },
    signatures('Chauffeur — ' + (v.chauffeur_nom || ''), 'Réceptionnaire au chantier — nom et signature' + (v.signe_par ? '\n' + v.signe_par : '')),
  ];
  return enPdf(docDef(soc, 'BL', v.numero, v.statut === 'annule' ? 'annule' : 'livre', content));
}

// Relevé des voyages (annexe de la facture mensuelle, ou relevé d'un client sur une période)
export async function pdfRecapVoyages(rows, { document = null, du = null, au = null } = {}) {
  const soc = (await q('SELECT * FROM parametres_societe WHERE id = 1')).rows[0];
  const c = rows[0];
  const infos = [document ? `Annexe à la facture ${document.numero || '(brouillon)'}` : `Période du ${jj(du)} au ${jj(au)}`];
  const body = [[cellH('Date'), cellH('BL'), cellH('Chantier'), cellH('Matériau'), cellH('Camion'), cellH('Qté', 'right'), cellH('P.U. HT', 'right'), cellH('Total HT', 'right')]];
  let total = 0;
  for (const v of rows) {
    total += Number(v.montant_ht);
    body.push([jj(v.date), { text: v.numero, fontSize: 7.5 }, v.chantier || '', v.materiau_libelle, v.camion_immat || '',
      { text: `${nq(v.quantite)} ${uniteV(v)}`, alignment: 'right' }, { text: n2(v.prix_unitaire), alignment: 'right' }, { text: n2(v.montant_ht), alignment: 'right' }]);
  }
  body.push([{ text: `${rows.length} voyage(s)`, bold: true, colSpan: 7 }, '', '', '', '', '', '', { text: n2(total), bold: true, alignment: 'right' }]);
  const content = [
    ...entete(soc, 'Relevé des livraisons', '', infos),
    { columns: [{ width: '*', ...blocTiers('CLIENT', [{ text: c.client_nom, bold: true, fontSize: 11 }]) }], margin: [0, 0, 0, 12] },
    { table: { headerRows: 1, widths: [48, 70, '*', '*', 62, 52, 50, 60], body }, fontSize: 8,
      layout: { hLineWidth: (i) => (i <= 1 ? 0 : 0.5), vLineWidth: () => 0, hLineColor: () => TRAIT, paddingTop: () => 3, paddingBottom: () => 3 } },
  ];
  return enPdf(docDef(soc, 'Relevé des livraisons', document?.numero || '', 'valide', content));
}
