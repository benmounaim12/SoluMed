<script setup>
import BoutonGps from '../components/BoutonGps.vue';
// Voyages de tout-venant : saisie rapide des bons de livraison, journée et mois, facture mensuelle par client, marges.
import { ref, reactive, computed, watch, onMounted } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import Modal from '../components/Modal.vue';
import NouveauMateriau from '../components/NouveauMateriau.vue';
import Icone from '../components/Icone.vue';
import { api, qs } from '../api.js';
import { can, notify, confirmDialog, refresh, state } from '../store.js';
import { fmt, qte, fdate, today, downloadCSV, MODES_VOYAGE, UNITE_VOYAGE, uniteVoyage, UNITE_COURTE, STATUTS_VOYAGE, pillVoyage } from '../utils.js';

const router = useRouter(), route = useRoute();
const debutMois = () => today().slice(0, 8) + '01';
const f = reactive({ du: today(), au: today(), client: '', camion: '', statut: '', q: '', a_facturer: false });
const PERIODES = [['jour', 'Aujourd\'hui'], ['hier', 'Hier'], ['mois', 'Ce mois'], ['mois_prec', 'Mois dernier']];
function periode(k) {
  const d = new Date(), iso = (x) => x.toISOString().slice(0, 10);
  if (k === 'jour') { f.du = f.au = today(); }
  if (k === 'hier') { d.setDate(d.getDate() - 1); f.du = f.au = iso(d); }
  if (k === 'mois') { f.du = debutMois(); f.au = today(); }
  if (k === 'mois_prec') { const a = new Date(d.getFullYear(), d.getMonth() - 1, 1), b = new Date(d.getFullYear(), d.getMonth(), 0);
    f.du = `${a.getFullYear()}-${String(a.getMonth() + 1).padStart(2, '0')}-01`; f.au = `${b.getFullYear()}-${String(b.getMonth() + 1).padStart(2, '0')}-${String(b.getDate()).padStart(2, '0')}`; }
}
const data = ref(null), erreur = ref('');
const clients = ref([]), materiaux = ref([]), camions = ref([]), chauffeurs = ref([]), carrieres = ref([]);
const couts = computed(() => can('prix_achat', 'voir'));
let t = null;
async function charger() {
  try { data.value = await api.get('/voyages' + qs({ du: f.a_facturer ? '' : f.du, au: f.a_facturer ? '' : f.au, client: f.client, camion: f.camion, statut: f.statut, q: f.q, a_facturer: f.a_facturer ? 1 : '' })); erreur.value = ''; }
  catch (e) { erreur.value = e.message; }
}
watch(() => [f.du, f.au, f.client, f.camion, f.statut, f.a_facturer, state.version], charger);
watch(() => f.q, () => { clearTimeout(t); t = setTimeout(charger, 250); });
onMounted(async () => {
  const [cl, m, ca, ch] = await Promise.all([api.get('/clients').catch(() => []), api.get('/materiaux'), api.get('/camions'), api.get('/chauffeurs')]);
  clients.value = cl.filter((c) => c.type !== 'comptoir'); materiaux.value = m; camions.value = ca; chauffeurs.value = ch;
  if (can('fournisseurs', 'voir')) carrieres.value = await api.get('/fournisseurs').catch(() => []);
  // Depuis la fiche client : voyages de ce client (ce mois), ou nouveau voyage pour lui
  if (route.query.camion && camions.value.some((c) => c.id === route.query.camion)) { f.camion = route.query.camion; router.replace({ query: {} }); }
  if (route.query.client && clients.value.some((c) => c.id === route.query.client)) {
    f.client = route.query.client; f.du = debutMois(); f.au = today();
    if (route.query.nouveau && can('voyages', 'creer')) { ouvrir(); v.value.client_id = route.query.client; proposer(); }
    router.replace({ query: {} });
  }
  // Depuis la fiche client : modifier un voyage précis
  if (route.query.voyage) {
    const x = await api.get('/voyages/' + route.query.voyage).catch(() => null);
    if (x) { f.du = f.au = x.date; if (!x.document_id && x.statut !== 'annule' && can('voyages', 'modifier')) ouvrir(x); }
    router.replace({ query: {} });
  }
  charger();
});
const chantiers = computed(() => [...new Set((data.value?.voyages || []).map((v) => v.chantier).filter(Boolean))]);

