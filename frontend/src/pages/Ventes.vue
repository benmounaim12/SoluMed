<script setup>
import Icone from '../components/Icone.vue';
import { ref, reactive, computed, watch } from 'vue';
import { useRouter } from 'vue-router';
import { api, qs } from '../api.js';
import { can, refresh, notify } from '../store.js';
import { useData, useQueryParam } from '../composables.js';
import { fmt, fdate, TYPES_VENTE, STATUTS, downloadCSV } from '../utils.js';

const router = useRouter();
const type = useQueryParam('type');
const f = reactive({ q: '', statut: '', impayees: false, activite: '' });
const rq = ref(''); let t = null;
watch(rq, (v) => { clearTimeout(t); t = setTimeout(() => { f.q = v; }, 250); });
const { data: docs, error, loading } = useData(() => api.get('/ventes' + qs({ type: type.value, q: f.q, statut: f.statut, impayees: f.impayees ? 1 : '', activite: f.activite })));
watch(() => [type.value, f.q, f.statut, f.impayees, f.activite], refresh);
const ACTIVITES = { magasin: 'Autres ventes', location: 'Location', voyage: 'Tout-venant' };
const ONGLETS = [['', 'Tous', 'ventes'], ['devis', 'Devis', 'devis'], ['commande', 'Commandes', 'commande'], ['bl', 'Bons de livraison', 'bl'], ['facture', 'Factures', 'facture'], ['avoir', 'Avoirs', 'avoir'], ['ticket', 'Tickets', 'ticket']];

// Regroupement de BL sur une facture
const sel = ref([]);
watch(type, () => { sel.value = []; });
const blSel = computed(() => (docs.value || []).filter((d) => sel.value.includes(d.id)));
async function facturerSelection() {
  if (new Set(blSel.value.map((d) => d.client_id)).size > 1) return notify('Choisis des BL d\'un même client.');
  try { const d = await api.post('/ventes/transformer', { vers: 'facture', sources: sel.value }); router.push('/ventes/' + d.id); }
  catch (e) { notify(e.message); }
}
const exporter = () => downloadCSV('ventes.csv', [['Numéro', 'Type', 'Activité', 'Date', 'Client', 'Statut', 'HT', 'TVA', 'TTC', 'Reste'],
  ...(docs.value || []).map((d) => [d.numero || 'brouillon', TYPES_VENTE[d.type], ACTIVITES[d.activite], d.date, d.client_nom, STATUTS[d.statut], d.total_ht, d.total_tva, d.total_ttc, d.reste ?? ''])]);
</script>
<template>
  <div class="page active">
    <div class="page-head">
      <div><h1>Ventes</h1><div class="sub">Devis, commandes, bons de livraison, factures, avoirs et tickets du comptoir.</div></div>
      <div v-if="can('ventes', 'creer')">
        <button v-if="can('ventes', 'exporter')" class="btn ghost" @click="exporter">Exporter</button>
        <router-link class="btn ghost" :to="{ path: '/ventes/nouveau', query: { type: 'devis' } }"><Icone nom="devis" :taille="17" /> Devis</router-link>
        <router-link class="btn ghost" :to="{ path: '/ventes/nouveau', query: { type: 'bl' } }"><Icone nom="bl" :taille="17" /> BL</router-link>
        <router-link class="btn amber" :to="{ path: '/ventes/nouveau', query: { type: 'facture' } }"><Icone nom="facture" :taille="17" /> Facture</router-link>
      </div>
    </div>
    <div class="bascules no-print" role="tablist"><button v-for="[k, l, ic] in ONGLETS" :key="k" type="button" role="tab" class="bascule" :class="{ on: (type || '') === k }" :aria-selected="(type || '') === k" @click="type = k || null"><Icone :nom="ic" />{{ l }}</button></div>
    <div class="card" style="padding:12px 16px;display:flex;gap:10px;flex-wrap:wrap;align-items:center">
      <input v-model="rq" placeholder="Numéro, client ou référence client" style="flex:1;min-width:240px;padding:9px 12px">
      <select v-model="f.activite" aria-label="Activité"><option value="">Toutes activités</option><option v-for="(l, k) in ACTIVITES" :key="k" :value="k">{{ l }}</option></select>
      <select v-model="f.statut"><option value="">Tous statuts</option><option v-for="(l, k) in STATUTS" :key="k" :value="k">{{ l }}</option></select>
      <label v-if="type === 'facture'" class="sub-note"><input type="checkbox" v-model="f.impayees"> Non soldées</label>
      <button v-if="type === 'bl' && sel.length" class="btn amber small" @click="facturerSelection">Facturer {{ sel.length }} BL</button>
    </div>
    <div v-if="error" class="inline-error">{{ error }}</div>
    <div class="card"><div class="tablewrap"><table>
      <thead><tr><th v-if="type === 'bl'"></th><th>Numéro</th><th>Type</th><th>Date</th><th>Client</th><th>Statut</th><th class="num">Total TTC</th><th class="num">Reste dû</th></tr></thead>
      <tbody>
        <tr v-for="d in docs || []" :key="d.id" class="row-click" @click="router.push('/ventes/' + d.id)">
          <td v-if="type === 'bl'" @click.stop><input v-if="d.statut === 'valide'" type="checkbox" :value="d.id" v-model="sel" :aria-label="'Sélectionner ' + d.numero"></td>
          <td class="mono"><b>{{ d.numero || '—' }}</b></td><td>{{ TYPES_VENTE[d.type] }}<span v-if="d.activite !== 'magasin'" class="sub-note"> · {{ ACTIVITES[d.activite] }}</span></td><td>{{ fdate(d.date) }}</td><td>{{ d.client_nom }}</td>
          <td><span class="pill" :class="{ brouillon: 'muted', valide: 'done', annule: 'overdue' }[d.statut]">{{ STATUTS[d.statut] }}</span></td>
          <td class="num mono">{{ fmt(d.total_ttc) }}</td>
          <td class="num mono" :style="{ color: d.reste > 0 && d.echeance && d.echeance < new Date().toISOString().slice(0, 10) ? 'var(--red)' : '' }">{{ d.reste != null ? fmt(d.reste) : '' }}</td>
        </tr>
        <tr v-if="!loading && docs && !docs.length"><td colspan="8" class="empty-state">Aucun document.</td></tr>
      </tbody>
    </table></div></div>
  </div>
</template>
