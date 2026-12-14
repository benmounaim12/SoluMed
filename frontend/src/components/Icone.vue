<script setup>
import { ICONES } from '../icones.js';
defineProps({ nom: { type: String, required: true }, taille: { type: Number, default: 20 }, trait: { type: Number, default: 1.9 } });
</script>
<template>
  <svg :width="taille" :height="taille" viewBox="0 0 24 24" fill="none" stroke="currentColor" :stroke-width="trait" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="ICONES[nom] || ICONES.articles"></svg>
</template>
