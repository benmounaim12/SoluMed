<script setup>
import { state } from '../store.js';
function close(v) { const d = state.dialog; state.dialog = null; d.resolve(v); }
</script>
<template>
  <div v-if="state.dialog" class="modal-overlay open" @mousedown.self="close(false)">
    <div class="modal" style="max-width:440px">
      <div class="modal-head"><h3>{{ state.dialog.info ? 'Information' : 'Confirmation' }}</h3></div>
      <div class="modal-body"><p style="font-size:13.5px;line-height:1.5;margin:0 0 10px">{{ state.dialog.message }}</p></div>
      <div class="modal-foot">
        <button v-if="!state.dialog.info" class="btn ghost" @click="close(false)">Annuler</button>
        <button class="btn amber" @click="close(true)">{{ state.dialog.label }}</button>
      </div>
    </div>
  </div>
</template>
