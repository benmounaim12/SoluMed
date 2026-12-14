<script setup>
defineProps({ height: { type: Number, default: 30 }, clair: { type: Boolean, default: false } });
</script>
<template>
  <!-- Symbole de la charte « Atelier & signal » : écrou hexagonal orange -->
  <svg :height="height" :width="height" viewBox="0 0 64 64" role="img" aria-label="Gestion pièces">
    <path d="M32 4l24 14v28L32 60 8 46V18z" :fill="clair ? '#C2410C' : '#F26B1D'"/>
    <circle cx="32" cy="32" r="11" :fill="clair ? '#FFFFFF' : '#12171E'"/>
  </svg>
</template>
