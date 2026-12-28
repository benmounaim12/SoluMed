<script setup>
import BoutonGps from '../components/BoutonGps.vue';
// Flotte et référentiels des voyages : matériaux, camions, chauffeurs, tarifs négociés, gasoil, relevé des carrières.
import { ref, reactive, computed, watch, onMounted } from 'vue';
import Modal from '../components/Modal.vue';
import ImportGps from '../components/ImportGps.vue';
import Icone from '../components/Icone.vue';
import { api, qs } from '../api.js';
import { can, notify, confirmDialog } from '../store.js';
import { useQueryParam } from '../composables.js';
import { fmt, qte, fdate, today, MODES_VOYAGE, UNITES_MATERIAU, redimensionner } from '../utils.js';

const onglet = useQueryParam('onglet');
const modifierCamion = useQueryParam('modifier_camion');
const importGps = ref(false);
// Dernier signal du boîtier GPS : en ligne, il y a x h / x j (alerte au-delà de 48 h sans signal)
function signal(c) {
  const h = c.gps_signal_heures;
  if (h == null) return 'signal inconnu';
  if (h < 1) return 'signal récent';
  if (h < 48) return `signal il y a ${h} h`;
  return `aucun signal depuis ${Math.floor(h / 24)} j`;
}
const ONGLETS = computed(() => [['materiaux', 'Matériaux'], ['camions', 'Camions'], ['chauffeurs', 'Chauffeurs'], ...(can('prix_achat', 'voir') ? [['paie', 'Paie chauffeurs']] : []), ['tarifs', 'Tarifs clients'], ['gasoil', 'Gasoil'],
  ...(can('prix_achat', 'voir') ? [['carrieres', 'Carrières']] : [])]);
const vue = computed(() => onglet.value || 'materiaux');
const couts = computed(() => can('prix_achat', 'voir'));

const materiaux = ref([]), camions = ref([]), chauffeurs = ref([]), tarifs = ref([]), clients = ref([]), carrieres = ref([]), engins = ref([]);
const gasoil = ref(null), releve = ref(null);
const periode = reactive({ du: today().slice(0, 8) + '01', au: today() });
async function charger() {
  [materiaux.value, camions.value, chauffeurs.value] = await Promise.all([api.get('/materiaux?tous=1'), api.get('/camions?tous=1'), api.get('/chauffeurs?tous=1')]);
  if (vue.value === 'tarifs') tarifs.value = await api.get('/tarifs-voyage');
  if (vue.value === 'gasoil') gasoil.value = await api.get('/gasoil' + qs(periode));
  if (vue.value === 'carrieres') releve.value = await api.get('/carrieres/releve' + qs(periode));
  if (vue.value === 'paie') paie.value = await api.get('/chauffeurs/paie' + qs({ mois: moisPaie.value })).catch((e) => { notify(e.message); return null; });
}
watch([vue, () => periode.du, () => periode.au], charger);
// Paie des chauffeurs : dû (salaire fixe + primes des voyages du mois), versé (dépenses de caisse rattachées), reste
const paie = ref(null), moisPaie = ref(today().slice(0, 7)), versement = ref(null);
watch(moisPaie, () => { if (vue.value === 'paie') charger(); });
const MOIS_NOMS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const libMois = (m) => `${MOIS_NOMS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const totPaie = computed(() => (paie.value?.chauffeurs || []).reduce((t, c) => ({ du: t.du + c.du, verse: t.verse + Number(c.verse), reste: t.reste + c.reste }), { du: 0, verse: 0, reste: 0 }));
const versementsDe = (id) => (paie.value?.versements || []).filter((v) => v.chauffeur_id === id);
// Reliquat des fonds de route retenu sur la paie : au plus ce qu'il a en main et ce qui reste à payer
const retenuePossible = (c) => Math.max(0, Math.min(Number(c.fonds_en_main) || 0, c.reste));
function verser(c, type) {
  const ret = type === 'solde' ? retenuePossible(c) : 0;
  versement.value = { chauffeur: c, type, chauffeur_id: c.id, paie_mois: moisPaie.value, date_ecriture: today(), mode: 'especes', reference: '', remarque: '',
    retenir: ret > 0, retenue: ret, rembourser: type === 'solde' && c.fonds_en_main < 0,
    montant: type === 'solde' ? Math.max(0, Math.round((c.reste - ret) * 100) / 100) : '', libelle: `${type === 'solde' ? 'Salaire' : 'Avance'} ${libMois(moisPaie.value)} — ${c.nom}`, sens: 'depense' };
}
// Case « déduire le reliquat » : le montant à verser suit
watch(() => versement.value?.retenir, (on, avant) => {
  const v = versement.value; if (!v || v.type !== 'solde' || avant === undefined) return;
  v.montant = Math.max(0, Math.round((v.chauffeur.reste - (on ? v.retenue : 0)) * 100) / 100);
});
async function enregistrerVersement() {
  const { chauffeur, type, retenir, retenue, rembourser, ...corps } = versement.value; void type;
  if (retenir && retenue > 0) await api.post('/chauffeurs/paie/retenue', { chauffeur_id: chauffeur.id, mois: corps.paie_mois, date: corps.date_ecriture, montant: retenue });
  if (Number(corps.montant) > 0) await api.post('/caisse', corps);
  // Ce que la caisse lui doit sur ses fonds de route (il a avancé de sa poche) : remboursé avec la paie
  if (rembourser && chauffeur.fonds_en_main < 0) await api.post('/caisse', { sens: 'depense', date_ecriture: corps.date_ecriture, montant: -chauffeur.fonds_en_main, mode: corps.mode,
    libelle: `Remboursement fonds de route — ${chauffeur.nom}`, fonds_chauffeur_id: chauffeur.id });
  notify(retenir && retenue > 0 ? `Reliquat de ${fmt(retenue)} Dhs retenu${Number(corps.montant) > 0 ? ', versement enregistré au registre de caisse' : ''}.` : 'Versement enregistré au registre de caisse.');
  await charger();
}
async function retenirReliquat(c) {
  const m = retenuePossible(c);
  if (!(await confirmDialog(`Retenir ${fmt(m)} Dhs de reliquat de fonds de route sur la paie de ${libMois(moisPaie.value)} de ${c.nom} ? Il garde cet argent, compté comme versé ; ses fonds de route sont soldés d'autant.`, 'Retenir'))) return;
  try { await api.post('/chauffeurs/paie/retenue', { chauffeur_id: c.id, mois: moisPaie.value, montant: m }); notify('Reliquat retenu sur la paie.'); await charger(); } catch (x) { notify(x.message); }
}
onMounted(async () => {
  clients.value = (await api.get('/clients').catch(() => [])).filter((c) => c.type !== 'comptoir');
  if (can('fournisseurs', 'voir')) carrieres.value = await api.get('/fournisseurs').catch(() => []);
  engins.value = await api.get('/engins').catch(() => []);
  await charger();
  // Depuis la fiche camion : ouvrir directement sa modification
  if (modifierCamion.value) { const c = camions.value.find((x) => x.id === modifierCamion.value); modifierCamion.value = ''; if (c) modifier('camions', c); }
});

