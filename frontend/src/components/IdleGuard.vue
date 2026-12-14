<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue';
import { api } from '../api.js';
import { state } from '../store.js';
import router from '../router.js';

// Déconnexion automatique après 30 minutes sans activité (souris, clavier, toucher, défilement).
// Un avertissement apparaît 30 secondes avant. Le serveur applique la même règle de son côté.
const IDLE_MS = 30 * 60 * 1000, WARN_MS = 30 * 1000, PING_MS = 60 * 1000;
let last = Date.now(), lastPing = Date.now(), timer = null;
const reste = ref(0);           // secondes restantes quand l'avertissement est affiché (0 = masqué)

async function deconnecter() {
  try { await api.post('/auth/logout'); } catch { /* on déconnecte quand même */ }
  state.sessionMsg = 'Tu as été déconnecté après 30 minutes d\'inactivité. Reconnecte-toi pour continuer.';
  state.me = null; router.replace('/');
}
function activite() {
  const now = Date.now();
  if (now - last >= IDLE_MS) return;            // trop tard : la vérification va déconnecter
  last = now; reste.value = 0;
  if (now - lastPing > PING_MS) { lastPing = now; api.get('/auth/ping').catch(() => {}); }   // prolonge la session côté serveur
}
function verifier() {
  const inactif = Date.now() - last;
  if (inactif >= IDLE_MS) { clearInterval(timer); deconnecter(); return; }
  reste.value = inactif >= IDLE_MS - WARN_MS ? Math.ceil((IDLE_MS - inactif) / 1000) : 0;
}
const EVENTS = ['pointerdown', 'mousemove', 'keydown', 'wheel', 'touchstart', 'scroll'];
onMounted(() => { last = Date.now(); lastPing = last; EVENTS.forEach((e) => window.addEventListener(e, activite, { passive: true, capture: true })); timer = setInterval(verifier, 1000); document.addEventListener('visibilitychange', verifier); });
onBeforeUnmount(() => { clearInterval(timer); EVENTS.forEach((e) => window.removeEventListener(e, activite, { capture: true })); document.removeEventListener('visibilitychange', verifier); });
</script>
<template>
  <div v-if="reste > 0" class="idle-warn no-print" role="alert">
    <b>Session inactive.</b> Déconnexion dans {{ reste }} s.
    <button class="btn amber small" @click="activite">Rester connecté</button>
  </div>
</template>
<style scoped>
.idle-warn { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); z-index: 9999; background: #12171E; color: #fff; border: 1px solid #F26B1D; border-radius: 10px; padding: 12px 18px; box-shadow: 0 8px 30px rgba(0,0,0,.35); display: flex; gap: 14px; align-items: center; font-size: 14px; }
</style>
