<template>
  <!-- Suivi GPS : ouvre le lien de suivi du véhicule s'il est renseigné ; sinon la plateforme Allo GPS,
       en copiant l'immatriculation pour la retrouver tout de suite dans la recherche de la plateforme -->
  <a :class="compact ? 'gps-mini' : 'btn'" :href="lien" target="_blank" rel="noopener noreferrer" :title="titre" :aria-label="titre" @click="copier">
    <svg :width="compact ? 15 : 17" :height="compact ? 15 : 17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>
    <template v-if="!compact">{{ vehicule ? 'Voir sur le GPS' : 'Suivi GPS' }}</template>
  </a>
</template>
<script setup>
import { computed } from 'vue';
import { GPS_URL } from '../utils.js';
import { notify } from '../store.js';

const props = defineProps({ vehicule: Object, compact: Boolean });
const lien = computed(() => props.vehicule?.lien_gps || GPS_URL);
const titre = computed(() => (!props.vehicule ? 'Ouvrir le suivi GPS (Allo GPS)'
  : props.vehicule.lien_gps ? `Suivi GPS de ${props.vehicule.immatriculation || 'ce véhicule'}`
    : `Ouvrir Allo GPS et copier l'immatriculation ${props.vehicule.immatriculation || ''}`));
async function copier() {
  const immat = props.vehicule?.immatriculation;
  if (!immat || props.vehicule.lien_gps) return;
  let ok = false;
  try { await navigator.clipboard.writeText(immat); ok = true; } catch {
    try { const t = document.createElement('textarea'); t.value = immat; document.body.appendChild(t); t.select(); ok = document.execCommand('copy'); t.remove(); } catch { ok = false; }
  }
  notify(ok ? `Immatriculation ${immat} copiée. Dans Allo GPS, cliquez dans la recherche de véhicule et collez-la (Ctrl+V).`
    : `Dans Allo GPS, recherchez le véhicule ${immat}.`);
}
</script>
<style scoped>
.gps-mini { display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px; border-radius: 8px; border: 1px solid var(--hairline); color: var(--ink); background: #fff; vertical-align: middle; }
.gps-mini:hover { border-color: var(--ink); }
</style>
