<script setup>
import { reactive, watch } from 'vue';
import { api } from '../api.js';
import { state, can, notify } from '../store.js';
import { useData } from '../composables.js';

const { data, error } = useData(() => api.get('/parametres'));
const p = reactive({});
watch(data, (d) => { if (d) Object.assign(p, d); }, { immediate: true });
const CHAMPS = [['raison_sociale', 'Raison sociale'], ['activite', 'Activité'], ['adresse', 'Adresse'], ['ville', 'Ville'], ['telephone', 'Téléphone'], ['email', 'Email'],
  ['ice', 'ICE'], ['identifiant_fiscal', 'Identifiant fiscal (IF)'], ['rc', 'Registre de commerce (RC)'], ['patente', 'Patente'], ['cnss', 'CNSS'], ['banque', 'Banque'], ['rib', 'RIB']];
async function enregistrer() {
  try { await api.put('/parametres', p); state.me.societe.raison_sociale = p.raison_sociale; notify('Paramètres enregistrés.'); } catch (e) { notify(e.message); }
}
</script>
<template>
  <div class="page active">
    <div class="page-head"><div><h1>Paramètres de la société</h1><div class="sub">Ces informations figurent sur les devis, BL, factures, avoirs et tickets.</div></div>
      <div><button v-if="can('parametres', 'modifier')" class="btn amber" @click="enregistrer">Enregistrer</button></div></div>
    <div v-if="error" class="inline-error">{{ error }}</div>
    <div class="card" style="padding:8px 18px">
      <div class="grid2"><div v-for="[k, l] in CHAMPS" :key="k" class="field-row"><label>{{ l }}</label><input v-model="p[k]" :disabled="!can('parametres', 'modifier')"></div></div>
      <div class="field-row"><label>Pied de document</label><input v-model="p.pied_document" :disabled="!can('parametres', 'modifier')" placeholder="Conditions de vente, mentions…"></div>
      <div class="grid2">
        <div class="field-row"><label>TVA par défaut %</label><input v-model="p.tva_defaut" type="number" step="0.01" style="width:90px" :disabled="!can('parametres', 'modifier')"></div>
        <div class="field-row"><label>Validité des devis (j)</label><input v-model="p.validite_devis_j" type="number" style="width:90px" :disabled="!can('parametres', 'modifier')"></div>
      </div>
      <div class="grid2">
        <div class="field-row"><label>Atelier : taux horaire HT</label><input v-model="p.taux_horaire_atelier" type="number" min="0" step="0.01" style="width:110px" :disabled="!can('parametres', 'modifier')"><span class="sub-note" style="margin-left:8px">facturé au client</span></div>
        <div v-if="can('prix_achat', 'voir')" class="field-row"><label>Atelier : coût horaire</label><input v-model="p.cout_horaire_atelier" type="number" min="0" step="0.01" style="width:110px" :disabled="!can('parametres', 'modifier')"><span class="sub-note" style="margin-left:8px">coût interne (salaires)</span></div>
      </div>
      <div class="field-row" style="border-bottom:none"><label>Vente sans stock</label><input type="checkbox" v-model="p.vente_sans_stock" :disabled="!can('parametres', 'modifier')">
        <span class="sub-note" style="margin-left:8px">Autoriser une livraison au-delà du stock (réservé aux rôles ayant le droit « Dérogations »).</span></div>
    </div>
  </div>
</template>
