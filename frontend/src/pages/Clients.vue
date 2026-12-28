<script setup>
import { ref, reactive, watch, onMounted } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import Modal from '../components/Modal.vue';
import { api, qs } from '../api.js';
import { can, refresh, notify, confirmDialog } from '../store.js';
import { useData } from '../composables.js';
import { fmt, downloadCSV } from '../utils.js';

const TYPES = { professionnel: 'Professionnel', particulier: 'Particulier', comptoir: 'Comptoir' };
const rq = ref(''), q = ref(''); let t = null;
watch(rq, (v) => { clearTimeout(t); t = setTimeout(() => { q.value = v; refresh(); }, 250); });
const { data: clients, error } = useData(() => api.get('/clients' + qs({ q: q.value })));

const modal = ref(false);
const router = useRouter(), route = useRoute();
// Cliquer un client ouvre sa fiche (voyages, factures, règlements, locations) ; la fiche renvoie ici pour modifier
const voirFiche = (x) => router.push('/clients/' + x.id);
onMounted(async () => {
  if (route.query.modifier) { const x = await api.get('/clients/' + route.query.modifier).catch(() => null); if (x) ouvrir(x); router.replace({ query: {} }); }
});
const vide = () => ({ id: null, type: 'professionnel', nom: '', ice: '', adresse: '', ville: '', telephone: '', email: '', remise_defaut: 0, plafond_credit: '', delai_paiement_j: 0, notes: '', actif: true });
const c = reactive(vide());
function ouvrir(x) { Object.assign(c, vide(), x ? { ...x, plafond_credit: x.plafond_credit ?? '' } : {}); modal.value = true; }
async function enregistrer() { if (c.id) await api.put('/clients/' + c.id, c); else await api.post('/clients', c); refresh(); }
async function supprimer() {
  if (!(await confirmDialog(`Supprimer le client ${c.nom} ?`, 'Supprimer'))) return;
  try { await api.del('/clients/' + c.id); modal.value = false; refresh(); } catch (e) { notify(e.message); }
}
const exporter = () => downloadCSV('clients.csv', [['Code', 'Type', 'Nom', 'ICE', 'Ville', 'Téléphone', 'Remise %', 'Plafond', 'Solde'],
  ...(clients.value || []).map((x) => [x.code, TYPES[x.type], x.nom, x.ice, x.ville, x.telephone, x.remise_defaut, x.plafond_credit, x.solde])]);
</script>
<template>
  <div class="page active">
    <div class="page-head"><div><h1>Clients</h1><div class="sub">Entreprises, chantiers et particuliers. Le solde suit les factures, avoirs et règlements.</div></div>
      <div><button v-if="can('clients', 'exporter')" class="btn ghost" @click="exporter">Exporter</button>
        <button v-if="can('clients', 'creer')" class="btn amber" @click="ouvrir()">+ Nouveau client</button></div></div>
    <div class="card" style="padding:12px 16px"><input v-model="rq" placeholder="Nom, code, téléphone ou ICE" style="width:100%;padding:9px 12px"></div>
    <div v-if="error" class="inline-error">{{ error }}</div>
    <div class="card"><div class="tablewrap"><table>
      <thead><tr><th>Code</th><th>Nom</th><th>Type</th><th>Ville</th><th>Téléphone</th><th class="num">Remise</th><th class="num">Plafond</th><th class="num">Solde</th><th></th></tr></thead>
      <tbody><tr v-for="x in clients || []" :key="x.id" class="row-click" :class="{ muted: !x.actif }" @click="voirFiche(x)">
        <td class="mono">{{ x.code }}</td><td><b>{{ x.nom }}</b></td><td>{{ TYPES[x.type] }}</td><td>{{ x.ville }}</td><td>{{ x.telephone }}</td>
        <td class="num">{{ x.remise_defaut ? x.remise_defaut + ' %' : '' }}</td><td class="num mono">{{ x.plafond_credit != null ? fmt(x.plafond_credit) : '—' }}</td>
        <td class="num mono" :style="{ color: x.plafond_credit != null && x.solde > x.plafond_credit ? 'var(--red)' : '' }">{{ fmt(x.solde) }}</td>
        <td style="white-space:nowrap" @click.stop><router-link class="btn ghost small" :to="'/clients/' + x.id">Fiche client</router-link>
          <button v-if="can('clients', 'modifier')" type="button" class="link-btn" style="margin-left:8px" @click="ouvrir(x)">modifier</button></td></tr></tbody>
    </table></div></div>

    <Modal v-if="modal" wide :title="c.id ? `Client ${c.code}` : 'Nouveau client'" :on-submit="enregistrer" :hide-submit="!can('clients', c.id ? 'modifier' : 'creer')" @close="modal = false">
      <div class="grid2">
        <div class="field-row"><label>Type</label><select v-model="c.type" :disabled="c.type === 'comptoir'"><option value="professionnel">Professionnel</option><option value="particulier">Particulier</option><option v-if="c.type === 'comptoir'" value="comptoir">Comptoir</option></select></div>
        <div class="field-row"><label>ICE</label><input v-model="c.ice" maxlength="15" placeholder="15 chiffres" class="mono"></div>
      </div>
      <div class="field-row"><label>Nom / raison sociale</label><input v-model="c.nom" required></div>
      <div class="field-row"><label>Adresse</label><input v-model="c.adresse"></div>
      <div class="grid2">
        <div class="field-row"><label>Ville</label><input v-model="c.ville"></div>
        <div class="field-row"><label>Téléphone</label><input v-model="c.telephone"></div>
        <div class="field-row"><label>Email</label><input v-model="c.email" type="email"></div>
        <div class="field-row"><label>Remise par défaut %</label><input v-model="c.remise_defaut" type="number" min="0" max="100" step="0.5" style="width:90px"></div>
        <div class="field-row"><label>Plafond de crédit</label><input v-model="c.plafond_credit" type="number" min="0" step="100" placeholder="Aucun"></div>
        <div class="field-row"><label>Délai de paiement (j)</label><input v-model="c.delai_paiement_j" type="number" min="0" step="1" style="width:90px"></div>
      </div>
      <div class="field-row"><label>Notes</label><input v-model="c.notes"></div>
      <div v-if="c.id && c.type !== 'comptoir'" class="field-row" style="border-bottom:none"><label>Actif</label><input type="checkbox" v-model="c.actif"></div>
      <div v-if="c.id" style="display:flex;gap:6px;margin-top:10px">
        <router-link class="btn amber small" :to="'/clients/' + c.id">Fiche client</router-link>
        <router-link class="btn ghost small" :to="'/releve/client/' + c.id">Relevé de compte</router-link>
        <router-link v-if="can('ventes', 'voir')" class="btn ghost small" :to="{ path: '/ventes/nouveau', query: { type: 'devis', client: c.id } }">Nouveau devis</router-link>
      </div>
      <button v-if="c.id && c.type !== 'comptoir' && can('clients', 'supprimer')" type="button" class="btn danger small" @click="supprimer">Supprimer le client</button>
    </Modal>
  </div>
</template>
