<script setup>
// Banque et caisse : comptes, opérations (règlements encaissés automatiquement, frais, agios, virements…), rapprochement avec le relevé.
import { ref, computed, watch, onMounted } from 'vue';
import Modal from '../components/Modal.vue';
import Icone from '../components/Icone.vue';
import { api, qs } from '../api.js';
import { can, notify, confirmDialog } from '../store.js';
import { fmt, fdate, today, downloadCSV } from '../utils.js';

const MODES_OP = ['virement', 'chèque', 'prélèvement', 'LCN', 'espèces', 'carte'];
const VUES = [['toutes', 'Opérations'], ['rapprocher', 'À rapprocher'], ['rapprochees', 'Rapprochées']];
const comptes = ref([]), compte = ref(null), data = ref(null), natures = ref([]), charge = ref(false);
const vue = ref('toutes'), du = ref(''), au = ref(''), recherche = ref(''), coches = ref([]), releve = ref(''), soldeReleve = ref('');
const op = ref(null), edCompte = ref(null);
const libNature = (c) => natures.value.find((n) => n.code === c)?.libelle || c;

async function chargerComptes() {
  comptes.value = await api.get('/banque/comptes').catch(() => []); charge.value = true;
  if (compte.value) compte.value = comptes.value.find((c) => c.id === compte.value.id) || null;
  if (!compte.value && comptes.value.length) compte.value = comptes.value.find((c) => c.principal) || comptes.value[0];
}
async function chargerOperations() {
  if (!compte.value) return;
  coches.value = [];
  data.value = await api.get('/banque/operations' + qs({ compte: compte.value.id, du: du.value, au: au.value, q: recherche.value,
    rapproche: vue.value === 'rapprocher' ? '0' : vue.value === 'rapprochees' ? '1' : '' })).catch((e) => { notify(e.message); return null; });
}
let t = null;
watch([compte, vue, du, au], chargerOperations);
watch(recherche, () => { clearTimeout(t); t = setTimeout(chargerOperations, 300); });
const total = computed(() => comptes.value.filter((c) => c.actif).reduce((s, c) => s + Number(c.solde), 0));

// Rapprochement : solde du relevé = solde déjà rapproché + opérations cochées
const ecart = computed(() => {
  const coche = (data.value?.operations || []).filter((o) => coches.value.includes(o.id)).reduce((s, o) => s + (o.sens === 'credit' ? 1 : -1) * Number(o.montant), 0);
  return Math.round((Number(soldeReleve.value) - (Number(compte.value?.solde_rapproche || 0) + coche)) * 100) / 100;
});
async function rapprocher(oui) {
  try { await api.post('/banque/rapprocher', { ids: coches.value, rapproche: oui, releve: releve.value }); notify(oui ? 'Opérations rapprochées.' : 'Rapprochement retiré.'); await chargerComptes(); await chargerOperations(); }
  catch (e) { notify(e.message); }
}

const nouvelle = () => { op.value = { compte_id: compte.value.id, nature: 'frais_bancaires', date_operation: today(), montant: '', libelle: '', mode: 'prélèvement', reference: '', tiers: '', sens: 'debit' }; };
const modifier = (o) => { op.value = { ...o }; };
async function enregistrerOperation() {
  if (op.value.id) await api.put('/banque/operations/' + op.value.id, op.value); else await api.post('/banque/operations', op.value);
  await chargerComptes(); await chargerOperations();
}
async function annulerOperation() {
  const o = op.value;
  if (!(await confirmDialog(`Annuler l'opération « ${o.libelle} » ?${o.virement_id ? ' Le virement est annulé sur les deux comptes.' : ''}`, 'Annuler l\'opération'))) return;
  try { await api.del('/banque/operations/' + o.id); op.value = null; await chargerComptes(); await chargerOperations(); } catch (e) { notify(e.message); }
}
async function enregistrerCompte() {
  const r = edCompte.value.id ? await api.put('/banque/comptes/' + edCompte.value.id, edCompte.value) : await api.post('/banque/comptes', edCompte.value);
  await chargerComptes(); compte.value = comptes.value.find((c) => c.id === r.id);
}
const exporter = () => downloadCSV(`banque-${compte.value.nom}.csv`, [['Date', 'Libellé', 'Nature', 'Tiers', 'Mode', 'Référence', 'Débit', 'Crédit', 'Solde', 'Rapproché'],
  ...(data.value?.operations || []).filter((o) => !o.annulee).map((o) => [o.date_operation, o.libelle, libNature(o.nature), o.client_nom || o.fournisseur_nom || o.tiers, o.mode, o.reference,
    o.sens === 'debit' ? o.montant : '', o.sens === 'credit' ? o.montant : '', o.solde, o.rapproche ? 'oui' : ''])]);
