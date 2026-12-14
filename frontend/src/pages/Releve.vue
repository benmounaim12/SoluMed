<script setup>
import { reactive, watch, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api, qs } from '../api.js';
import { state } from '../store.js';
import { fmt, fdate } from '../utils.js';
const route = useRoute();
const f = reactive({ du: '', au: '' });
const data = ref(null), erreur = ref('');
async function charger() {
  try { data.value = await api.get(`/${route.params.sens === 'fournisseur' ? 'fournisseurs' : 'clients'}/${route.params.id}/releve` + qs(f)); erreur.value = ''; }
  catch (e) { erreur.value = e.message; }
}
watch(() => [route.params.id, f.du, f.au], charger, { immediate: true });
</script>
<template>
  <div class="page active">
    <div class="page-head">
      <div><h1>Relevé de compte {{ route.params.sens === 'fournisseur' ? 'fournisseur' : 'client' }}</h1>
        <div v-if="data" class="sub"><b>{{ data.tiers.nom }}</b> · {{ data.tiers.code }} {{ data.tiers.ice ? '· ICE ' + data.tiers.ice : '' }} — {{ state.me.societe?.raison_sociale }}</div></div>
      <div class="no-print" style="display:flex;gap:8px;align-items:center">
        <label class="sub-note">Du <input v-model="f.du" type="date"></label><label class="sub-note">au <input v-model="f.au" type="date"></label>
        <button class="btn amber" onclick="window.print()">Imprimer</button>
      </div>
    </div>
    <div v-if="erreur" class="inline-error">{{ erreur }}</div>
    <div v-if="data" class="card"><div class="tablewrap"><table>
      <thead><tr><th>Date</th><th>Opération</th><th>Pièce</th><th class="num">Débit</th><th class="num">Crédit</th><th class="num">Solde</th></tr></thead>
      <tbody>
        <tr v-if="f.du"><td>{{ fdate(f.du) }}</td><td colspan="4"><i>Solde au début de la période</i></td><td class="num mono">{{ fmt(data.ouverture) }}</td></tr>
        <tr v-for="(l, i) in data.lignes" :key="i"><td>{{ fdate(l.date) }}</td><td>{{ l.libelle }}</td><td class="mono">{{ l.piece }}</td>
          <td class="num mono">{{ Number(l.debit) ? fmt(l.debit) : '' }}</td><td class="num mono">{{ Number(l.credit) ? fmt(l.credit) : '' }}</td><td class="num mono">{{ fmt(l.solde) }}</td></tr>
        <tr class="totals"><td colspan="5">{{ route.params.sens === 'fournisseur' ? 'Reste dû au fournisseur' : 'Solde dû par le client' }}</td><td class="num mono">{{ fmt(data.solde) }} Dhs</td></tr>
      </tbody>
    </table></div></div>
    <div v-if="data?.factures_ouvertes?.length" class="card"><div class="card-head"><h3>Factures non soldées</h3></div><div class="tablewrap"><table>
      <thead><tr><th>Facture</th><th>Date</th><th>Échéance</th><th class="num">Total TTC</th><th class="num">Reste</th></tr></thead>
      <tbody><tr v-for="x in data.factures_ouvertes" :key="x.id"><td class="mono">{{ x.numero }}</td><td>{{ fdate(x.date) }}</td>
        <td :style="{ color: x.echeance < new Date().toISOString().slice(0, 10) ? 'var(--red)' : '' }">{{ fdate(x.echeance) }}</td><td class="num mono">{{ fmt(x.total_ttc) }}</td><td class="num mono"><b>{{ fmt(x.reste) }}</b></td></tr></tbody>
    </table></div></div>
  </div>
</template>
