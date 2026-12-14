<script setup>
import { ref } from 'vue';
const props = defineProps({
  title: String, wide: Boolean, submitLabel: { type: String, default: 'Enregistrer' },
  hideSubmit: Boolean,
  onSubmit: Function,        // async ; une exception affiche son message et garde la fenêtre ouverte
});
const emit = defineEmits(['close', 'done']);
const error = ref('');
const busy = ref(false);
async function submit() {
  if (!props.onSubmit || busy.value) return;
  error.value = ''; busy.value = true;
  try {
    await props.onSubmit();
    emit('done'); emit('close');
  } catch (e) {
    error.value = e.message || 'Une erreur est survenue.';
  } finally { busy.value = false; }
}
</script>
<template>
  <div class="modal-overlay open" @mousedown.self="emit('close')">
    <form class="modal" :style="{ maxWidth: wide ? '780px' : '520px' }" @submit.prevent="submit">
      <div class="modal-head"><h3>{{ title }}</h3><button type="button" class="close" @click="emit('close')">✕</button></div>
      <div class="modal-body"><slot /></div>
      <div class="modal-error">{{ error }}</div>
      <div class="modal-foot">
        <button type="button" class="btn ghost" @click="emit('close')">{{ hideSubmit ? 'Fermer' : 'Annuler' }}</button>
        <button v-if="!hideSubmit" type="submit" class="btn amber" :disabled="busy">{{ busy ? 'Enregistrement…' : submitLabel }}</button>
      </div>
    </form>
  </div>
</template>
