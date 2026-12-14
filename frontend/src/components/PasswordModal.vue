<script setup>
import { ref } from 'vue';
import Modal from './Modal.vue';
import { api } from '../api.js';
import { notify } from '../store.js';
const emit = defineEmits(['close']);
const ancien = ref(''), nouveau = ref(''), conf = ref('');
async function save() {
  if (nouveau.value !== conf.value) throw new Error('Les deux nouveaux mots de passe ne sont pas identiques.');
  await api.post('/auth/me/password', { ancien: ancien.value, nouveau: nouveau.value });
  notify('Mot de passe modifié.');
}
</script>
<template>
  <Modal title="Changer mon mot de passe" :on-submit="save" submit-label="Modifier" @close="emit('close')">
    <div class="field-row"><label>Mot de passe actuel</label><input type="password" v-model="ancien" autocomplete="current-password" required></div>
    <div class="field-row"><label>Nouveau mot de passe</label><input type="password" v-model="nouveau" autocomplete="new-password" required minlength="8"></div>
    <div class="field-row" style="border-bottom:none"><label>Confirmer</label><input type="password" v-model="conf" autocomplete="new-password" required></div>
    <div class="sub-note">8 caractères minimum.</div>
  </Modal>
</template>