// ---- saisie d'un bon (ou d'une série de voyages identiques)
const VIDE = () => ({ date: today(), heure: new Date().toTimeString().slice(0, 5), client_id: '', chantier: '', materiau_id: materiaux.value[0]?.id || '', camion_id: '', chauffeur_id: '',
  carriere_id: '', mode: '', quantite: '', volume_m3: '', poids_t: '', prix_unitaire: '', bon_carriere: '', signe_par: '', notes: '', nombre: 1, statut: 'livre',
  achat_montant: '', achat_paye_par: 'chauffeur' });
const v = ref(null), propose = ref(null);
const ouvrir = (x = null) => {
  v.value = x ? { ...x, nombre: 1, achat_montant: x.cout_saisi ? Number(x.cout_materiau) : '', achat_paye_par: x.achat_paye_par || '' } : VIDE();
  propose.value = null; if (!x) proposer();
};
// Qui a payé la carrière pour ce voyage
const PAYE_PAR = { chauffeur: '💼 Le chauffeur (fonds de route)', caisse: 'La caisse', credit: 'À crédit (facture carrière)', '': 'Non suivi' };
async function proposer() {
  if (!v.value?.client_id || !v.value?.materiau_id) { propose.value = null; return; }
  propose.value = await api.get('/voyages/prix' + qs({ client: v.value.client_id, materiau: v.value.materiau_id, chantier: v.value.chantier, mode: v.value.mode })).catch(() => null);
  if (propose.value?.prix != null && !v.value.id) { v.value.prix_unitaire = propose.value.prix; if (!v.value.mode) v.value.mode = propose.value.mode; }
}
watch(() => [v.value?.client_id, v.value?.materiau_id, v.value?.chantier], () => { if (v.value && !v.value.id) { v.value.mode = ''; proposer(); } });
watch(() => v.value?.camion_id, (id) => { const c = camions.value.find((x) => x.id === id); if (c && v.value && !v.value.id) v.value.chauffeur_id = c.chauffeur_id || ''; });
const camionChoisi = computed(() => camions.value.find((x) => x.id === v.value?.camion_id));
// Matériau choisi : son unité ; « à l'unité » seulement pour un matériau qui n'est ni au m³ ni à la tonne
const matChoisi = computed(() => materiaux.value.find((m) => m.id === v.value?.materiau_id));
const modeEffectif = computed(() => v.value?.mode || propose.value?.mode || 'm3');
const modesPossibles = computed(() => Object.entries(MODES_VOYAGE).filter(([k]) => (k === 'unite' ? matChoisi.value && !['m3', 'tonne'].includes(matChoisi.value.unite) : !(k !== 'voyage' && matChoisi.value && !['m3', 'tonne'].includes(matChoisi.value.unite)))));
const uniteSaisie = computed(() => uniteVoyage({ mode: modeEffectif.value, materiau_unite: matChoisi.value?.unite }));
// « + Nouveau matériau » dans la liste : création rapide, puis il est choisi
const nouveauMat = ref(false);
let matAvant = '';
watch(() => v.value?.materiau_id, (id, avant) => { if (id === '__nouveau') { matAvant = avant || ''; v.value.materiau_id = matAvant; nouveauMat.value = true; } });
function materiauCree(m) { materiaux.value = [...materiaux.value, m].sort((a, b) => a.libelle.localeCompare(b.libelle, 'fr')); nouveauMat.value = false; if (v.value) v.value.materiau_id = m.id; }
// Mêmes règles que le serveur : quantité facturée (volume au m³, poids à la tonne, sinon quantité saisie)
const qteFacturee = computed(() => {
  const x = v.value; if (!x) return 0; const md = modeEffectif.value, n = (y) => (y === '' || y == null ? null : Number(y));
  return (md === 'm3' ? n(x.volume_m3) ?? n(x.quantite) ?? n(camionChoisi.value?.capacite_m3) : md === 'tonne' ? n(x.poids_t) ?? n(x.quantite) : md === 'voyage' ? n(x.quantite) ?? 1 : n(x.quantite)) || 0;
});
const montant = computed(() => {
  const x = v.value; if (!x) return 0;
  return Math.round(qteFacturee.value * Number(x.prix_unitaire || 0) * 100) / 100 * (x.id ? 1 : Number(x.nombre || 1));
});
// Détail de la marge d'un voyage (comptes qui voient les coûts) : coût carrière = quantité achetée × prix d'achat du matériau
const detailMarge = computed(() => {
  const x = v.value, m = matChoisi.value; if (!x || !m || !couts.value) return null;
  const n = (y) => (y === '' || y == null ? null : Number(y)), md = modeEffectif.value, cam = camionChoisi.value;
  let qa = 0, base = '';
  if (!['m3', 'tonne'].includes(m.unite)) { qa = md === 'unite' ? qteFacturee.value : 0; base = 'quantité livrée'; }
  else if (m.unite === 'tonne') { qa = n(x.poids_t) ?? (md === 'tonne' ? qteFacturee.value : n(cam?.capacite_t) ?? 0); base = n(x.poids_t) != null ? 'poids pesé' : md === 'tonne' ? 'quantité facturée' : 'capacité du camion'; }
  else { qa = n(x.volume_m3) ?? (md === 'm3' ? qteFacturee.value : n(cam?.capacite_m3) ?? 0); base = n(x.volume_m3) != null ? 'volume saisi' : md === 'm3' ? 'quantité facturée' : 'capacité du camion'; }
  const pa = Number(m.prix_achat_m3 || 0), saisi = x.achat_montant !== '' && x.achat_montant != null;
  const cout = saisi ? Number(x.achat_montant) : Math.round(qa * pa * 100) / 100;
  const ch = chauffeurs.value.find((c) => c.id === (x.chauffeur_id || cam?.chauffeur_id));
  const prime = cam?.sous_traitant ? 0 : Number(ch?.prime_voyage || 0), st = cam?.sous_traitant ? Number(cam.cout_voyage_st || 0) : 0;
  const ca = Math.round(qteFacturee.value * Number(x.prix_unitaire || 0) * 100) / 100;
  return { qa, base, pa, cout, saisi, prime, st, ca, marge: Math.round((ca - cout - prime - st) * 100) / 100, sansPrix: !pa && !saisi, unite: m.unite === 'tonne' ? 't' : m.unite === 'm3' ? 'm³' : uniteSaisie.value };
});
async function enregistrer() {
  // Les montants et coûts sont toujours recalculés par le serveur : on ne renvoie pas ceux de l'ancienne version du voyage
  const { cout_materiau, prime_chauffeur, cout_transport_st, marge_ht, montant_ht, ...x } = v.value; void cout_materiau; void prime_chauffeur; void cout_transport_st; void marge_ht; void montant_ht;
  if (!['unite', 'voyage'].includes(modeEffectif.value)) delete x.quantite;
  if (x.id) await api.put('/voyages/' + x.id, x);
  else if (Number(x.nombre) > 1) { await api.post('/voyages/serie', x); notify(`${x.nombre} voyages enregistrés.`); }
  else { const r = await api.post('/voyages', x); notify(`BL ${r.numero} enregistré.`); }
  refresh();
}
async function annuler(x) {
  if (!(await confirmDialog(`Annuler le BL ${x.numero} ?`, 'Annuler le BL'))) return;
  try { await api.post(`/voyages/${x.id}/annuler`, {}); refresh(); } catch (e) { notify(e.message); }
}
const bon = (x, prix = false) => window.open(`/api/voyages/${x.id}/pdf${prix ? '?prix=1' : ''}`, '_blank');

