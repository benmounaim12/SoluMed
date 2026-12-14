<script setup>
import { api } from '../api.js';
import { useData } from '../composables.js';
import { fdatetime } from '../utils.js';
const { data, error } = useData(() => api.get('/journal?limit=500'));
</script>
<template>
  <div class="page active">
    <div class="page-head"><div><h1>Journal d'activité</h1><div class="sub">Créations, modifications, validations, suppressions et changements de droits.</div></div></div>
    <div v-if="error" class="inline-error">{{ error }}</div>
    <div class="card"><div class="tablewrap"><table>
      <thead><tr><th>Date</th><th>Utilisateur</th><th>Action</th><th>Détail</th></tr></thead>
      <tbody><tr v-for="j in data || []" :key="j.id"><td class="mono">{{ fdatetime(j.date) }}</td><td><span class="tri">{{ j.utilisateur_trigramme || j.utilisateur_nom }}</span></td><td>{{ j.action }}</td><td>{{ j.libelle }}</td></tr></tbody>
    </table></div></div>
  </div>
</template>
