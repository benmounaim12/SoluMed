<script setup>
// Création rapide d'un matériau depuis une liste déroulante (voyage, caisse…) : renvoie le matériau créé
import { ref, onMounted } from 'vue';
import { api } from '../api.js';
import { can } from '../store.js';
import { UNITES_MATERIAU } from '../utils.js';
import Modal from './Modal.vue';

const emit = defineEmits(['close', 'cree']);
const couts = can('prix_achat', 'voir');
const carrieres = ref([]);
const m = ref({ code: '', libelle: '', unite: 'm3', prix_vente_m3: '', prix_achat_m3: '', carriere_id: '', taux_tva: 20, actif: true });
onMounted(async () => { if (can('fournisseurs', 'voir')) carrieres.value = (await api.get('/fournisseurs').catch(() => [])).filter((f) => f.actif); });
// Code proposé à partir du libellé (ex. « Tout-venant 0/31,5 » → TV-0315), modifiable
function proposerCode() {
  if (m.value.codeTouche) return;
  const mots = m.value.libelle.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  const lettres = mots.filter((w) => /^[A-Z]/.test(w)).map((w) => w.slice(0, mots.length > 2 ? 1 : 3)).join('').slice(0, 4);
  const chiffres = mots.filter((w) => /^\d/.test(w)).join('').slice(0, 4);
  m.value.code = [lettres, chiffres].filter(Boolean).join('-');
}
async function enregistrer() {
  const r = await api.post('/materiaux', { ...m.value, carriere_id: m.value.carriere_id || null });
  emit('cree', { ...m.value, ...r, id: r.id });
}
</script>

<template>
  <Modal title="Nouveau matériau" :on-submit="enregistrer" @close="emit('close')">
    <div class="field-row"><label>Libellé</label><input v-model="m.libelle" required maxlength="200" placeholder="Tout-venant 0/31,5, sable de concassage, ciment CPJ 45…" @input="proposerCode"></div>
    <div class="field-row"><label>Code</label><input v-model="m.code" required maxlength="30" placeholder="TV-0315" @input="m.codeTouche = true"></div>
    <div class="field-row"><label>Unité</label><select v-model="m.unite"><option v-for="(l, k) in UNITES_MATERIAU" :key="k" :value="k">{{ l }}</option></select></div>
    <div class="field-row"><label>Prix de vente HT</label><input v-model="m.prix_vente_m3" type="number" min="0" step="0.01" style="width:130px"><span class="sub-note" style="margin-left:6px">par {{ UNITES_MATERIAU[m.unite].toLowerCase() }}</span></div>
    <div v-if="couts" class="field-row"><label>Prix d'achat HT</label><input v-model="m.prix_achat_m3" type="number" min="0" step="0.01" style="width:130px"></div>
    <div v-if="carrieres.length" class="field-row"><label>Carrière / fournisseur</label><select v-model="m.carriere_id"><option value="">—</option><option v-for="c in carrieres" :key="c.id" :value="c.id">{{ c.nom }}</option></select></div>
    <div class="field-row"><label>TVA %</label><input v-model="m.taux_tva" type="number" min="0" max="100" style="width:80px"></div>
  </Modal>
</template>