// ---- facture mensuelle
const fm = ref(null);
const ouvrirFacture = () => { const d = new Date(); const a = new Date(d.getFullYear(), d.getMonth() - (d.getDate() < 10 ? 1 : 0), 1), b = new Date(a.getFullYear(), a.getMonth() + 1, 0);
  const iso = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  fm.value = { client_id: f.client || '', du: iso(a), au: iso(b), reference_client: '' }; };
const apercu = computed(() => (fm.value?.client_id ? (data.value?.voyages || []) : []));
async function facturer() { const r = await api.post('/voyages/facturer', fm.value); refresh(); notify('Facture préparée en brouillon (série FV à la validation).'); router.push('/ventes/' + r.document_id); }
const releve = () => window.open('/api/voyages-recap/pdf' + qs({ client: f.client, du: f.du, au: f.au }), '_blank');

const exporter = () => downloadCSV(`voyages-${f.du}-${f.au}.csv`, [['Bon', 'Date', 'Heure', 'Client', 'Chantier', 'Matériau', 'Camion', 'Chauffeur', 'Mode', 'Quantité', 'm³', 'Tonnes', 'P.U. HT', 'Total HT',
  ...(couts.value ? ['Coût matériau', 'Prime', 'Sous-traitance', 'Marge HT'] : []), 'Statut', 'Facture'],
  ...(data.value?.voyages || []).map((x) => [x.numero, x.date, x.heure, x.client_nom, x.chantier, x.materiau_libelle, x.camion_immat, x.chauffeur_nom, MODES_VOYAGE[x.mode], x.quantite, x.volume_m3, x.poids_t,
    x.prix_unitaire, x.montant_ht, ...(couts.value ? [x.cout_materiau, x.prime_chauffeur, x.cout_transport_st, x.marge_ht] : []), STATUTS_VOYAGE[x.statut], x.facture_numero])]);
