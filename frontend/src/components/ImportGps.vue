<script setup>
// Import des camions depuis Allo GPS : on colle la liste copiée depuis la plateforme (page des documents ou tableau de bord),
// l'application reconnaît immatriculation, marque, boîtier GPS et kilométrage, montre ce qui sera créé ou complété, puis importe.
import { ref, computed } from 'vue';
import Modal from './Modal.vue';
import { api } from '../api.js';
import { notify } from '../store.js';
import { qte } from '../utils.js';

const emit = defineEmits(['close', 'done']);
const texte = ref(''), plan = ref(null), coches = ref({}), erreur = ref('');
const cle = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// Immatriculations marocaines (12345-A-6, 35223-D-40) et provisoires (970601 WW)
const RE_VEHICULE = /^\s*(\d{1,6}\s*-\s*[A-Z؀-ۿ]{1,2}\s*-\s*\d{1,2}|\d{3,7}\s*WW)\b\s*(.*)$/i;

function analyserTexte(t) {
  const lignes = t.replace(/\r/g, '').split('\n');
  const out = new Map();
  let courant = null;
  lignes.forEach((brute, i) => {
    const m = RE_VEHICULE.exec(brute);
    if (m) {
      const immat = m[1].replace(/\s+/g, ' ').replace(/\s*-\s*/g, '-').toUpperCase();
      const reste = m[2].split('\t')[0].replace(/\[.*$/, '').replace(/\s+\d+\s+\d+\s*$/, '').trim();
      const gps = /(?:documents_details|attach_device)\/(\d{6,})/.exec(brute);
      const k = cle(immat);
      courant = out.get(k) || { immatriculation: immat, marque: '', gps_id: null, compteur_km: null };
      if (reste && !courant.marque) courant.marque = reste.slice(0, 60);
      if (gps) courant.gps_id = gps[1];
      out.set(k, courant);
      return;
    }
    // Tableau de bord : le compteur kilométrique est une ligne numérique suivie de « Kms »
    // (« Kms » avec majuscule : le compteur ; « kms » en minuscules : le trajet du jour)
    const suivante = lignes.slice(i + 1).find((x) => x.trim() !== '') || '';
    const mk = /^\s*(\d+(?:[.,]\d+)?)\s*(Kms)?\s*$/.exec(brute);
    if (courant && mk && (mk[2] || suivante.trim() === 'Kms')) {
      const km = Number(mk[1].replace(',', '.'));
      if (km > 0 && courant.compteur_km == null) courant.compteur_km = km;
    }
  });
  return [...out.values()];
}

const reconnus = computed(() => analyserTexte(texte.value));
async function analyser() {
  erreur.value = ''; plan.value = null;
  if (!reconnus.value.length) { erreur.value = 'Aucune immatriculation reconnue dans le texte collé.'; return; }
  try {
    plan.value = (await api.post('/camions/import-gps', { lignes: reconnus.value, simulation: true })).plan;
    coches.value = Object.fromEntries(plan.value.map((l) => [l.immatriculation, l.action !== 'identique']));
  } catch (e) { erreur.value = e.message; }
}
async function importer() {
  const lignes = plan.value.filter((l) => coches.value[l.immatriculation] && l.action !== 'identique')
    .map(({ immatriculation, marque, gps_id, compteur_km }) => ({ immatriculation, marque, gps_id, compteur_km }));
  if (!lignes.length) throw new Error('Aucune ligne cochée à importer.');
  const r = await api.post('/camions/import-gps', { lignes });
  notify(`${r.crees} camion(s) créé(s), ${r.completes} complété(s).`);
}
const LIBELLES = { creer: 'Nouveau camion', completer: 'Compléter', identique: 'Déjà à jour' };
</script>
<template>
  <Modal title="Importer les camions depuis Allo GPS" wide submit-label="Importer" :hide-submit="!plan" :on-submit="importer" @close="emit('close')" @done="emit('done')">
    <template v-if="!plan">
      <p class="sub" style="margin-top:0">Dans Allo GPS, sélectionnez la liste des véhicules (page des documents ou tableau de bord), copiez-la et collez-la ici.
        Les immatriculations, marques, numéros de boîtier GPS et kilométrages sont reconnus automatiquement.</p>
      <textarea v-model="texte" rows="12" style="width:100%;font-family:var(--mono, monospace);font-size:12px" placeholder="35223-D-40 VOLVO 400	0	0	Détails …&#10;29307-B-40 VOLVO FM …"></textarea>
      <div style="display:flex;align-items:center;gap:10px;margin-top:8px"><span class="sub-note">{{ reconnus.length }} véhicule(s) reconnu(s).</span>
        <button type="button" class="btn amber" style="margin-left:auto" :disabled="!reconnus.length" @click="analyser">Analyser</button></div>
      <div v-if="erreur" class="modal-error" style="padding:6px 0 0">{{ erreur }}</div>
    </template>
    <template v-else>
      <p class="sub" style="margin-top:0">Vérifiez avant d'importer. Décochez ce qui n'est pas un camion de livraison (véhicule de service, par exemple). Les camions existants sont reconnus par leur immatriculation.</p>
      <div class="tablewrap"><table>
        <thead><tr><th></th><th>Immatriculation</th><th>Marque / modèle</th><th>Boîtier GPS</th><th class="num">Kilométrage</th><th>Action</th></tr></thead>
        <tbody><tr v-for="l in plan" :key="l.immatriculation" :style="l.action === 'identique' ? 'opacity:.55' : ''">
          <td><input v-model="coches[l.immatriculation]" type="checkbox" :disabled="l.action === 'identique'" :aria-label="'Importer ' + l.immatriculation"></td>
          <td class="mono"><b>{{ l.immatriculation }}</b></td><td>{{ l.marque || '—' }}</td><td class="mono">{{ l.gps_id || '—' }}</td>
          <td class="num">{{ l.compteur_km != null ? qte(l.compteur_km) + ' km' : '—' }}</td>
          <td><span class="pill" :class="l.action === 'creer' ? 'green' : l.action === 'completer' ? 'amber' : 'muted'">{{ LIBELLES[l.action] }}</span>
            <span v-if="l.camion" class="sub-note"> {{ l.camion.code }}</span></td></tr></tbody>
      </table></div>
      <button type="button" class="link-btn" style="margin-top:8px" @click="plan = null">← Modifier le texte collé</button>
    </template>
  </Modal>
</template>