// Formulaires
const ed = ref(null);   // { table, ...champs }
const nouveau = (table) => {
  const base = { materiaux: { code: '', libelle: '', unite: 'm3', prix_vente_m3: '', prix_achat_m3: '', carriere_id: '', taux_tva: 20, actif: true },
    camions: { code: '', immatriculation: '', marque: '', capacite_m3: '', capacite_t: '', chauffeur_id: '', sous_traitant: '', cout_voyage_st: '', actif: true, lien_gps: '', telephone: '' },
    chauffeurs: { nom: '', telephone: '', cin: '', permis: '', prime_voyage: 0, salaire_fixe: 0, actif: true, camion_id: '' },
    tarifs: { client_id: '', materiau_id: '', chantier: '', mode: 'voyage', prix: '' },
    gasoil: { camion_id: '', engin_id: '', date: today(), litres: '', montant: '', kilometrage: '', station: '', reference: '' } }[table];
  ed.value = { table, ...base };
};
const modifier = (table, x) => { ed.value = { table, ...x, carriere_id: x.carriere_id || '', chauffeur_id: x.chauffeur_id || '', ...(table === 'chauffeurs' ? { camion_id: x.camion_id || '' } : {}) }; };
async function enregistrer() {
  const { table, pieces, ...x } = ed.value;
  const url = { tarifs: '/tarifs-voyage', gasoil: '/gasoil' }[table] || '/' + table;
  let r;
  if (x.id && !['tarifs', 'gasoil'].includes(table)) r = await api.put(`${url}/${x.id}`, x); else r = await api.post(url, x);
  // Chauffeur : photos de la pièce d'identité choisies dans la fenêtre (envoyées après l'enregistrement de la fiche)
  if (table === 'chauffeurs' && pieces) for (const f of ['recto', 'verso']) if (pieces[f]) await api.put(`/chauffeurs/${x.id || r.id}/piece/${f}`, { image: pieces[f] });
  notify('Enregistré.'); await charger();
}
// Pièce d'identité du chauffeur : aperçu de la photo choisie, ou de celle déjà enregistrée
const urlPiece = (f) => (ed.value?.pieces?.[f] || (ed.value?.id && ed.value['piece_' + f] ? `/api/chauffeurs/${ed.value.id}/piece/${f}?v=${encodeURIComponent(ed.value['piece_' + f])}` : ''));
async function choisirPiece(ev, f) {
  const fichier = ev.target.files?.[0]; ev.target.value = ''; if (!fichier) return;
  try { ed.value.pieces = { ...(ed.value.pieces || {}), [f]: await redimensionner(fichier, 1400) }; } catch (e) { notify(e.message); }
}
async function retirerPiece(f) {
  if (ed.value.pieces?.[f]) { ed.value.pieces = { ...ed.value.pieces, [f]: null }; return; }
  if (!(await confirmDialog(`Retirer la photo (${f}) de la pièce d'identité ?`, 'Retirer'))) return;
  await api.del(`/chauffeurs/${ed.value.id}/piece/${f}`); ed.value['piece_' + f] = null; await charger();
}
async function supprimer(url, libelle) { if (await confirmDialog(`Supprimer ${libelle} ?`, 'Supprimer')) { try { await api.del(url); await charger(); } catch (e) { notify(e.message); } } }
const TITRES = { materiaux: 'Matériau', camions: 'Camion', chauffeurs: 'Chauffeur', tarifs: 'Tarif négocié', gasoil: 'Plein de gasoil' };
const totalGasoil = computed(() => (gasoil.value?.pleins || []).reduce((s, g) => s + Number(g.montant), 0));
const totalCarrieres = computed(() => (releve.value?.lignes || []).reduce((s, l) => s + Number(l.montant), 0));
</script>
<template>
  <div class="page active">
    <div class="page-head">
      <div><h1>Flotte et matériaux</h1><div class="sub">Camions, chauffeurs, matériaux et leurs prix, tarifs négociés par client, gasoil et achats aux carrières.</div></div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        <BoutonGps v-if="['camions', 'gasoil'].includes(vue)" />
        <button v-if="vue === 'camions' && can('flotte', 'creer')" class="btn ghost" @click="importGps = true">Importer depuis Allo GPS</button>
        <button v-if="vue === 'gasoil' && can('voyages', 'creer')" class="btn amber" @click="nouveau('gasoil')"><Icone nom="plus" :taille="17" /> Plein de gasoil</button>
        <button v-else-if="vue === 'tarifs' && can('voyages', 'modifier')" class="btn amber" @click="nouveau('tarifs')"><Icone nom="plus" :taille="17" /> Tarif</button>
        <button v-else-if="['materiaux', 'camions', 'chauffeurs'].includes(vue) && can('flotte', 'creer')" class="btn amber" @click="nouveau(vue)"><Icone nom="plus" :taille="17" /> {{ TITRES[vue] }}</button>
      </div>
    </div>
    <div class="bascules no-print" role="tablist"><button v-for="[k, l] in ONGLETS" :key="k" type="button" role="tab" class="bascule" :class="{ on: vue === k }" @click="onglet = k">{{ l }}</button></div>
    <div v-if="['gasoil', 'carrieres'].includes(vue)" class="card" style="padding:10px 16px;display:flex;gap:10px;align-items:center">
      <label class="sub-note">Du <input v-model="periode.du" type="date"></label><label class="sub-note">au <input v-model="periode.au" type="date"></label></div>

    <div v-if="vue === 'materiaux'" class="card"><div class="tablewrap"><table>
      <thead><tr><th>Code</th><th>Matériau</th><th>Unité</th><th class="num">Prix de vente HT</th><th v-if="couts" class="num">Prix d'achat</th><th>Carrière</th><th></th></tr></thead>
      <tbody><tr v-for="m in materiaux" :key="m.id" :style="m.actif ? '' : 'opacity:.5'"><td class="mono"><b>{{ m.code }}</b></td><td>{{ m.libelle }}</td><td>{{ UNITES_MATERIAU[m.unite] || m.unite }}</td>
        <td class="num mono">{{ m.prix_vente_m3 != null ? fmt(m.prix_vente_m3) : '—' }}</td><td v-if="couts" class="num mono">{{ m.prix_achat_m3 != null ? fmt(m.prix_achat_m3) : '—' }}</td><td>{{ m.carriere_nom || '—' }}</td>
        <td><button v-if="can('flotte', 'modifier')" class="link-btn" @click="modifier('materiaux', m)">modifier</button></td></tr>
        <tr v-if="!materiaux.length"><td colspan="7" class="empty-state">Ajoute les matériaux livrés (tout-venant 0/31,5, sable, gravette…) avec leurs prix.</td></tr></tbody></table></div></div>

    <div v-if="vue === 'camions'" class="card"><div class="tablewrap"><table>
      <thead><tr><th>Code</th><th>Immatriculation</th><th>Marque</th><th>Boîtier GPS</th><th class="num">Kilométrage</th><th class="num">Capacité</th><th>Chauffeur habituel</th><th>Propriété</th><th></th></tr></thead>
      <tbody><tr v-for="c in camions" :key="c.id" class="row-click" :style="c.actif ? '' : 'opacity:.5'" title="Ouvrir la fiche du camion" @click="$router.push('/camions/' + c.id)"><td class="mono"><b>{{ c.code }}</b></td><td class="mono">{{ c.immatriculation }}<span v-if="c.gps_id" class="pill green" style="margin-left:6px" title="Relié au boîtier Allo GPS">GPS</span>
          <BoutonGps v-if="c.gps_id || c.lien_gps" compact :vehicule="c" style="margin-left:4px" />
          <router-link v-if="c.engin_id" :to="'/parc/' + c.engin_id" class="pill" :class="c.en_location ? 'amber' : 'muted'" style="margin-left:4px;text-decoration:none" title="Aussi au parc de location">{{ c.en_location ? 'En location' : 'Parc location' }}</router-link></td><td>{{ c.marque || '—' }}</td>
        <td><template v-if="c.gps_id">
            <div :class="{ 'gps-alerte': c.gps_signal_heures > 48 }" :title="'Dernier signal reçu le ' + (c.gps_signal_txt || '—')">{{ signal(c) }}</div>
            <div v-if="c.gps_expire_le" class="sub-note" :class="{ 'gps-alerte': c.gps_expire_jours <= 30 }">abonnement {{ c.gps_expire_jours < 0 ? 'expiré le ' : 'jusqu\'au ' }}{{ fdate(c.gps_expire_le) }}</div>
          </template><span v-else class="sub-note">—</span></td>
        <td class="num">{{ c.compteur_km != null ? qte(c.compteur_km) + ' km' : '—' }}</td>
        <td class="num">{{ c.capacite_m3 ? qte(c.capacite_m3) + ' m³' : '' }}{{ c.capacite_t ? ' · ' + qte(c.capacite_t) + ' t' : '' }}</td><td>{{ c.chauffeur_nom || '—' }}<div v-if="c.telephone" class="sub-note">📞 <a :href="'tel:' + c.telephone.replace(/[^+0-9]/g, '')">{{ c.telephone }}</a></div></td>
        <td>{{ c.sous_traitant ? 'Sous-traitant : ' + c.sous_traitant : 'Société' }}<span v-if="c.sous_traitant && couts && c.cout_voyage_st" class="sub-note"> · {{ fmt(c.cout_voyage_st) }} / voyage</span></td>
        <td style="white-space:nowrap" @click.stop><router-link class="btn amber small" :to="'/camions/' + c.id">Fiche camion</router-link>
          <button v-if="can('flotte', 'modifier')" class="link-btn" style="margin-left:8px" @click="modifier('camions', c)">modifier</button></td></tr>
        <tr v-if="!camions.length"><td colspan="9" class="empty-state">Aucun camion. Importez-les depuis Allo GPS ou ajoutez-les un par un.</td></tr></tbody></table></div></div>

    <div v-if="vue === 'chauffeurs'" class="card"><div class="tablewrap"><table>
      <thead><tr><th>Chauffeur</th><th>Camion · ligne pro</th><th>CIN</th><th>Permis</th><th v-if="couts" class="num">Salaire fixe</th><th class="num">Prime / voyage</th>
        <th class="num" title="Voyages livrés ou facturés depuis le 1er du mois">Ce mois</th><th></th></tr></thead>
      <tbody><tr v-for="c in chauffeurs" :key="c.id" :style="c.actif ? '' : 'opacity:.5'"><td><b>{{ c.nom }}</b><div v-if="c.piece_recto || c.piece_verso" class="sub-note">🪪 pièce d'identité</div></td>
        <td><template v-if="c.camion_code"><b class="mono">{{ c.camion_code }}</b> <span class="sub-note">{{ c.camion_immat }}</span>
            <div v-if="c.camion_tel"><a :href="'tel:' + c.camion_tel.replace(/[^+0-9]/g, '')" class="mono">{{ c.camion_tel }}</a></div></template><span v-else class="sub-note">sans camion</span>
          <div v-if="c.telephone" class="sub-note">perso : <a :href="'tel:' + c.telephone.replace(/[^+0-9]/g, '')">{{ c.telephone }}</a></div></td><td>{{ c.cin || '—' }}</td><td>{{ c.permis || '—' }}</td>
        <td v-if="couts" class="num mono">{{ fmt(c.salaire_fixe) }}</td><td class="num mono">{{ fmt(c.prime_voyage) }}</td>
        <td class="num"><span class="mono">{{ c.voyages_mois }}</span> voyage(s) · primes <span class="mono">{{ fmt(c.primes_mois) }}</span>
          <div v-if="couts" class="sub-note">total du mois <b class="mono">{{ fmt(c.total_mois) }}</b> (fixe + primes)</div></td><td><button v-if="can('flotte', 'modifier')" class="link-btn" @click="modifier('chauffeurs', c)">modifier</button></td></tr>
        <tr v-if="!chauffeurs.length"><td colspan="8" class="empty-state">Aucun chauffeur.</td></tr></tbody></table></div></div>

    <template v-if="vue === 'paie'">
      <div class="card" style="padding:12px 14px;display:flex;gap:12px;align-items:center;flex-wrap:wrap">
        <label class="sub-note">Mois de paie <input v-model="moisPaie" type="month"></label>
        <span class="sub-note">Dû = salaire fixe + primes des voyages livrés ou facturés du mois. Versé = avances et salaire payés au registre de caisse pour ce mois, et reliquat de fonds de route retenu.</span></div>
      <div v-if="paie" class="kpi-row">
        <div class="kpi"><div class="label">Dû aux chauffeurs</div><div class="value mono">{{ fmt(totPaie.du) }}</div><div class="sub-note">{{ libMois(moisPaie) }}</div></div>
        <div class="kpi"><div class="label">Déjà versé</div><div class="value mono" style="color:var(--green)">{{ fmt(totPaie.verse) }}</div></div>
        <div class="kpi"><div class="label">Reste à payer</div><div class="value mono" :style="{ color: totPaie.reste > 0 ? 'var(--red)' : '' }">{{ fmt(totPaie.reste) }}</div></div>
      </div>
      <div v-if="paie" class="card"><div class="tablewrap"><table>
        <thead><tr><th>Chauffeur</th><th>Camion</th><th class="num">Voyages</th><th class="num">Salaire fixe</th><th class="num">Primes</th><th class="num">Dû</th><th class="num">Versé</th><th class="num">Reste</th><th class="num">Fonds de route en main</th><th></th></tr></thead>
        <tbody>
          <tr v-for="c in paie.chauffeurs" :key="c.id" :style="c.actif ? '' : 'opacity:.6'">
            <td><b>{{ c.nom }}</b><div v-for="v in versementsDe(c.id)" :key="v.type + v.id" class="sub-note">{{ fdate(v.date) }} · {{ v.type === 'retenue' ? '💼 ' : '' }}{{ v.libelle }} · <span class="mono">{{ fmt(v.montant) }}</span></div></td>
            <td class="mono">{{ c.camion_code || '—' }}</td><td class="num">{{ c.voyages }}</td><td class="num mono">{{ fmt(c.salaire_fixe) }}</td><td class="num mono">{{ fmt(c.primes) }}</td>
            <td class="num mono"><b>{{ fmt(c.du) }}</b></td><td class="num mono" style="color:var(--green)">{{ fmt(c.verse) }}</td>
            <td class="num mono"><b :style="{ color: c.reste > 0 ? 'var(--red)' : c.reste < 0 ? 'var(--amber,#b45309)' : '' }">{{ fmt(c.reste) }}</b><div v-if="c.reste < 0" class="sub-note">trop versé</div></td>
            <td class="num mono"><span :style="{ color: c.fonds_en_main < 0 ? 'var(--red)' : '' }">{{ c.fonds_en_main ? fmt(c.fonds_en_main) : '—' }}</span>
              <div v-if="c.fonds_en_main < 0" class="sub-note" style="color:var(--red)">la caisse lui doit</div>
              <button v-if="can('caisse', 'creer') && retenuePossible(c) > 0" class="link-btn" style="display:block;margin-left:auto" @click="retenirReliquat(c)">retenir sur la paie</button></td>
            <td style="white-space:nowrap"><template v-if="can('caisse', 'creer')">
              <button class="link-btn" @click="verser(c, 'avance')">avance</button>
              <button v-if="c.reste > 0" class="btn amber small" style="margin-left:6px" @click="verser(c, 'solde')">Payer le reste</button></template></td></tr>
          <tr v-if="!paie.chauffeurs.length"><td colspan="10" class="empty-state">Aucun chauffeur sur ce mois.</td></tr>
        </tbody></table></div></div>
    </template>

    <div v-if="vue === 'tarifs'" class="card"><div class="tablewrap"><table>
      <thead><tr><th>Client</th><th>Matériau</th><th>Chantier</th><th>Facturé</th><th class="num">Prix HT</th><th></th></tr></thead>
      <tbody><tr v-for="t in tarifs" :key="t.id"><td><b>{{ t.client_nom }}</b></td><td>{{ t.materiau_libelle }}</td><td>{{ t.chantier || 'Tous ses chantiers' }}</td><td>{{ MODES_VOYAGE[t.mode] }}</td>
        <td class="num mono">{{ fmt(t.prix) }}</td><td><button v-if="can('voyages', 'modifier')" class="link-btn" @click="supprimer('/tarifs-voyage/' + t.id, 'ce tarif')">supprimer</button></td></tr>
        <tr v-if="!tarifs.length"><td colspan="6" class="empty-state">Aucun tarif négocié : le prix du matériau s'applique. Un tarif client (au voyage, au m³ ou à la tonne) est proposé automatiquement à la saisie du voyage.</td></tr></tbody></table></div></div>

    <template v-if="vue === 'gasoil' && gasoil">
      <div class="card"><div style="padding:12px 16px"><h3 style="margin:0;font-size:15px">Par camion sur la période</h3></div><div class="tablewrap"><table>
        <thead><tr><th>Camion</th><th class="num">Litres</th><th class="num">Montant</th><th class="num">Voyages</th><th class="num">Gasoil / voyage</th></tr></thead>
        <tbody><tr v-for="c in gasoil.par_camion" :key="c.id"><td><span class="mono">{{ c.code }}</span> {{ c.immatriculation }}</td><td class="num mono">{{ qte(c.litres) }}</td><td class="num mono">{{ fmt(c.montant) }}</td>
          <td class="num">{{ c.voyages }}</td><td class="num mono"><b>{{ c.par_voyage != null ? fmt(c.par_voyage) : '—' }}</b></td></tr></tbody></table></div></div>
      <div class="card"><div style="padding:12px 16px;display:flex;justify-content:space-between"><h3 style="margin:0;font-size:15px">Pleins</h3><span class="sub-note">Total {{ fmt(totalGasoil) }} Dhs</span></div><div class="tablewrap"><table>
        <thead><tr><th>Date</th><th>Camion / engin</th><th class="num">Litres</th><th class="num">Montant</th><th class="num">Km</th><th>Station</th><th></th></tr></thead>
        <tbody><tr v-for="g in gasoil.pleins" :key="g.id"><td>{{ fdate(g.date) }}</td><td>{{ g.camion_code ? g.camion_code + ' — ' + g.immatriculation : g.engin_code + ' — ' + g.engin_designation }}</td>
          <td class="num mono">{{ qte(g.litres) }}</td><td class="num mono">{{ fmt(g.montant) }}</td><td class="num">{{ g.kilometrage ? qte(g.kilometrage) : '' }}</td><td>{{ g.station || '' }} <span class="sub-note">{{ g.reference || '' }}</span></td>
          <td><button v-if="can('flotte', 'supprimer')" class="link-btn" @click="supprimer('/gasoil/' + g.id, 'ce plein')">supprimer</button></td></tr>
          <tr v-if="!gasoil.pleins.length"><td colspan="7" class="empty-state">Aucun plein sur la période.</td></tr></tbody></table></div></div>
    </template>

    <div v-if="vue === 'carrieres' && releve" class="card"><div style="padding:12px 16px;display:flex;justify-content:space-between"><h3 style="margin:0;font-size:15px">Achats aux carrières (d'après les voyages)</h3><b class="mono">{{ fmt(totalCarrieres) }} Dhs</b></div>
      <div class="tablewrap"><table><thead><tr><th>Carrière</th><th>Matériau</th><th class="num">Voyages</th><th class="num">m³</th><th class="num">Tonnes</th><th class="num">Montant estimé</th></tr></thead>
        <tbody><tr v-for="(l, k) in releve.lignes" :key="k"><td><b>{{ l.carriere || 'Sans carrière' }}</b></td><td>{{ l.materiau }}</td><td class="num">{{ l.voyages }}</td><td class="num">{{ qte(l.m3) }}</td><td class="num">{{ qte(l.tonnes) }}</td><td class="num mono">{{ fmt(l.montant) }}</td></tr>
          <tr v-if="!releve.lignes.length"><td colspan="6" class="empty-state">Aucun voyage sur la période.</td></tr></tbody></table></div>
      <div class="sub-note" style="padding:8px 16px">À comparer avec la facture de la carrière (quantités × prix d'achat du matériau ou saisi sur le bon).</div></div>

    <ImportGps v-if="importGps" @close="importGps = false" @done="charger" />
    <Modal v-if="ed" :title="(ed.id ? 'Modifier — ' : 'Nouveau — ') + TITRES[ed.table]" :on-submit="enregistrer" @close="ed = null">
      <template v-if="ed.table === 'materiaux'">
        <div class="field-row"><label>Code</label><input v-model="ed.code" required maxlength="30" placeholder="TV-0315"></div>
        <div class="field-row"><label>Libellé</label><input v-model="ed.libelle" required maxlength="200" placeholder="Tout-venant 0/31,5"></div>
        <div class="field-row"><label>Unité</label><select v-model="ed.unite"><option v-for="(l, k) in UNITES_MATERIAU" :key="k" :value="k">{{ l }}</option></select></div>
        <div class="field-row"><label>Prix de vente HT</label><input v-model="ed.prix_vente_m3" type="number" min="0" step="0.01" style="width:130px"><span class="sub-note" style="margin-left:6px">par {{ (UNITES_MATERIAU[ed.unite] || 'm³').toLowerCase() }}</span></div>
        <div v-if="couts" class="field-row"><label>Prix d'achat HT</label><input v-model="ed.prix_achat_m3" type="number" min="0" step="0.01" style="width:130px"><span class="sub-note" style="margin-left:6px">à la carrière</span></div>
        <div v-if="carrieres.length" class="field-row"><label>Carrière</label><select v-model="ed.carriere_id"><option value="">—</option><option v-for="c in carrieres" :key="c.id" :value="c.id">{{ c.nom }}</option></select></div>
        <div class="field-row"><label>TVA %</label><input v-model="ed.taux_tva" type="number" min="0" max="100" style="width:80px"></div>
        <div class="field-row"><label>Actif</label><input v-model="ed.actif" type="checkbox"></div>
      </template>
      <template v-if="ed.table === 'camions'">
        <div class="field-row"><label>Code</label><input v-model="ed.code" required maxlength="30" placeholder="CAM-01"></div>
        <div class="field-row"><label>Immatriculation</label><input v-model="ed.immatriculation" required maxlength="30"></div>
        <div class="field-row"><label>Lien de suivi GPS</label><input v-model="ed.lien_gps" type="url" placeholder="https://… (lien de partage Allo GPS, facultatif)"></div>
        <div class="field-row"><label>Marque</label><input v-model="ed.marque" maxlength="60"></div>
        <div class="field-row"><label>Capacité (m³)</label><input v-model="ed.capacite_m3" type="number" min="0" step="0.5" style="width:110px"></div>
        <div class="field-row"><label>Charge utile (t)</label><input v-model="ed.capacite_t" type="number" min="0" step="0.5" style="width:110px"></div>
        <div class="field-row"><label>Téléphone du camion</label><input v-model="ed.telephone" type="tel" inputmode="tel" maxlength="40" placeholder="Ligne professionnelle (reste au camion)"></div>
        <div class="field-row"><label>Chauffeur</label><select v-model="ed.chauffeur_id"><option value="">— Aucun</option>
          <option v-for="c in chauffeurs.filter((x) => x.actif)" :key="c.id" :value="c.id">{{ c.nom }}{{ c.camion_id && c.camion_id !== ed.id ? ' (conduit ' + c.camion_code + ')' : '' }}</option></select></div>
        <div v-if="ed.chauffeur_id && chauffeurs.find((x) => x.id === ed.chauffeur_id)?.camion_id && chauffeurs.find((x) => x.id === ed.chauffeur_id).camion_id !== ed.id" class="sub-note" style="padding:2px 0 6px">
          Un chauffeur ne conduit qu'un camion : il sera retiré du camion {{ chauffeurs.find((x) => x.id === ed.chauffeur_id).camion_code }}.</div>
        <div class="field-row"><label>Sous-traitant</label><input v-model="ed.sous_traitant" maxlength="120" placeholder="vide si le camion est à la société"></div>
        <div v-if="ed.sous_traitant && couts" class="field-row"><label>Prix payé / voyage</label><input v-model="ed.cout_voyage_st" type="number" min="0" step="0.01" style="width:130px"></div>
        <div class="field-row"><label>Actif</label><input v-model="ed.actif" type="checkbox"></div>
      </template>
      <template v-if="ed.table === 'chauffeurs'">
        <div class="field-row"><label>Nom</label><input v-model="ed.nom" required maxlength="120"></div>
        <div class="field-row"><label>Camion attribué</label><select v-model="ed.camion_id"><option value="">— Aucun</option>
          <option v-for="k in camions.filter((x) => x.actif && !x.sous_traitant)" :key="k.id" :value="k.id">{{ k.code }} · {{ k.immatriculation }}{{ k.chauffeur_id && k.chauffeur_id !== ed.id ? ' (conduit par ' + k.chauffeur_nom + ')' : '' }}</option></select></div>
        <div class="sub-note" style="padding:2px 0 6px">Le numéro professionnel est celui du camion<template v-if="ed.camion_id && camions.find((k) => k.id === ed.camion_id)?.telephone"> : <b>{{ camions.find((k) => k.id === ed.camion_id).telephone }}</b></template>. Si le chauffeur part, le numéro reste au camion.</div>
        <div class="field-row"><label>Téléphone personnel</label><input v-model="ed.telephone" type="tel" inputmode="tel" maxlength="40" placeholder="facultatif"></div>
        <div class="field-row"><label>CIN</label><input v-model="ed.cin" maxlength="20"></div>
        <div class="field-row"><label>Permis</label><input v-model="ed.permis" maxlength="40"></div>
        <div v-if="couts" class="field-row"><label>Salaire fixe mensuel (Dhs)</label><input v-model="ed.salaire_fixe" type="number" min="0" step="0.01" style="width:120px"></div>
        <div class="field-row"><label>Prime par voyage (Dhs)</label><input v-model="ed.prime_voyage" type="number" min="0" step="0.01" style="width:120px"></div>
        <div class="sub-note" style="padding:4px 0">Chaque voyage livré par ce chauffeur lui rapporte la prime ; le total du mois s'affiche dans la liste (salaire fixe + primes).</div>
        <div v-if="can('flotte', 'modifier')" class="field-row" style="display:block"><label>Pièce d'identité (photo)</label>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:6px">
            <div v-for="f in ['recto', 'verso']" :key="f" class="piece-cin">
              <img v-if="urlPiece(f)" :src="urlPiece(f)" :alt="'Pièce d\'identité — ' + f">
              <div v-else class="piece-vide">{{ f === 'recto' ? 'Recto' : 'Verso' }}</div>
              <div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap">
                <label class="btn ghost small">{{ urlPiece(f) ? 'Changer' : 'Ajouter le ' + f }}<input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" hidden @change="choisirPiece($event, f)"></label>
                <button v-if="urlPiece(f)" type="button" class="btn ghost small" @click="retirerPiece(f)">Retirer</button></div></div></div>
          <div class="sub-note" style="margin-top:4px">CIN ou permis : prenez la photo avec le téléphone ou choisissez une image. Visible seulement par les gestionnaires de la flotte.</div></div>
        <div class="field-row"><label>Actif</label><input v-model="ed.actif" type="checkbox"></div>
      </template>
      <template v-if="ed.table === 'tarifs'">
        <div class="field-row"><label>Client</label><select v-model="ed.client_id" required><option value="">— Choisir —</option><option v-for="c in clients" :key="c.id" :value="c.id">{{ c.nom }}</option></select></div>
        <div class="field-row"><label>Matériau</label><select v-model="ed.materiau_id" required><option value="">— Choisir —</option><option v-for="m in materiaux.filter((x) => x.actif)" :key="m.id" :value="m.id">{{ m.libelle }}</option></select></div>
        <div class="field-row"><label>Chantier</label><input v-model="ed.chantier" maxlength="200" placeholder="vide : tous ses chantiers"></div>
        <div class="field-row"><label>Facturé</label><select v-model="ed.mode"><option v-for="(l, k) in MODES_VOYAGE" :key="k" :value="k">{{ l }}</option></select></div>
        <div class="field-row"><label>Prix HT</label><input v-model="ed.prix" type="number" min="0" step="0.01" required style="width:130px"></div>
      </template>
      <template v-if="ed.table === 'gasoil'">
        <div class="field-row"><label>Camion</label><select v-model="ed.camion_id"><option value="">—</option><option v-for="c in camions.filter((x) => x.actif && !x.sous_traitant)" :key="c.id" :value="c.id">{{ c.code }} — {{ c.immatriculation }}</option></select></div>
        <div v-if="!ed.camion_id" class="field-row"><label>ou engin</label><select v-model="ed.engin_id"><option value="">—</option><option v-for="e in engins" :key="e.id" :value="e.id">{{ e.code }} — {{ e.designation }}</option></select></div>
        <div class="field-row"><label>Date</label><input v-model="ed.date" type="date" required></div>
        <div class="field-row"><label>Litres</label><input v-model="ed.litres" type="number" min="0.1" step="0.1" required style="width:110px"></div>
        <div class="field-row"><label>Montant (Dhs)</label><input v-model="ed.montant" type="number" min="0" step="0.01" required style="width:130px"></div>
        <div class="field-row"><label>Kilométrage</label><input v-model="ed.kilometrage" type="number" min="0" style="width:130px"></div>
        <div class="field-row"><label>Station</label><input v-model="ed.station" maxlength="120"></div>
        <div class="field-row"><label>N° de bon</label><input v-model="ed.reference" maxlength="60"></div>
      </template>
    </Modal>
    <Modal v-if="versement" :title="'Versement à ' + versement.chauffeur.nom" :on-submit="enregistrerVersement" @close="versement = null">
      <div class="field-row"><label>Mois de paie</label><input v-model="versement.paie_mois" type="month" required></div>
      <div class="field-row"><label>Libellé</label><input v-model="versement.libelle" required maxlength="200"></div>
      <div class="field-row"><label>Date</label><input v-model="versement.date_ecriture" type="date" required></div>
      <div class="field-row"><label>Montant (Dhs)</label><input v-model="versement.montant" type="number" :min="versement.retenir || versement.rembourser ? 0 : 0.01" step="0.01" required style="width:150px"></div>
      <div class="field-row"><label>Mode</label><select v-model="versement.mode"><option value="especes">Espèces</option><option value="virement">Virement</option><option value="cheque">Chèque</option></select></div>
      <div class="field-row"><label>Remarque</label><input v-model="versement.remarque" maxlength="500"></div>
      <label v-if="versement.type === 'solde' && versement.retenue > 0" class="field-row" style="display:flex;gap:8px;align-items:center;cursor:pointer"><input v-model="versement.retenir" type="checkbox" style="width:auto">
        <span>Déduire d'abord le reliquat de ses fonds de route : <b class="mono">{{ fmt(versement.retenue) }}</b> Dhs <span class="sub-note">(il le garde, compté comme versé)</span></span></label>
      <label v-if="versement.type === 'solde' && versement.chauffeur.fonds_en_main < 0" class="field-row" style="display:flex;gap:8px;align-items:center;cursor:pointer"><input v-model="versement.rembourser" type="checkbox" style="width:auto">
        <span>Lui rembourser aussi ce que la caisse lui doit sur ses fonds de route : <b class="mono">{{ fmt(-versement.chauffeur.fonds_en_main) }}</b> Dhs</span></label>
      <div class="sub-note" style="padding:6px 0">Reste à payer avant ce versement : <b>{{ fmt(versement.chauffeur.reste) }}</b>. La dépense est enregistrée au registre de caisse (catégorie « Salaires et avances chauffeurs »).</div>
    </Modal>
  </div>
</template>

<style scoped>.gps-alerte { color: #B42318; font-weight: 600; }</style>

<style scoped>
.piece-cin img, .piece-vide { width: 100%; height: 130px; object-fit: contain; border-radius: 8px; border: 1px solid var(--hairline, #ddd); background: var(--paper, #f6f6f6); display: flex; align-items: center; justify-content: center; color: var(--ink-soft, #777); font-size: 12px; }
</style>
