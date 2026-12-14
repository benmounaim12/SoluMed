<script setup>
import Icone from '../components/Icone.vue';
import { ref, reactive, computed, watch, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Modal from '../components/Modal.vue';
import { api, qs } from '../api.js';
import { can, refresh, notify, confirmDialog } from '../store.js';
import { useData, useQueryParam } from '../composables.js';
import { fmt, fdate, today, MODES, STATUT_REGLEMENT, downloadCSV } from '../utils.js';

const route = useRoute(), router = useRouter();
const onglet = useQueryParam('vue');
const sens = computed(() => (onglet.value === 'fournisseurs' ? 'fournisseur' : 'client'));
const { data: regs, error } = useData(() => api.get('/reglements' + qs({ sens: sens.value, statut: onglet.value === 'portefeuille' ? 'en_portefeuille' : '' })));
watch(onglet, refresh);
const clients = ref([]), fournisseurs = ref([]);
onMounted(async () => {
  if (can('clients', 'voir')) clients.value = await api.get('/clients');
  if (can('fournisseurs', 'voir')) fournisseurs.value = await api.get('/fournisseurs');
  if (route.query.encaisser) { ouvrir('client', route.query.encaisser); router.replace({ query: { ...route.query, encaisser: undefined } }); }
});

const modal = ref(false);
const r = reactive({ sens: 'client', tiers: '', date: today(), mode: 'cheque', montant: '', reference: '', banque: '', echeance: '', notes: '', compte_id: null });
// Comptes bancaires et caisse : le règlement encaissé y est passé automatiquement
const comptes = ref([]);
onMounted(async () => { comptes.value = await api.get('/banque/comptes/choix').catch(() => []); });
const compteDefaut = (mode) => (mode === 'especes' ? comptes.value.find((c) => c.type === 'caisse') : comptes.value.find((c) => c.principal) || comptes.value.find((c) => c.type === 'banque'))?.id || null;
watch(() => r.mode, (m) => { r.compte_id = compteDefaut(m); });
const ouvertes = ref([]), imput = reactive({});
const tiersListe = computed(() => (r.sens === 'client' ? clients.value.filter((c) => c.type !== 'comptoir') : fournisseurs.value));
function ouvrir(s, tiers = '') { const mode = s === 'client' ? 'cheque' : 'virement'; Object.assign(r, { sens: s, tiers, date: today(), mode, montant: '', reference: '', banque: '', echeance: '', notes: '', compte_id: compteDefaut(mode) }); modal.value = true; }
watch(() => [r.tiers, r.sens, modal.value], async () => {
  Object.keys(imput).forEach((k) => delete imput[k]); ouvertes.value = [];
  if (!modal.value || !r.tiers) return;
  ouvertes.value = await api.get('/reglements/factures-ouvertes' + qs({ sens: r.sens, tiers: r.tiers }));
  if (!r.montant) r.montant = Math.round(ouvertes.value.reduce((s, f) => s + Number(f.reste), 0) * 100) / 100 || '';
});
// répartition automatique du montant sur les factures les plus anciennes (modifiable)
watch(() => [r.montant, ouvertes.value], () => {
  let reste = Number(r.montant) || 0;
  for (const f of ouvertes.value) { const m = Math.round(Math.min(reste, Number(f.reste)) * 100) / 100; imput[f.id] = m > 0 ? m : ''; reste -= m > 0 ? m : 0; }
});
const totalImpute = computed(() => Object.values(imput).reduce((s, v) => s + (Number(v) || 0), 0));
async function enregistrer() {
  await api.post('/reglements', { sens: r.sens, [r.sens === 'client' ? 'client_id' : 'fournisseur_id']: r.tiers, date: r.date, mode: r.mode, montant: r.montant,
    reference: r.reference, banque: r.banque, echeance: r.echeance || null, notes: r.notes, compte_id: r.compte_id,
    imputations: ouvertes.value.map((f) => ({ document_id: f.id, montant: imput[f.id] })).filter((i) => Number(i.montant) > 0) });
  refresh();
}
async function statut(x, s) {
  if (s === 'impaye' && !(await confirmDialog(`Marquer ${MODES[x.mode]} ${x.reference || ''} de ${x.tiers_nom} (${fmt(x.montant)} Dhs) comme impayé ? Les factures payées redeviennent dues.`, 'Marquer impayé'))) return;
  if (s === 'encaisse' && comptes.value.length) { remise.value = { x, compte_id: compteDefaut(x.mode), date: today() }; return; }
  try { await api.post(`/reglements/${x.id}/statut`, { statut: s }); refresh(); } catch (e) { notify(e.message); }
}
// Chèque ou LCN encaissé : sur quel compte ?
const remise = ref(null);
async function confirmerRemise() { await api.post(`/reglements/${remise.value.x.id}/statut`, { statut: 'encaisse', compte_id: remise.value.compte_id, date: remise.value.date }); refresh(); }
async function supprimer(x) {
  if (!(await confirmDialog(`Supprimer ce règlement de ${fmt(x.montant)} Dhs ?`, 'Supprimer'))) return;
  try { await api.del('/reglements/' + x.id); refresh(); } catch (e) { notify(e.message); }
}
const total = computed(() => (regs.value || []).reduce((s, x) => s + Number(x.montant), 0));
const exporter = () => downloadCSV('reglements.csv', [['Date', 'Tiers', 'Mode', 'Référence', 'Banque', 'Échéance', 'Montant', 'Statut', 'Factures'],
  ...(regs.value || []).map((x) => [x.date, x.tiers_nom, MODES[x.mode], x.reference, x.banque, x.echeance, x.montant, STATUT_REGLEMENT[x.statut], x.documents])]);
</script>
<template>
  <div class="page active">
    <div class="page-head">
      <div><h1>Règlements</h1><div class="sub">Encaissements clients, paiements fournisseurs, chèques et LCN en portefeuille.</div></div>
      <div><button v-if="can('reglements', 'exporter')" class="btn ghost" @click="exporter">Exporter</button>
        <template v-if="can('reglements', 'creer')"><button class="btn ghost" @click="ouvrir('fournisseur')">+ Paiement fournisseur</button>
          <button class="btn amber" @click="ouvrir('client')">+ Encaissement client</button></template></div>
    </div>
    <div class="bascules no-print" role="tablist">
      <button type="button" role="tab" class="bascule" :class="{ on: !onglet }" :aria-selected="!onglet" @click="onglet = null"><Icone nom="clients" />Encaissements clients</button>
      <button type="button" role="tab" class="bascule" :class="{ on: onglet === 'portefeuille' }" :aria-selected="onglet === 'portefeuille'" @click="onglet = 'portefeuille'"><Icone nom="cheque" />Chèques et LCN en portefeuille</button>
      <button type="button" role="tab" class="bascule" :class="{ on: onglet === 'fournisseurs' }" :aria-selected="onglet === 'fournisseurs'" @click="onglet = 'fournisseurs'"><Icone nom="fournisseurs" />Paiements fournisseurs</button>
    </div>
    <div v-if="error" class="inline-error">{{ error }}</div>
    <div class="card"><div class="tablewrap"><table>
      <thead><tr><th>Date</th><th>{{ sens === 'client' ? 'Client' : 'Fournisseur' }}</th><th>Mode</th><th>Référence</th><th>Échéance</th><th>Factures</th><th class="num">Montant</th><th>Statut</th><th></th></tr></thead>
      <tbody>
        <tr v-for="x in regs || []" :key="x.id">
          <td>{{ fdate(x.date) }}</td><td><b>{{ x.tiers_nom }}</b></td><td>{{ MODES[x.mode] }}</td><td class="mono">{{ x.reference }} <span class="sub-note">{{ x.banque }}</span><div v-if="x.compte_nom" class="sub-note">→ {{ x.compte_nom }}</div></td>
          <td :style="{ color: x.statut === 'en_portefeuille' && x.echeance && x.echeance <= today() ? 'var(--red)' : '' }">{{ fdate(x.echeance) }}</td>
          <td class="mono" style="font-size:12px">{{ x.documents || (x.impute < x.montant ? 'acompte' : '') }}</td>
          <td class="num mono"><b>{{ fmt(x.montant) }}</b></td>
          <td><span class="pill" :class="{ encaisse: 'done', en_portefeuille: 'pending', impaye: 'overdue' }[x.statut]">{{ STATUT_REGLEMENT[x.statut] }}</span></td>
          <td class="actions" style="white-space:nowrap">
            <template v-if="can('reglements', 'modifier')">
              <button v-if="x.statut === 'en_portefeuille'" class="btn ghost small" @click="statut(x, 'encaisse')">Encaissé</button>
              <button v-if="x.statut !== 'impaye' && ['cheque', 'lcn'].includes(x.mode)" class="btn ghost small" @click="statut(x, 'impaye')">Impayé</button>
            </template>
            <router-link class="btn ghost small" :to="`/releve/${sens}/${x.client_id || x.fournisseur_id}`">Relevé</router-link>
            <button v-if="can('reglements', 'supprimer')" class="btn danger small" @click="supprimer(x)">✕</button>
          </td>
        </tr>
        <tr v-if="regs && !regs.length"><td colspan="9" class="empty-state">Aucun règlement.</td></tr>
        <tr v-else class="totals"><td colspan="6">Total</td><td class="num mono">{{ fmt(total) }}</td><td colspan="2"></td></tr>
      </tbody>
    </table></div></div>

    <Modal v-if="remise" title="Chèque ou LCN encaissé" submit-label="Encaissé" :on-submit="confirmerRemise" @close="remise = null">
      <p>{{ MODES[remise.x.mode] }} {{ remise.x.reference }} de {{ remise.x.tiers_nom }} — <b>{{ fmt(remise.x.montant) }} Dhs</b></p>
      <div class="field-row"><label>Date</label><input v-model="remise.date" type="date" required></div>
      <div class="field-row"><label>Compte</label><select v-model="remise.compte_id"><option :value="null">— Ne pas passer en banque —</option><option v-for="c in comptes" :key="c.id" :value="c.id">{{ c.nom }}</option></select></div>
    </Modal>
    <Modal v-if="modal" wide :title="r.sens === 'client' ? 'Encaissement client' : 'Paiement fournisseur'" :on-submit="enregistrer" @close="modal = false">
      <div class="grid2">
        <div class="field-row"><label>{{ r.sens === 'client' ? 'Client' : 'Fournisseur' }}</label><select v-model="r.tiers" required><option value="">— Choisir —</option><option v-for="t in tiersListe" :key="t.id" :value="t.id">{{ t.nom }} · solde {{ fmt(t.solde) }}</option></select></div>
        <div class="field-row"><label>Date</label><input v-model="r.date" type="date"></div>
        <div class="field-row"><label>Mode</label><select v-model="r.mode"><option v-for="(l, k) in MODES" :key="k" :value="k">{{ l }}</option></select></div>
        <div class="field-row"><label>Montant</label><input v-model="r.montant" type="number" min="0.01" step="0.01" required></div>
        <template v-if="['cheque', 'lcn', 'virement'].includes(r.mode)">
          <div class="field-row"><label>{{ r.mode === 'virement' ? 'Référence' : 'N° ' + (r.mode === 'lcn' ? 'de l\'effet' : 'du chèque') }}</label><input v-model="r.reference" :required="r.mode !== 'virement'"></div>
          <div class="field-row"><label>Banque</label><input v-model="r.banque"></div>
        </template>
        <div v-if="['cheque', 'lcn'].includes(r.mode)" class="field-row"><label>Échéance</label><input v-model="r.echeance" type="date" :required="r.mode === 'lcn'"></div>
        <div v-if="comptes.length" class="field-row"><label>{{ ['cheque', 'lcn'].includes(r.mode) && r.sens === 'client' ? 'Compte de remise' : 'Compte' }}</label>
          <select v-model="r.compte_id"><option :value="null">— Ne pas passer en banque —</option><option v-for="c in comptes" :key="c.id" :value="c.id">{{ c.nom }}</option></select>
          <span v-if="['cheque', 'lcn'].includes(r.mode) && r.sens === 'client'" class="sub-note" style="margin-left:8px">passé en banque à l'encaissement</span></div>
      </div>
      <h3 style="font-size:14px;margin:14px 0 6px">Imputation sur les factures</h3>
      <table v-if="ouvertes.length"><thead><tr><th>Facture</th><th>Date</th><th>Échéance</th><th class="num">Reste</th><th class="num">Imputé</th></tr></thead>
        <tbody><tr v-for="f in ouvertes" :key="f.id"><td class="mono">{{ f.numero }}</td><td>{{ fdate(f.date) }}</td><td>{{ fdate(f.echeance) }}</td><td class="num mono">{{ fmt(f.reste) }}</td>
          <td class="num"><input v-model="imput[f.id]" type="number" min="0" :max="f.reste" step="0.01" style="width:110px;text-align:right" :aria-label="'Imputé sur ' + f.numero"></td></tr></tbody></table>
      <p v-else class="sub-note">{{ r.tiers ? 'Aucune facture ouverte : le règlement sera enregistré comme acompte.' : 'Choisis d\'abord le tiers.' }}</p>
      <p v-if="ouvertes.length && Number(r.montant) > totalImpute + 0.004" class="sub-note">{{ fmt(Number(r.montant) - totalImpute) }} Dhs resteront en acompte.</p>
    </Modal>
  </div>
</template>
