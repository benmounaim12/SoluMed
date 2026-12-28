<script setup>
import { ref, reactive, watch, onMounted } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import Modal from '../components/Modal.vue';
import { api, qs } from '../api.js';
import { can, refresh, notify, confirmDialog } from '../store.js';
import { useData } from '../composables.js';
import { fmt } from '../utils.js';

const rq = ref(''), q = ref(''); let t = null;
watch(rq, (v) => { clearTimeout(t); t = setTimeout(() => { q.value = v; refresh(); }, 250); });
const { data: fournisseurs, error } = useData(() => api.get('/fournisseurs' + qs({ q: q.value })));
const modal = ref(false);
const router = useRouter(), route = useRoute();
// Cliquer un fournisseur ouvre sa fiche ; la fiche renvoie ici pour modifier
onMounted(async () => {
  if (route.query.modifier) { const x = (await api.get('/fournisseurs' + qs({ inactifs: 1 })).catch(() => [])).find((y) => y.id === route.query.modifier); if (x) ouvrir(x); router.replace({ query: {} }); }
});
const vide = () => ({ id: null, nom: '', ice: '', adresse: '', ville: '', pays: 'Maroc', telephone: '', email: '', delai_paiement_j: 0, notes: '', actif: true });
const f = reactive(vide());
function ouvrir(x) { Object.assign(f, vide(), x || {}); modal.value = true; }
async function enregistrer() { if (f.id) await api.put('/fournisseurs/' + f.id, f); else await api.post('/fournisseurs', f); refresh(); }
async function supprimer() {
  if (!(await confirmDialog(`Supprimer le fournisseur ${f.nom} ?`, 'Supprimer'))) return;
  try { await api.del('/fournisseurs/' + f.id); modal.value = false; refresh(); } catch (e) { notify(e.message); }
}
</script>
<template>
  <div class="page active">
    <div class="page-head"><div><h1>Fournisseurs</h1><div class="sub">Fournisseurs locaux et à l'importation.</div></div>
      <div><button v-if="can('fournisseurs', 'creer')" class="btn amber" @click="ouvrir()">+ Nouveau fournisseur</button></div></div>
    <div class="card" style="padding:12px 16px"><input v-model="rq" placeholder="Nom ou code" style="width:100%;padding:9px 12px"></div>
    <div v-if="error" class="inline-error">{{ error }}</div>
    <div class="card"><div class="tablewrap"><table>
      <thead><tr><th>Code</th><th>Nom</th><th>Ville</th><th>Pays</th><th>Téléphone</th><th class="num">Délai (j)</th><th class="num">Reste dû</th><th></th></tr></thead>
      <tbody><tr v-for="x in fournisseurs || []" :key="x.id" class="row-click" :class="{ muted: !x.actif }" @click="router.push('/fournisseurs/' + x.id)">
        <td class="mono">{{ x.code }}</td><td><b>{{ x.nom }}</b></td><td>{{ x.ville }}</td><td>{{ x.pays }}</td><td>{{ x.telephone }}</td><td class="num">{{ x.delai_paiement_j }}</td><td class="num mono">{{ fmt(x.solde) }}</td>
        <td style="white-space:nowrap" @click.stop><router-link class="btn amber small" :to="'/fournisseurs/' + x.id">Fiche fournisseur</router-link>
          <button v-if="can('fournisseurs', 'modifier')" type="button" class="link-btn" style="margin-left:8px" @click="ouvrir(x)">modifier</button></td></tr></tbody>
    </table></div></div>
    <Modal v-if="modal" wide :title="f.id ? `Fournisseur ${f.code}` : 'Nouveau fournisseur'" :on-submit="enregistrer" :hide-submit="!can('fournisseurs', f.id ? 'modifier' : 'creer')" @close="modal = false">
      <div class="field-row"><label>Raison sociale</label><input v-model="f.nom" required></div>
      <div class="field-row"><label>Adresse</label><input v-model="f.adresse"></div>
      <div class="grid2">
        <div class="field-row"><label>Ville</label><input v-model="f.ville"></div>
        <div class="field-row"><label>Pays</label><input v-model="f.pays"></div>
        <div class="field-row"><label>Téléphone</label><input v-model="f.telephone"></div>
        <div class="field-row"><label>Email</label><input v-model="f.email" type="email"></div>
        <div class="field-row"><label>ICE / n° fiscal</label><input v-model="f.ice"></div>
        <div class="field-row"><label>Délai de paiement (j)</label><input v-model="f.delai_paiement_j" type="number" min="0" style="width:90px"></div>
      </div>
      <div class="field-row"><label>Notes</label><input v-model="f.notes"></div>
      <div v-if="f.id" class="field-row" style="border-bottom:none"><label>Actif</label><input type="checkbox" v-model="f.actif"></div>
      <router-link v-if="f.id" class="btn amber small" :to="'/fournisseurs/' + f.id" style="margin-right:6px">Fiche fournisseur</router-link>
      <router-link v-if="f.id" class="btn ghost small" :to="'/releve/fournisseur/' + f.id" style="margin-right:6px">Relevé de compte</router-link>
      <button v-if="f.id && can('fournisseurs', 'supprimer')" type="button" class="btn danger small" @click="supprimer">Supprimer le fournisseur</button>
    </Modal>
  </div>
</template>
