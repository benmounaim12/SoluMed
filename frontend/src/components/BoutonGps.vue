<template>
  <!-- Suivi GPS des camions et engins : ouvre la plateforme Allo GPS (connexion avec le compte de l'utilisateur) -->
  <a class="btn" :href="GPS_URL" target="_blank" rel="noopener noreferrer" title="Ouvrir le suivi GPS (Allo GPS) dans un nouvel onglet">
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>
    Suivi GPS
  </a>
</template>
<script setup>
import { GPS_URL } from '../utils.js';
</script>
