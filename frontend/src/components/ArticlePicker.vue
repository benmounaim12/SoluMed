<script setup>
// Champ de recherche d'article (référence, OEM, code-barres, désignation) avec liste de résultats au clavier.
// Entrée choisit le premier résultat : compatible avec une douchette.
import { ref, watch, nextTick } from 'vue';
import { api, qs } from '../api.js';
import { qte, fmt } from '../utils.js';
const props = defineProps({ placeholder: { type: String, default: 'Référence, OEM, code-barres, désignation…' }, autofocus: Boolean, big: Boolean, prix: { type: String, default: 'vente' } });
const emit = defineEmits(['pick']);
const texte = ref(''), resultats = ref([]), actif = ref(0), input = ref(null);
let t = null, n = 0;
watch(texte, (v) => {
  clearTimeout(t);
  if (v.trim().length < 2) { resultats.value = []; return; }
  t = setTimeout(async () => { const mine = ++n; const r = await api.get('/articles' + qs({ q: v.trim(), limit: 12 })); if (mine === n) { resultats.value = r; actif.value = 0; } }, 180);
});
function choisir(a) { if (!a) return; emit('pick', a); texte.value = ''; resultats.value = []; nextTick(() => input.value?.focus()); }
async function entree() {
  if (resultats.value.length) return choisir(resultats.value[actif.value]);
  if (texte.value.trim().length >= 2) { const r = await api.get('/articles' + qs({ q: texte.value.trim(), limit: 2 })); if (r.length === 1) choisir(r[0]); else resultats.value = r; }
}
const bouge = (d) => { if (resultats.value.length) actif.value = (actif.value + d + resultats.value.length) % resultats.value.length; };
defineExpose({ focus: () => input.value?.focus() });
</script>
<template>
  <div class="picker" :class="{ big }">
    <input ref="input" v-model="texte" :placeholder="placeholder" :autofocus="autofocus" autocomplete="off" aria-label="Rechercher un article"
           @keydown.enter.prevent="entree" @keydown.down.prevent="bouge(1)" @keydown.up.prevent="bouge(-1)" @keydown.esc="resultats = []">
    <div v-if="resultats.length" class="picker-list" role="listbox">
      <div v-for="(a, i) in resultats" :key="a.id" role="option" :aria-selected="i === actif" class="picker-item" :class="{ on: i === actif }" @mousedown.prevent="choisir(a)" @mouseenter="actif = i">
        <b class="mono">{{ a.reference }}</b><span class="picker-des">{{ a.designation }}<small v-if="a.marque"> · {{ a.marque }}</small></span>
        <span class="pill" :class="a.stock <= 0 ? 'overdue' : a.stock <= a.stock_min ? 'pending' : 'done'">stock {{ qte(a.stock) }}</span>
        <span class="mono picker-prix">{{ fmt(prix === 'achat' ? a.prix_achat : a.prix_vente_ttc) }}</span>
      </div>
    </div>
  </div>
</template>
<style scoped>
.picker{position:relative;flex:1;min-width:240px}
.picker input{width:100%;box-sizing:border-box;padding:9px 12px;border:1px solid var(--hairline);border-radius:8px;font-family:'JetBrains Mono',monospace;font-size:14px;background:#fff}
.picker.big input{padding:12px 14px;font-size:17px;border:2px solid var(--ink)}
.picker-list{position:absolute;z-index:60;left:0;right:0;top:calc(100% + 4px);background:#fff;border:1px solid var(--hairline);border-radius:10px;box-shadow:0 12px 30px rgba(0,0,0,.14);max-height:380px;overflow:auto}
.picker-item{display:flex;gap:12px;align-items:center;padding:9px 12px;cursor:pointer;border-bottom:1px solid #EDF0F4}
.picker-item.on{background:#FFF4EC}
.picker-des{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.picker-des small{color:var(--ink-soft)}
.picker-prix{width:90px;text-align:right}
</style>
