<script setup>
// Fiche client : coordonnées, solde, et tout ce qui le concerne — voyages (livrés, à facturer, facturés), factures et devis,
// règlements, locations d'engins. Chaque bloc ne s'affiche que si le compte a le droit de le voir.
import { ref, computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, qs } from '../api.js';
import Modal from '../components/Modal.vue';
import { can, notify } from '../store.js';
import { fmt, qte, fdate, today, UNITE_VOYAGE, uniteVoyage, STATUTS_VOYAGE, pillVoyage, TYPES_VENTE, STATUTS, STATUT_REGLEMENT, STATUTS_CONTRAT, pillContrat } from '../utils.js';

const route = useRoute(), router = useRouter();
const TYPES = { professionnel: 'Professionnel', particulier: 'Particulier', comptoir: 'Comptoir' };
const client = ref(null), voyages = ref(null), documents = ref(null), reglements = ref(null), contrats = ref(null);
const onglet = ref('voyages');
// Période des voyages : ce mois par défaut ; « à facturer » montre tous les voyages livrés pas encore facturés
const periode = ref('mois'), du = ref(''), au = ref('');
function bornes(p) {
  const d = new Date(), y = d.getFullYear(), m = d.getMonth(), iso = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  if (p === 'mois') return [iso(new Date(y, m, 1)), today()];
  if (p === 'mois_prec') return [iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0))];
  if (p === 'annee') return [`${y}-01-01`, today()];
  return ['', ''];
}
watch(periode, (p) => { if (p !== 'perso') [du.value, au.value] = bornes(p); }, { immediate: true });

async function chargerVoyages() {
  if (!can('voyages', 'voir')) return;
  const aFacturer = periode.value === 'a_facturer';
  voyages.value = await api.get('/voyages' + qs({ client: route.params.id, du: aFacturer ? '' : du.value, au: aFacturer ? '' : au.value, a_facturer: aFacturer ? 1 : '' }))
    .catch((e) => { notify(e.message); return null; });
}
async function charger() {
  const id = route.params.id;
  client.value = await api.get('/clients/' + id).catch((e) => { notify(e.message); return null; });
  if (!client.value) return;
  await chargerVoyages();
  const [d, r, c, af] = await Promise.all([
    can('ventes', 'voir') ? api.get('/ventes' + qs({ client: id })).catch(() => null) : null,
    can('reglements', 'voir') ? api.get('/reglements' + qs({ sens: 'client', tiers: id })).catch(() => null) : null,
    can('location', 'voir') ? api.get('/contrats' + qs({ client: id })).catch(() => null) : null,
    can('voyages', 'voir') ? api.get('/voyages' + qs({ client: id, a_facturer: 1 })).catch(() => null) : null,
  ]);
  documents.value = Array.isArray(d) ? d : d?.documents || d?.rows || null;
  reglements.value = Array.isArray(r) ? r : r?.reglements || r?.rows || null;
  contrats.value = c; aFacturer.value = af;
  if (!can('voyages', 'voir')) onglet.value = documents.value ? 'factures' : reglements.value ? 'reglements' : 'locations';
}
const aFacturer = ref(null);
watch(() => route.params.id, charger, { immediate: true });
watch([du, au], () => { if (client.value) chargerVoyages(); });
watch(periode, (p) => { if (client.value && p === 'a_facturer') chargerVoyages(); });

const lignesVoyages = computed(() => voyages.value?.voyages || []);
const factures = computed(() => (documents.value || []).filter((x) => ['facture', 'avoir'].includes(x.type)));
const autresDocs = computed(() => (documents.value || []).filter((x) => !['facture', 'avoir'].includes(x.type)));
const impaye = computed(() => factures.value.filter((x) => x.type === 'facture' && Number(x.reste) > 0.004).reduce((s, x) => s + Number(x.reste), 0));
const encours = computed(() => (aFacturer.value?.voyages || []).reduce((s, v) => s + Number(v.montant_ht || 0), 0));
const contratsEnCours = computed(() => (contrats.value || []).filter((c) => c.statut === 'en_cours').length);
const ONGLETS = computed(() => [
  can('voyages', 'voir') && ['voyages', `Voyages${voyages.value ? ' (' + voyages.value.resume.nb + ')' : ''}`],
  documents.value && ['factures', `Factures et avoirs (${factures.value.length})`],
  documents.value && autresDocs.value.length && ['documents', `Devis, commandes, BL (${autresDocs.value.length})`],
  reglements.value && ['reglements', `Règlements (${reglements.value.length})`],
  contrats.value && ['locations', `Locations d'engins (${contrats.value.length})`],
].filter(Boolean));
// Cliquer un voyage ouvre l'opération (détail du voyage) ; le bon PDF reste accessible depuis ce détail
const voyage = ref(null);
const MODES_FACT = { voyage: 'Au voyage', m3: 'Au m³', tonne: 'À la tonne', unite: 'À l\'unité' };
const bon = (x, prix = false) => window.open(`/api/voyages/${x.id}/pdf${prix ? '?prix=1' : ''}`, '_blank');
const modifiable = (x) => !x.document_id && x.statut !== 'annule' && can('voyages', 'modifier');
const couts = computed(() => can('prix_achat', 'voir'));
const releveVoyages = () => window.open('/api/voyages-recap/pdf' + qs({ client: client.value.id, du: du.value, au: au.value }), '_blank');
const telLien = (t) => 'tel:' + String(t || '').replace(/[^\d+]/g, '');
</script>

