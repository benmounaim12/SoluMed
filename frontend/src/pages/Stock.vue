<script setup>
import { ref, reactive, watch } from 'vue';
import Modal from '../components/Modal.vue';
import { api, qs } from '../api.js';
import { can, refresh } from '../store.js';
import { useData, useQueryParam } from '../composables.js';
import { fmt, qte, fdatetime } from '../utils.js';

const article = useQueryParam('article');
const { data: mvts, error } = useData(() => api.get('/stock/mouvements' + qs({ article: article.value })));
watch(article, refresh);
const { data: valeur } = useData(() => (can('prix_achat', 'voir') ? api.get('/stock/valeur') : Promise.resolve(null)));

const modal = ref(false), aq = ref(''), choix = ref([]);
const aj = reactive({ article: null, sens: -1, quantite: 1, motif: '' });
watch(aq, async (v) => { choix.value = v.trim().length >= 2 ? await api.get('/articles' + qs({ q: v, limit: 10 })) : []; });
function ouvrir() { Object.assign(aj, { article: null, sens: -1, quantite: 1, motif: '' }); aq.value = ''; modal.value = true; }
async function ajuster() {
  if (!aj.article) throw new Error('Choisis un article.');
  await api.post('/stock/ajustement', { article_id: aj.article.id, quantite: aj.sens * Number(aj.quantite), motif: aj.motif });
  refresh();
}
</script>
<template>
  <div class="page active">
    <div class="page-head">
      <div><h1>Stock</h1><div class="sub">Le stock est la somme des mouvements : réceptions, livraisons, tickets, avoirs et ajustements.</div></div>
      <div><router-link v-if="can('stock', 'modifier')" class="btn ghost" to="/stock/inventaire">Inventaire</router-link>
        <button v-if="can('stock', 'modifier')" class="btn amber" @click="ouvrir">Ajuster le stock</button></div>
    </div>
    <div v-if="valeur" class="kpi-row">
      <div class="kpi"><div class="label">Valeur du stock (coût moyen)</div><div class="value mono">{{ fmt(valeur.valeur) }} Dhs</div></div>
      <div class="kpi"><div class="label">Articles en stock</div><div class="value">{{ valeur.articles_en_stock }}</div></div>
      <div class="kpi"><div class="label">Sous le minimum</div><div class="value">{{ valeur.alertes }}</div></div>
    </div>
    <div v-if="article" class="info-box" style="margin-bottom:10px">Mouvements d'un seul article. <button class="link-btn" @click="article = null">Voir tous les mouvements</button></div>
    <div v-if="error" class="inline-error">{{ error }}</div>
    <div class="card"><div class="tablewrap"><table>
      <thead><tr><th>Date</th><th>Article</th><th>Mouvement</th><th>Document / motif</th><th class="num">Quantité</th><th v-if="article" class="num">Stock après</th><th>Par</th></tr></thead>
      <tbody>
        <tr v-for="m in mvts || []" :key="m.id">
          <td class="mono">{{ fdatetime(m.date) }}</td><td><b class="mono">{{ m.reference }}</b> {{ m.designation }}</td><td>{{ m.type_libelle }}</td>
          <td>{{ m.document_vente || m.document_achat || m.motif }}</td>
          <td class="num mono" :style="{ color: m.quantite < 0 ? 'var(--red)' : 'var(--green)' }">{{ m.quantite > 0 ? '+' : '' }}{{ qte(m.quantite) }}</td>
          <td v-if="article" class="num mono">{{ qte(m.stock_apres) }}</td><td><span class="tri">{{ m.trigramme }}</span></td>
        </tr>
        <tr v-if="mvts && !mvts.length"><td colspan="7" class="empty-state">Aucun mouvement.</td></tr>
      </tbody>
    </table></div></div>

    <Modal v-if="modal" title="Ajuster le stock" :on-submit="ajuster" submit-label="Enregistrer l'ajustement" @close="modal = false">
      <div class="field-row"><label>Article</label>
        <span v-if="aj.article"><b class="mono">{{ aj.article.reference }}</b> {{ aj.article.designation }} — stock {{ qte(aj.article.stock) }} <button type="button" class="link-btn" @click="aj.article = null">changer</button></span>
        <input v-else v-model="aq" placeholder="Référence ou désignation" autofocus></div>
      <div v-if="!aj.article"><div v-for="x in choix" :key="x.id" class="societe-item" @click="aj.article = x"><span><b class="mono">{{ x.reference }}</b> {{ x.designation }}</span><span class="act">stock {{ qte(x.stock) }}</span></div></div>
      <div class="field-row"><label>Sens</label><select v-model="aj.sens"><option :value="-1">Sortie (casse, perte, erreur)</option><option :value="1">Entrée (correction)</option></select></div>
      <div class="field-row"><label>Quantité</label><input v-model="aj.quantite" type="number" min="0.01" step="1" style="width:100px" required></div>
      <div class="field-row" style="border-bottom:none"><label>Motif</label><input v-model="aj.motif" required placeholder="Obligatoire"></div>
    </Modal>
  </div>
</template>