</script>
<template>
  <div class="page active">
    <div class="page-head">
      <div><h1>Voyages de tout-venant</h1><div class="sub">BL : camion, chauffeur, matériau, quantité. Facture mensuelle récapitulative par client.</div></div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        <BoutonGps />
        <button v-if="can('voyages', 'exporter')" class="btn ghost" @click="exporter">Exporter</button>
        <button v-if="can('voyages', 'valider') && can('ventes', 'creer')" class="btn ghost" @click="ouvrirFacture">Facture mensuelle</button>
        <button v-if="can('voyages', 'creer')" class="btn amber" @click="ouvrir()"><Icone nom="plus" :taille="17" /> Nouveau voyage</button>
      </div>
    </div>

    <div class="bascules no-print" role="tablist">
      <button v-for="[k, l] in PERIODES" :key="k" type="button" class="bascule" @click="f.a_facturer = false; periode(k)">{{ l }}</button>
      <button type="button" class="bascule" :class="{ on: f.a_facturer }" @click="f.a_facturer = !f.a_facturer">À facturer</button>
    </div>
    <div class="card" style="padding:12px 16px;display:flex;gap:10px;flex-wrap:wrap;align-items:center">
      <template v-if="!f.a_facturer"><label class="sub-note">Du <input v-model="f.du" type="date"></label><label class="sub-note">au <input v-model="f.au" type="date"></label></template>
      <select v-model="f.client" aria-label="Client"><option value="">Tous les clients</option><option v-for="c in clients" :key="c.id" :value="c.id">{{ c.nom }}</option></select>
      <select v-model="f.camion" aria-label="Camion"><option value="">Tous les camions</option><option v-for="c in camions" :key="c.id" :value="c.id">{{ c.code }} — {{ c.immatriculation }}</option></select>
      <select v-model="f.statut" aria-label="Statut"><option value="">Tous statuts</option><option v-for="(l, k) in STATUTS_VOYAGE" :key="k" :value="k">{{ l }}</option></select>
      <input v-model="f.q" placeholder="N° de BL, chantier, immatriculation" style="flex:1;min-width:200px;padding:8px 10px">
      <button v-if="f.client && !f.a_facturer" class="btn ghost small" @click="releve">Relevé PDF</button>
    </div>

    <div v-if="data" class="kpi-row">
      <div class="kpi"><div class="label">Voyages</div><div class="value">{{ data.resume.nb }}</div><div class="sub-note">{{ qte(data.resume.m3) }} m³ · {{ qte(data.resume.tonnes) }} t</div></div>
      <div class="kpi"><div class="label">Chiffre d'affaires HT</div><div class="value mono">{{ fmt(data.resume.ca_ht) }}</div></div>
      <template v-if="couts">
        <div class="kpi"><div class="label">Coûts</div><div class="value mono">{{ fmt(data.resume.cout_materiau + data.resume.primes + data.resume.sous_traitance) }}</div>
          <div class="sub-note">carrière {{ fmt(data.resume.cout_materiau) }} · primes {{ fmt(data.resume.primes) }} · sous-traitance {{ fmt(data.resume.sous_traitance) }}</div></div>
        <div class="kpi"><div class="label">Marge HT</div><div class="value mono" :style="{ color: data.resume.marge_ht < 0 ? 'var(--red)' : 'var(--green)' }">{{ fmt(data.resume.marge_ht) }}</div>
          <div class="sub-note">hors gasoil (voir Flotte)</div></div>
      </template>
    </div>
    <div v-if="erreur" class="inline-error">{{ erreur }}</div>

    <div class="card"><div class="tablewrap"><table>
      <thead><tr><th>BL</th><th>Date</th><th>Client / chantier</th><th>Matériau</th><th>Camion / chauffeur</th><th class="num">Quantité</th><th class="num">Total HT</th><th>Statut</th><th></th></tr></thead>
      <tbody>
        <tr v-for="x in data?.voyages || []" :key="x.id" :style="x.statut === 'annule' ? 'opacity:.5' : ''">
          <td class="mono"><b>{{ x.numero }}</b><div v-if="x.bon_carriere" class="sub-note">carrière n° {{ x.bon_carriere }}</div></td>
          <td>{{ fdate(x.date) }}<div class="sub-note">{{ x.heure ? String(x.heure).slice(0, 5) : '' }}</div></td>
          <td>{{ x.client_nom }}<div class="sub-note">{{ x.chantier || '—' }}</div></td>
          <td>{{ x.materiau_libelle }}</td>
          <td><span class="mono">{{ x.camion_immat || '—' }}</span><div class="sub-note">{{ x.chauffeur_nom || '' }}</div></td>
          <td class="num mono">{{ qte(x.quantite) }} {{ uniteVoyage(x) }}<div class="sub-note">{{ fmt(x.prix_unitaire) }} / {{ uniteVoyage(x) }}</div></td>
          <td class="num mono"><b>{{ fmt(x.montant_ht) }}</b></td>
          <td><span class="pill" :class="pillVoyage[x.statut]">{{ STATUTS_VOYAGE[x.statut] }}</span>
            <div v-if="x.document_id" class="sub-note"><router-link :to="'/ventes/' + x.document_id" class="mono">{{ x.facture_numero || 'facture brouillon' }}</router-link></div></td>
          <td style="white-space:nowrap">
            <button class="link-btn" title="BL à faire signer au chantier" @click="bon(x)">BL</button>
            <template v-if="!x.document_id && x.statut !== 'annule'">
              <button v-if="can('voyages', 'modifier')" class="link-btn" style="margin-left:6px" @click="ouvrir(x)">modifier</button>
              <button v-if="can('voyages', 'modifier')" class="link-btn" style="margin-left:6px" @click="annuler(x)">annuler</button></template>
          </td>
        </tr>
        <tr v-if="data && !data.voyages.length"><td colspan="9" class="empty-state">Aucun voyage sur la période.</td></tr>
      </tbody>
    </table></div></div>

    <Modal v-if="v" wide :title="v.id ? 'Modifier le BL ' + v.numero : 'Nouveau voyage'" :submit-label="v.id ? 'Enregistrer' : Number(v.nombre) > 1 ? `Enregistrer ${v.nombre} voyages` : 'Enregistrer le bon'" :on-submit="enregistrer" @close="v = null">
      <div class="grid2">
        <div class="field-row"><label>Date</label><input v-model="v.date" type="date" required><input v-model="v.heure" type="time" style="width:110px;margin-left:6px" aria-label="Heure"></div>
        <div class="field-row"><label>Client *</label><select v-model="v.client_id" required><option value="">— Choisir —</option><option v-for="c in clients" :key="c.id" :value="c.id">{{ c.nom }}</option></select></div>
        <div class="field-row"><label>Chantier</label><input v-model="v.chantier" list="chantiers-voyage" placeholder="Lieu de livraison"></div>
        <div class="field-row"><label>Matériau *</label><select v-model="v.materiau_id" required><option v-for="m in materiaux" :key="m.id" :value="m.id">{{ m.libelle }}{{ ['m3', 'tonne'].includes(m.unite) ? '' : ' (' + UNITE_COURTE[m.unite] + ')' }}</option>
          <option v-if="can('flotte', 'creer')" value="__nouveau">+ Nouveau matériau…</option></select></div>
        <div class="field-row"><label>Camion</label><select v-model="v.camion_id"><option value="">—</option>
          <option v-for="c in camions" :key="c.id" :value="c.id">{{ c.code }} — {{ c.immatriculation }}{{ c.capacite_m3 ? ` (${qte(c.capacite_m3)} m³)` : '' }}{{ c.sous_traitant ? ' · ' + c.sous_traitant : '' }}{{ c.en_location ? ' · en location' : '' }}</option></select></div>
        <div v-if="camionChoisi?.en_location" class="field-row"><label></label><span class="sub-note" style="color:#B42318">Ce camion est actuellement en location ({{ camionChoisi.engin_code }}).</span></div>
        <div class="field-row"><label>Chauffeur</label><select v-model="v.chauffeur_id"><option value="">—</option><option v-for="c in chauffeurs" :key="c.id" :value="c.id">{{ c.nom }}</option></select></div>
        <div v-if="carrieres.length" class="field-row"><label>Carrière</label><select v-model="v.carriere_id"><option value="">Celle du matériau</option><option v-for="c in carrieres" :key="c.id" :value="c.id">{{ c.nom }}</option></select></div>
        <div class="field-row"><label>N° bon carrière</label><input v-model="v.bon_carriere" maxlength="60" placeholder="bon de chargement / pesée"></div>
        <template v-if="couts">
          <div class="field-row"><label>Payé à la carrière (Dhs)</label><input v-model="v.achat_montant" type="number" min="0" step="0.01" style="width:140px"
            :placeholder="detailMarge && !detailMarge.saisi && detailMarge.cout ? 'estimé ' + fmt(detailMarge.cout) : 'montant du bon'"></div>
          <div class="field-row"><label>Payé par</label>
            <select v-model="v.achat_paye_par"><option v-for="(l, k) in PAYE_PAR" :key="k" :value="k" :disabled="k === 'chauffeur' && camionChoisi?.sous_traitant">{{ l }}</option></select></div>
        </template>
      </div>
      <h3 style="font-size:14px;margin:12px 0 4px">Quantité et prix</h3>
      <div class="grid2">
        <div class="field-row"><label>Facturé</label><select v-model="v.mode" @change="proposer"><option value="">{{ propose ? MODES_VOYAGE[propose.mode] + ' (proposé)' : '—' }}</option><option v-for="[k, l] in modesPossibles" :key="k" :value="k">{{ l }}</option></select></div>
        <div class="field-row"><label>Prix HT</label><input v-model="v.prix_unitaire" type="number" min="0" step="0.01" style="width:120px" required>
          <span class="sub-note" style="margin-left:6px">/ {{ uniteSaisie }}{{ propose?.source ? ' · ' + propose.source : '' }}</span></div>
        <div v-if="modeEffectif === 'unite'" class="field-row"><label>Quantité livrée</label><input v-model="v.quantite" type="number" min="0.01" step="0.01" style="width:110px" required><span class="sub-note" style="margin-left:6px">{{ uniteSaisie }}</span></div>
        <div class="field-row"><label>Volume (m³)</label><input v-model="v.volume_m3" type="number" min="0" step="0.5" style="width:110px" :placeholder="camionChoisi?.capacite_m3 ? qte(camionChoisi.capacite_m3) : ''"></div>
        <div class="field-row"><label>Poids (t)</label><input v-model="v.poids_t" type="number" min="0" step="0.01" style="width:110px" :required="(v.mode || propose?.mode) === 'tonne'"><span class="sub-note" style="margin-left:6px">bon de pesée</span></div>
        <div class="field-row"><label>Réceptionnaire</label><input v-model="v.signe_par" maxlength="120" placeholder="nom de la personne au chantier"></div>
        <div v-if="!v.id" class="field-row"><label>Nombre de voyages</label><input v-model="v.nombre" type="number" min="1" max="50" style="width:80px"><span class="sub-note" style="margin-left:6px">identiques (même camion, même chantier)</span></div>
      </div>
      <div class="field-row"><label>Notes</label><input v-model="v.notes" maxlength="1000"></div>
      <div style="text-align:right;margin-top:8px;font-size:15px">Total HT : <b class="mono">{{ fmt(montant) }} Dhs</b></div>
      <div v-if="detailMarge" class="info-box" style="margin-top:8px;font-size:12.5px">
        <b>Marge estimée par voyage : <span class="mono" :style="{ color: detailMarge.marge < 0 ? 'var(--red)' : 'var(--green)' }">{{ fmt(detailMarge.marge) }}</span></b> =
        vente {{ fmt(detailMarge.ca) }} − achat carrière
        <span v-if="detailMarge.saisi" class="mono">{{ fmt(detailMarge.cout) }}</span><span v-if="detailMarge.saisi" class="sub-note"> (payé, saisi sur le BL)</span>
        <template v-else><span class="mono">{{ qte(detailMarge.qa) }} {{ detailMarge.unite }} × {{ fmt(detailMarge.pa) }} = {{ fmt(detailMarge.cout) }}</span> <span class="sub-note">(estimé · {{ detailMarge.base }})</span></template>
        <template v-if="detailMarge.prime"> − prime chauffeur {{ fmt(detailMarge.prime) }}</template><template v-if="detailMarge.st"> − sous-traitance {{ fmt(detailMarge.st) }}</template>
        <div v-if="detailMarge.sansPrix" style="color:var(--red)">Indiquez le montant payé à la carrière : sans lui (ni prix d'achat du matériau), l'achat compte 0 et la marge est fausse.</div>
        <div v-else-if="!detailMarge.saisi && detailMarge.base === 'capacité du camion'" class="sub-note">Sans volume ou poids saisi, le coût carrière suppose un camion plein : saisissez le volume (ou le poids) réel pour une marge juste.</div>
      </div>
      <datalist id="chantiers-voyage"><option v-for="c in chantiers" :key="c" :value="c" /></datalist>
    </Modal>

    <NouveauMateriau v-if="nouveauMat" @close="nouveauMat = false" @cree="materiauCree" />
    <Modal v-if="fm" title="Facture mensuelle récapitulative" submit-label="Préparer la facture" :on-submit="facturer" @close="fm = null">
      <p class="sub-note">Tous les voyages livrés et pas encore facturés du client sur la période sont regroupés : une ligne par matériau, chantier et prix. Le relevé détaillé des BL s'imprime en annexe.</p>
      <div class="field-row"><label>Client</label><select v-model="fm.client_id" required><option value="">— Choisir —</option><option v-for="c in clients" :key="c.id" :value="c.id">{{ c.nom }}</option></select></div>
      <div class="field-row"><label>Du</label><input v-model="fm.du" type="date" required></div>
      <div class="field-row"><label>Au</label><input v-model="fm.au" type="date" required></div>
      <div class="field-row"><label>Référence client</label><input v-model="fm.reference_client" maxlength="80" placeholder="bon de commande, marché…"></div>
    </Modal>
  </div>
</template>