<template>
  <div class="page active">
    <div v-if="!client" class="loading">Chargement…</div>
    <template v-else>
      <div class="page-head">
        <div><div class="sub-note"><router-link to="/clients">← Clients</router-link></div>
          <h1>{{ client.nom }}</h1>
          <div class="sub"><span class="mono">{{ client.code }}</span> · {{ TYPES[client.type] }}<template v-if="client.ville"> · {{ client.ville }}</template>
            <template v-if="client.telephone"> · <a :href="telLien(client.telephone)">{{ client.telephone }}</a></template>
            <template v-if="client.ice"> · ICE <span class="mono">{{ client.ice }}</span></template><template v-if="!client.actif"> · inactif</template></div></div>
        <div class="no-print" style="display:flex;gap:6px;flex-wrap:wrap">
          <router-link v-if="can('voyages', 'creer')" class="btn amber" :to="{ path: '/voyages', query: { client: client.id, nouveau: 1 } }">+ Nouveau voyage</router-link>
          <router-link v-if="can('ventes', 'creer')" class="btn ghost" :to="{ path: '/ventes/nouveau', query: { type: 'devis', client: client.id } }">Nouveau devis</router-link>
          <router-link v-if="can('reglements', 'creer')" class="btn ghost" :to="{ path: '/reglements', query: { encaisser: client.id } }">Encaisser</router-link>
          <router-link class="btn ghost" :to="'/releve/client/' + client.id">Relevé de compte</router-link>
          <button v-if="can('clients', 'modifier')" class="btn ghost" @click="router.push({ path: '/clients', query: { modifier: client.id } })">Modifier</button>
        </div>
      </div>

      <div class="kpi-row">
        <div class="kpi"><div class="label">Solde du compte</div><div class="value mono" :style="{ color: client.plafond_credit != null && client.solde > client.plafond_credit ? 'var(--red)' : '' }">{{ fmt(client.solde) }}</div>
          <div class="sub-note">factures − avoirs − règlements<template v-if="client.plafond_credit != null"> · plafond {{ fmt(client.plafond_credit) }}</template></div></div>
        <div v-if="documents" class="kpi"><div class="label">Factures impayées</div><div class="value mono" :style="{ color: impaye > 0 ? 'var(--red)' : '' }">{{ fmt(impaye) }}</div><div class="sub-note">reste à encaisser (TTC)</div></div>
        <div v-if="aFacturer" class="kpi"><div class="label">Voyages livrés à facturer</div><div class="value mono">{{ fmt(encours) }}</div>
          <div class="sub-note">{{ aFacturer.voyages.length }} voyage(s) · HT, pas encore sur une facture</div></div>
        <div v-if="voyages" class="kpi"><div class="label">Voyages — période</div><div class="value mono">{{ voyages.resume.nb }}</div>
          <div class="sub-note">{{ fmt(voyages.resume.ca_ht) }} HT<template v-if="voyages.resume.m3"> · {{ qte(voyages.resume.m3) }} m³</template><template v-if="voyages.resume.tonnes"> · {{ qte(voyages.resume.tonnes) }} t</template></div></div>
        <div v-if="contrats && !voyages" class="kpi"><div class="label">Locations en cours</div><div class="value mono">{{ contratsEnCours }}</div></div>
      </div>

      <div class="bascules no-print" style="margin:4px 0 12px">
        <button v-for="[k, l] in ONGLETS" :key="k" type="button" class="bascule" :class="{ on: onglet === k }" @click="onglet = k">{{ l }}</button></div>

      <!-- Voyages -->
      <template v-if="onglet === 'voyages' && can('voyages', 'voir')">
        <div class="card no-print" style="padding:10px 14px;display:flex;gap:10px;flex-wrap:wrap;align-items:center">
          <select v-model="periode" aria-label="Période"><option value="mois">Ce mois</option><option value="mois_prec">Mois dernier</option><option value="annee">Cette année</option>
            <option value="tout">Tous les voyages</option><option value="a_facturer">Livrés à facturer</option><option value="perso">Période choisie</option></select>
          <template v-if="periode !== 'a_facturer'"><label class="sub-note">Du <input v-model="du" type="date" @change="periode = 'perso'"></label><label class="sub-note">au <input v-model="au" type="date" @change="periode = 'perso'"></label></template>
          <button v-if="du && au && periode !== 'a_facturer' && lignesVoyages.length" type="button" class="btn ghost small" style="margin-left:auto" @click="releveVoyages">📄 Relevé des voyages (PDF)</button>
          <router-link class="link-btn" :style="du && au && periode !== 'a_facturer' && lignesVoyages.length ? '' : 'margin-left:auto'" :to="{ path: '/voyages', query: { client: client.id } }">ouvrir dans Voyages →</router-link></div>
        <div class="card"><div class="tablewrap"><table>
          <thead><tr><th>BL</th><th>Date</th><th>Chantier</th><th>Matériau</th><th>Camion / chauffeur</th><th class="num">Quantité</th><th class="num">Total HT</th><th>Statut</th></tr></thead>
          <tbody>
            <tr v-for="x in lignesVoyages" :key="x.id" class="row-click" title="Voir le voyage" :style="x.statut === 'annule' ? 'opacity:.5' : ''" @click="voyage = x">
              <td class="mono"><b>{{ x.numero }}</b><div v-if="x.bon_carriere" class="sub-note">carrière n° {{ x.bon_carriere }}</div></td>
              <td>{{ fdate(x.date) }}</td><td>{{ x.chantier || '—' }}</td><td>{{ x.materiau_libelle }}</td>
              <td><span class="mono">{{ x.camion_immat || '—' }}</span><div class="sub-note">{{ x.chauffeur_nom || '' }}</div></td>
              <td class="num mono">{{ qte(x.quantite) }} {{ uniteVoyage(x) }}</td>
              <td class="num mono"><b>{{ fmt(x.montant_ht) }}</b></td>
              <td><span class="pill" :class="pillVoyage[x.statut]">{{ STATUTS_VOYAGE[x.statut] }}</span>
                <div v-if="x.document_id" class="sub-note"><router-link :to="'/ventes/' + x.document_id" class="mono" @click.stop>{{ x.facture_numero || 'facture brouillon' }}</router-link></div>
                <div v-else-if="x.statut === 'livre'" class="sub-note">à facturer</div></td></tr>
            <tr v-if="voyages && !lignesVoyages.length"><td colspan="8" class="empty-state">{{ periode === 'a_facturer' ? 'Aucun voyage livré en attente de facture.' : 'Aucun voyage pour ce client sur la période.' }}</td></tr>
          </tbody></table></div></div>
      </template>

      <!-- Factures et avoirs / autres documents -->
      <div v-if="(onglet === 'factures' || onglet === 'documents') && documents" class="card"><div class="tablewrap"><table>
        <thead><tr><th>N°</th><th>Type</th><th>Date</th><th>Statut</th><th class="num">Total TTC</th><th v-if="onglet === 'factures'" class="num">Reste à payer</th></tr></thead>
        <tbody>
          <tr v-for="x in onglet === 'factures' ? factures : autresDocs" :key="x.id" class="row-click" @click="router.push('/ventes/' + x.id)">
            <td class="mono"><b>{{ x.numero || 'brouillon' }}</b></td><td>{{ TYPES_VENTE[x.type] || x.type }}<span v-if="x.activite === 'voyage'" class="sub-note"> · voyages</span></td>
            <td>{{ fdate(x.date) }}</td><td>{{ STATUTS[x.statut] || x.statut }}</td>
            <td class="num mono">{{ fmt(x.type === 'avoir' ? -x.total_ttc : x.total_ttc) }}</td>
            <td v-if="onglet === 'factures'" class="num mono" :style="{ color: Number(x.reste) > 0.004 ? 'var(--red)' : '' }">{{ x.reste != null ? fmt(x.reste) : '' }}</td></tr>
          <tr v-if="!(onglet === 'factures' ? factures : autresDocs).length"><td colspan="6" class="empty-state">Aucun document.</td></tr>
        </tbody></table></div></div>

      <!-- Règlements -->
      <div v-if="onglet === 'reglements' && reglements" class="card"><div class="tablewrap"><table>
        <thead><tr><th>Date</th><th>Mode</th><th>Référence</th><th>Statut</th><th class="num">Montant</th></tr></thead>
        <tbody>
          <tr v-for="x in reglements" :key="x.id"><td>{{ fdate(x.date) }}</td><td style="text-transform:capitalize">{{ x.mode }}</td><td class="mono">{{ x.reference || '' }}</td>
            <td>{{ STATUT_REGLEMENT[x.statut] || x.statut }}</td><td class="num mono">{{ fmt(x.montant) }}</td></tr>
          <tr v-if="!reglements.length"><td colspan="5" class="empty-state">Aucun règlement.</td></tr>
        </tbody></table></div></div>

      <!-- Locations -->
      <div v-if="onglet === 'locations' && contrats" class="card"><div class="tablewrap"><table>
        <thead><tr><th>Contrat</th><th>Engin</th><th>Chantier</th><th>Sortie</th><th>Retour prévu</th><th>Statut</th></tr></thead>
        <tbody>
          <tr v-for="x in contrats" :key="x.id" class="row-click" @click="router.push('/locations/' + x.id)">
            <td class="mono"><b>{{ x.numero || '—' }}</b></td><td><span class="mono">{{ x.engin_code }}</span> · {{ x.engin_designation }}</td><td>{{ x.chantier || '—' }}</td>
            <td>{{ fdate(x.date_sortie) }}</td><td :style="{ color: x.en_retard ? 'var(--red)' : '' }">{{ fdate(x.date_retour_prevue) }}</td>
            <td><span class="pill" :class="pillContrat[x.statut]">{{ STATUTS_CONTRAT[x.statut] }}</span></td></tr>
          <tr v-if="!contrats.length"><td colspan="6" class="empty-state">Aucune location.</td></tr>
        </tbody></table></div></div>
      <Modal v-if="voyage" wide :title="'Voyage ' + voyage.numero" hide-submit @close="voyage = null">
        <div class="grid2">
          <div class="field-row"><label>Date</label><div>{{ fdate(voyage.date) }}<template v-if="voyage.heure"> à {{ String(voyage.heure).slice(0, 5) }}</template></div></div>
          <div class="field-row"><label>Statut</label><div><span class="pill" :class="pillVoyage[voyage.statut]">{{ STATUTS_VOYAGE[voyage.statut] }}</span>
            <router-link v-if="voyage.document_id" :to="'/ventes/' + voyage.document_id" class="mono" style="margin-left:8px">{{ voyage.facture_numero || 'facture brouillon' }}</router-link>
            <span v-else-if="voyage.statut === 'livre'" class="sub-note" style="margin-left:8px">à facturer</span></div></div>
          <div class="field-row"><label>Chantier</label><div>{{ voyage.chantier || '—' }}</div></div>
          <div class="field-row"><label>Matériau</label><div>{{ voyage.materiau_libelle }}</div></div>
          <div class="field-row"><label>Carrière</label><div>{{ voyage.carriere_nom || '—' }}<template v-if="voyage.bon_carriere"> · bon n° <span class="mono">{{ voyage.bon_carriere }}</span></template></div></div>
          <div class="field-row"><label>Camion / chauffeur</label><div><span class="mono">{{ voyage.camion_immat || '—' }}</span><template v-if="voyage.chauffeur_nom"> · {{ voyage.chauffeur_nom }}</template></div></div>
          <div class="field-row"><label>Quantité</label><div class="mono">{{ qte(voyage.quantite) }} {{ uniteVoyage(voyage) }}
            <span v-if="voyage.volume_m3 || voyage.poids_t" class="sub-note"> · chargé {{ voyage.volume_m3 ? qte(voyage.volume_m3) + ' m³' : '' }}{{ voyage.volume_m3 && voyage.poids_t ? ', ' : '' }}{{ voyage.poids_t ? qte(voyage.poids_t) + ' t' : '' }}</span></div></div>
          <div class="field-row"><label>Prix</label><div class="mono">{{ fmt(voyage.prix_unitaire) }} HT <span class="sub-note">· {{ MODES_FACT[voyage.mode] }}</span></div></div>
          <div class="field-row"><label>Total HT</label><div class="mono"><b>{{ fmt(voyage.montant_ht) }}</b></div></div>
          <div v-if="couts && voyage.marge_ht != null" class="field-row"><label>Marge HT</label><div class="mono" :style="{ color: voyage.marge_ht < 0 ? 'var(--red)' : '' }">{{ fmt(voyage.marge_ht) }}</div></div>
          <div class="field-row"><label>Réceptionnaire</label><div>{{ voyage.signe_par || '—' }}</div></div>
          <div class="field-row"><label>Saisi par</label><div>{{ voyage.cree_par_tri || '—' }}</div></div>
        </div>
        <div v-if="voyage.notes" class="field-row"><label>Notes</label><div>{{ voyage.notes }}</div></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
          <router-link v-if="modifiable(voyage)" class="btn amber small" :to="{ path: '/voyages', query: { voyage: voyage.id } }">Modifier le voyage</router-link>
          <button type="button" class="btn ghost small" @click="bon(voyage)">BL (PDF)</button></div>
      </Modal>
    </template>
  </div>
</template>
