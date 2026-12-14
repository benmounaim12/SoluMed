<script setup>
defineProps({ height: { type: Number, default: 30 }, clair: { type: Boolean, default: false } });
</script>
<template>
  <!-- Monogramme « SM » du logo Solution Med (version blanche pour les fonds sombres) -->
  <img :src="clair ? '/logo-sm-noir.png' : '/logo-sm-blanc.png'" :style="{ height: height + 'px', width: 'auto', display: 'block' }" alt="Solution Med">
</template>