onMounted(async () => { natures.value = await api.get('/banque/natures').catch(() => []); await chargerComptes(); });
</script>
<template>
  <div class="page active">
    <div class="page-head">
      <div><h1>Banque et caisse</h1><div class="sub">Les règlements encaissés arrivent sur le compte choisi ; frais, agios et virements se saisissent ici ; le rapprochement se fait avec le relevé.</div></div>
      <div>
        <button v-if="compte && can('banque', 'exporter')" class="btn ghost" @click="exporter">Exporter</button>
        <button v-if="can('banque', 'creer')" class="btn ghost" @click="edCompte = { type: 'banque', solde_initial: 0, date_solde_initial: today(), principal: !comptes.length }">+ Compte</button>
        <button v-if="can('banque', 'creer') && compte" class="btn amber" @click="nouvelle"><Icone nom="plus" :taille="17" /> Opération</button>
      </div>
    </div>

    <div v-if="!comptes.length && charge" class="card empty-state">Aucun compte. Ajoute les comptes bancaires et la caisse avec leur solde de départ.</div>
    <div class="comptes">
      <button v-for="c in comptes" :key="c.id" type="button" class="compte" :class="{ on: compte?.id === c.id, off: !c.actif }" @click="compte = c">
        <span class="sub-note">{{ c.type === 'caisse' ? 'Caisse' : c.banque || 'Banque' }}{{ c.principal ? ' · principal' : '' }}<span v-if="c.a_rapprocher" class="pill pending" style="margin-left:6px">{{ c.a_rapprocher }} à rapprocher</span></span>
        <b>{{ c.nom }}</b>
        <span class="mono solde" :style="{ color: c.solde < 0 ? 'var(--red)' : '' }">{{ fmt(c.solde) }} Dhs</span>
        <span v-if="c.type === 'banque'" class="sub-note">rapproché : {{ fmt(c.solde_rapproche) }}{{ c.dernier_rapprochement ? ' au ' + fdate(c.dernier_rapprochement) : '' }}</span>
      </button>
      <div v-if="comptes.length > 1" class="compte total"><span class="sub-note">Trésorerie totale</span><b>Tous les comptes actifs</b><span class="mono solde">{{ fmt(total) }} Dhs</span></div>
    </div>

    <div v-if="compte" class="card" style="padding:14px 16px">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap">
        <div><h3 style="margin:0">{{ compte.nom }}</h3><div class="sub-note">{{ [compte.agence, compte.rib && 'RIB ' + compte.rib, `solde de départ ${fmt(compte.solde_initial)} au ${fdate(compte.date_solde_initial)}`].filter(Boolean).join(' · ') }}
          <button v-if="can('banque', 'modifier')" class="link-btn" @click="edCompte = { ...compte }">modifier</button></div></div>
        <div class="bascules" style="margin:0"><button v-for="[k, l] in VUES" :key="k" type="button" class="bascule" :class="{ on: vue === k }" @click="vue = k">{{ l }}</button></div>
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin:12px 0">
        <label class="sub-note">Du <input v-model="du" type="date"></label><label class="sub-note">au <input v-model="au" type="date"></label>
        <input v-model="recherche" placeholder="Libellé, n° de chèque, tiers" style="flex:1;min-width:220px;padding:8px 10px">
      </div>
      <div v-if="data && data.ouverture != null" class="kpi-row" style="margin-bottom:12px">
        <div class="kpi"><div class="label">Solde au début</div><div class="value mono">{{ fmt(data.ouverture) }}</div></div>
        <div class="kpi"><div class="label">Entrées</div><div class="value mono" style="color:var(--green)">{{ fmt(data.entrees) }}</div></div>
        <div class="kpi"><div class="label">Sorties</div><div class="value mono" style="color:var(--red)">{{ fmt(data.sorties) }}</div></div>
        <div class="kpi"><div class="label">Solde à la fin</div><div class="value mono">{{ fmt(data.cloture) }}</div></div>
      </div>
      <div v-if="vue === 'rapprocher'" class="info-box" style="margin-bottom:10px">
        Coche les opérations que tu retrouves sur le relevé de la banque.
        Solde du relevé : <input v-model="soldeReleve" type="number" step="0.01" style="width:140px" aria-label="Solde du relevé">
        <template v-if="soldeReleve !== ''"> · écart <b :style="{ color: Math.abs(ecart) > 0.004 ? 'var(--red)' : 'var(--green)' }">{{ fmt(ecart) }}</b></template>
        <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap"><input v-model="releve" placeholder="Référence du relevé (ex. relevé 11/2026)" maxlength="60" style="min-width:260px">
          <button class="btn amber small" :disabled="!coches.length" @click="rapprocher(true)">Rapprocher {{ coches.length || '' }} opération(s)</button></div>
      </div>
      <div class="tablewrap"><table>
        <thead><tr><th v-if="vue !== 'toutes'"></th><th>Date</th><th>Libellé</th><th>Nature</th><th>Tiers</th><th class="num">Débit</th><th class="num">Crédit</th><th v-if="data?.ouverture != null" class="num">Solde</th><th></th></tr></thead>
        <tbody>
          <tr v-for="o in data?.operations || []" :key="o.id" :style="o.annulee ? 'opacity:.45;text-decoration:line-through' : ''">
            <td v-if="vue !== 'toutes'"><input v-if="!o.annulee" v-model="coches" type="checkbox" :value="o.id" :aria-label="'Cocher ' + o.libelle"></td>
            <td>{{ fdate(o.date_operation) }}</td>
            <td><b>{{ o.libelle }}</b><div class="sub-note">{{ [o.mode, o.reference && 'n° ' + o.reference, o.compte_lie && (o.sens === 'debit' ? '→ ' : '← ') + o.compte_lie].filter(Boolean).join(' · ') }}</div></td>
            <td class="sub-note">{{ libNature(o.nature) }}</td>
            <td>{{ o.client_nom || o.fournisseur_nom || o.tiers || '—' }}</td>
            <td class="num mono" style="color:var(--red)">{{ o.sens === 'debit' ? fmt(o.montant) : '' }}</td>
            <td class="num mono" style="color:var(--green)">{{ o.sens === 'credit' ? fmt(o.montant) : '' }}</td>
            <td v-if="data?.ouverture != null" class="num mono">{{ fmt(o.solde) }}</td>
            <td style="white-space:nowrap"><span v-if="o.rapproche" class="pill done" :title="o.releve || ''">✓ relevé</span>
              <button v-else-if="!o.reglement_id && !o.annulee && can('banque', 'modifier')" class="link-btn" @click="modifier(o)">modifier</button></td>
          </tr>
          <tr v-if="data && !data.operations.length"><td colspan="9" class="empty-state">Aucune opération.</td></tr>
        </tbody>
      </table></div>
      <div v-if="vue === 'rapprochees' && coches.length" style="margin-top:8px"><button class="btn ghost small" @click="rapprocher(false)">Retirer {{ coches.length }} opération(s) du rapprochement</button></div>
    </div>

    <Modal v-if="op" :title="op.id ? 'Modifier l\'opération' : 'Nouvelle opération'" :on-submit="enregistrerOperation" @close="op = null">
      <div class="field-row"><label>Nature</label><select v-model="op.nature" :disabled="!!op.virement_id" required>
        <optgroup label="Sorties"><option v-for="n in natures.filter((x) => x.sens === 'debit')" :key="n.code" :value="n.code">{{ n.libelle }}</option></optgroup>
        <optgroup label="Entrées"><option v-for="n in natures.filter((x) => x.sens === 'credit')" :key="n.code" :value="n.code">{{ n.libelle }}</option></optgroup>
        <optgroup label="Autres"><option v-for="n in natures.filter((x) => !x.sens)" :key="n.code" :value="n.code">{{ n.libelle }}</option></optgroup></select></div>
      <div v-if="op.nature === 'virement_interne' && !op.id" class="field-row"><label>Vers le compte</label><select v-model="op.compte_destination_id" required>
        <option v-for="c in comptes.filter((x) => x.id !== op.compte_id && x.actif)" :key="c.id" :value="c.id">{{ c.nom }}</option></select></div>
      <div v-if="op.nature === 'impaye'" class="field-row"><label>Sens</label><select v-model="op.sens"><option value="debit">Sortie</option><option value="credit">Entrée</option></select></div>
      <div class="field-row"><label>Date</label><input v-model="op.date_operation" type="date" required></div>
      <div class="field-row"><label>Montant</label><input v-model="op.montant" type="number" min="0.01" step="0.01" required style="width:150px"></div>
      <div v-if="op.nature !== 'virement_interne'" class="field-row"><label>Libellé</label><input v-model="op.libelle" maxlength="200" :placeholder="libNature(op.nature)"></div>
      <div class="field-row"><label>Mode</label><select v-model="op.mode"><option :value="null">—</option><option v-for="m in MODES_OP" :key="m">{{ m }}</option></select></div>
      <div class="field-row"><label>Référence</label><input v-model="op.reference" maxlength="60" placeholder="n° de chèque, de virement…"></div>
      <div v-if="op.nature !== 'virement_interne'" class="field-row"><label>Tiers</label><input v-model="op.tiers" maxlength="200" placeholder="banque, associé, administration…"></div>
      <button v-if="op.id && can('banque', 'supprimer')" type="button" class="btn danger small" style="margin-top:10px" @click="annulerOperation">Annuler l'opération</button>
    </Modal>

    <Modal v-if="edCompte" :title="edCompte.id ? 'Modifier le compte' : 'Nouveau compte'" :on-submit="enregistrerCompte" @close="edCompte = null">
      <div class="bascules" style="margin-top:0"><button type="button" class="bascule" :class="{ on: edCompte.type === 'banque' }" @click="edCompte.type = 'banque'">Compte bancaire</button>
        <button type="button" class="bascule" :class="{ on: edCompte.type === 'caisse' }" @click="edCompte.type = 'caisse'">Caisse</button></div>
      <div class="field-row"><label>Nom</label><input v-model="edCompte.nom" required maxlength="120" :placeholder="edCompte.type === 'caisse' ? 'Caisse magasin' : 'Attijariwafa — compte courant'"></div>
      <template v-if="edCompte.type === 'banque'">
        <div class="field-row"><label>Banque</label><input v-model="edCompte.banque" maxlength="80"></div>
        <div class="field-row"><label>Agence</label><input v-model="edCompte.agence" maxlength="80"></div>
        <div class="field-row"><label>RIB (24 chiffres)</label><input v-model="edCompte.rib" maxlength="30" inputmode="numeric"></div>
      </template>
      <div class="field-row"><label>Solde de départ</label><input v-model="edCompte.solde_initial" type="number" step="0.01" style="width:150px"></div>
      <div class="field-row"><label>À la date du</label><input v-model="edCompte.date_solde_initial" type="date"></div>
      <div class="field-row"><label>Principal</label><input v-model="edCompte.principal" type="checkbox"><span class="sub-note" style="margin-left:8px">proposé par défaut sur les règlements</span></div>
      <div v-if="edCompte.id" class="field-row"><label>Actif</label><input v-model="edCompte.actif" type="checkbox"></div>
    </Modal>
  </div>
</template>
<style scoped>
.comptes{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px;margin-bottom:16px}
.compte{display:flex;flex-direction:column;gap:4px;text-align:left;background:#fff;border:2px solid var(--hairline);border-radius:12px;padding:14px 16px;cursor:pointer;font:inherit;color:inherit}
.compte.on{border-color:#161B22;box-shadow:0 4px 14px rgba(18,23,30,.08)}
.compte.off{opacity:.55}
.compte.total{background:var(--navy-900);color:#fff;border-color:var(--navy-900);cursor:default}
.compte.total .sub-note{color:#B8C1CC}
.solde{font-size:20px;font-weight:700}
</style>
