<script setup>
import { ref, reactive, computed } from 'vue';
import { api, qs } from '../api.js';
import { can, refresh, notify, confirmDialog } from '../store.js';
import { useData } from '../composables.js';
import { qte, fmt } from '../utils.js';
const famille = ref('');
const { data: familles } = useData(() => api.get('/familles'));
const { data: articles, load } = useData(() => api.get('/articles' + qs({ famille: famille.value, limit: 1000 })));
const comptes = reactive({}), motif = ref('Inventaire'), resultat = ref(null);
const saisis = computed(() => Object.entries(comptes).filter(([, v]) => v !== '' && v != null));
const ecart = (a) => (comptes[a.id] === '' || comptes[a.id] == null ? null : Number(comptes[a.id]) - a.stock);
async function valider() {
  if (!saisis.value.length) return notify('Saisis au moins une quantité comptée.');
  const n = saisis.value.filter(([id]) => ecart((articles.value || []).find((a) => a.id === id)) !== 0).length;
  if (!(await confirmDialog(`${saisis.value.length} article(s) comptés, ${n} écart(s) à enregistrer en mouvements de stock. Continuer ?`, 'Enregistrer l\'inventaire'))) return;
  try {
    resultat.value = await api.post('/stock/inventaire', { motif: motif.value, lignes: saisis.value.map(([article_id, q]) => ({ article_id, quantite_comptee: q })) });
    Object.keys(comptes).forEach((k) => delete comptes[k]); refresh(); load();
  } catch (e) { notify(e.message); }
}
</script>
<template>
  <div class="page active">
    <div class="page-head">
      <div><div class="sub"><router-link to="/stock" class="back-link">← Stock</router-link></div><h1>Inventaire</h1>
        <div class="sub">Saisis les quantités comptées ; seuls les écarts sont enregistrés, en une seule opération, avec le motif.</div></div>
      <div v-if="can('stock', 'modifier')" style="display:flex;gap:8px;align-items:center">
        <input v-model="motif" placeholder="Motif" style="width:220px"><button class="btn amber" @click="valider">Enregistrer {{ saisis.length }} comptage(s)</button></div>
    </div>
    <div v-if="resultat" class="info-box" style="margin-bottom:12px">Inventaire enregistré : {{ resultat.comptes }} article(s) comptés, {{ resultat.ecarts.length }} écart(s).
      <div v-for="e in resultat.ecarts" :key="e.reference">{{ e.reference }} : {{ qte(e.stock_theorique) }} → {{ qte(e.compte) }} ({{ e.ecart > 0 ? '+' : '' }}{{ qte(e.ecart) }}){{ e.valeur != null ? ' · ' + fmt(e.valeur) + ' Dhs' : '' }}</div></div>
    <div class="card" style="padding:12px 16px"><select v-model="famille" @change="load"><option value="">Toutes familles</option><option v-for="x in familles || []" :key="x.id" :value="x.id">{{ x.libelle }}</option></select>
      <button class="btn ghost small no-print" style="margin-left:8px" onclick="window.print()">Imprimer la feuille de comptage</button></div>
    <div class="card"><div class="tablewrap"><table>
      <thead><tr><th>Empl.</th><th>Référence</th><th>Désignation</th><th class="num">Stock théorique</th><th class="num">Compté</th><th class="num">Écart</th></tr></thead>
      <tbody><tr v-for="a in [...(articles || [])].sort((x, y) => (x.emplacement || '').localeCompare(y.emplacement || '') || x.reference.localeCompare(y.reference))" :key="a.id">
        <td>{{ a.emplacement }}</td><td class="mono"><b>{{ a.reference }}</b></td><td>{{ a.designation }}</td><td class="num mono">{{ qte(a.stock) }}</td>
        <td class="num"><input v-model="comptes[a.id]" type="number" min="0" step="1" style="width:90px;text-align:right" :aria-label="'Compté ' + a.reference"></td>
        <td class="num mono" :style="{ color: ecart(a) < 0 ? 'var(--red)' : ecart(a) > 0 ? 'var(--green)' : '' }">{{ ecart(a) == null ? '' : (ecart(a) > 0 ? '+' : '') + qte(ecart(a)) }}</td></tr></tbody>
    </table></div></div>
  </div>
</template>
