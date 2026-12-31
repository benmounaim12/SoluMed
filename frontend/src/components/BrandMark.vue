<script setup>
import { brand } from '../brand.js';
defineProps({ height: { type: Number, default: 30 }, clair: { type: Boolean, default: false } });
</script>
<template>
  <!-- Marque de la société (logo-sm : version blanche pour les fonds sombres) -->
  <img :src="clair ? '/logo-sm-noir.png' : '/logo-sm-blanc.png'" :style="{ height: height + 'px', width: 'auto', display: 'block' }" :alt="brand.nom">
</template>
