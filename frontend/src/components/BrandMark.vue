<script setup>
defineProps({ height: { type: Number, default: 30 }, clair: { type: Boolean, default: false } });
</script>
<template>
  <!-- Symbole de la charte « Chantier » : écrou hexagonal jaune -->
  <svg :height="height" :width="height" viewBox="0 0 64 64" role="img" aria-label="Solution Med">
    <path d="M32 4l24 14v28L32 60 8 46V18z" fill="#FFC20E" stroke="#111" stroke-width="3"/>
    <circle cx="32" cy="32" r="11" fill="#111"/>
  </svg>
</template>
