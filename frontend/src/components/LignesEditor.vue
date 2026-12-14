<script setup>
// Lignes d'un document (vente ou achat) : ajout par recherche d'article ou ligne libre, quantités, prix, remises, TVA.
import { computed } from 'vue';
import ArticlePicker from './ArticlePicker.vue';
import { fmt } from '../utils.js';
const props = defineProps({ lignes: Array, lectureSeule: Boolean, remiseDefaut: { type: Number, default: 0 }, achat: Boolean, couts: Boolean });
const r2 = (n) => Math.round(n * 100) / 100;
const totalLigne = (l) => r2((Number(l.quantite) || 0) * (Number(l.prix_unitaire_ht) || 0) * (1 - (Number(l.remise_pct) || 0) / 100));
function ajouter(a) {
  const ex = props.lignes.find((l) => l.article_id === a.id);
  if (ex && !props.lectureSeule) { ex.quantite = Number(ex.quantite) + 1; return; }
  props.lignes.push({ article_id: a.id, reference: a.reference, designation: a.designation, quantite: 1,
    prix_unitaire_ht: props.achat ? (a.prix_achat ?? '') : a.prix_vente_ht, remise_pct: props.achat ? 0 : props.remiseDefaut, taux_tva: a.taux_tva, stock: a.stock });
}
const libre = () => props.lignes.push({ article_id: null, reference: '', designation: '', quantite: 1, prix_unitaire_ht: 0, remise_pct: 0, taux_tva: 20 });
const montrerCout = computed(() => props.couts && props.lignes.some((l) => l.cout_unitaire != null || l.cout_revient != null));
</script>
<template>
  <div>
    <div v-if="!lectureSeule" style="display:flex;gap:8px;align-items:center;margin-bottom:10px;flex-wrap:wrap">
      <ArticlePicker :prix="achat ? 'achat' : 'vente'" @pick="ajouter" />
      <button v-if="!achat" type="button" class="btn ghost small" @click="libre">+ Ligne libre (service, main-d'œuvre)</button>
    </div>
    <div class="tablewrap"><table>
      <thead><tr><th>Référence</th><th>Désignation</th><th class="num">Qté</th><th class="num">P.U. HT</th><th class="num">Remise %</th><th class="num">TVA %</th>
        <th v-if="montrerCout" class="num">{{ achat ? 'Coût revient' : 'Coût' }}</th><th class="num">Total HT</th><th v-if="!lectureSeule"></th></tr></thead>
      <tbody>
        <tr v-for="(l, i) in lignes" :key="i">
          <td class="mono"><b>{{ l.reference }}</b></td>
          <td><input v-if="!lectureSeule && !l.article_id" v-model="l.designation" placeholder="Désignation" style="width:100%"><span v-else>{{ l.designation }}</span>
            <span v-if="!lectureSeule && !achat && l.stock != null && l.stock < l.quantite" class="pill overdue" style="margin-left:6px">stock {{ l.stock }}</span></td>
          <td class="num"><input v-if="!lectureSeule" v-model="l.quantite" type="number" min="0.01" step="1" class="cell-in" aria-label="Quantité"><span v-else>{{ l.quantite }}</span></td>
          <td class="num"><input v-if="!lectureSeule" v-model="l.prix_unitaire_ht" type="number" min="0" step="0.01" class="cell-in wide" aria-label="Prix unitaire HT"><span v-else>{{ fmt(l.prix_unitaire_ht) }}</span></td>
          <td class="num"><input v-if="!lectureSeule" v-model="l.remise_pct" type="number" min="0" max="100" step="0.5" class="cell-in" aria-label="Remise"><span v-else>{{ Number(l.remise_pct) ? l.remise_pct : '' }}</span></td>
          <td class="num"><input v-if="!lectureSeule" v-model="l.taux_tva" type="number" min="0" max="100" step="1" class="cell-in" aria-label="TVA"><span v-else>{{ l.taux_tva }}</span></td>
          <td v-if="montrerCout" class="num">{{ fmt(l.cout_revient ?? l.cout_unitaire) }}</td>
          <td class="num"><b>{{ fmt(totalLigne(l)) }}</b></td>
          <td v-if="!lectureSeule"><button type="button" class="link-btn" aria-label="Retirer la ligne" @click="lignes.splice(i, 1)">retirer</button></td>
        </tr>
        <tr v-if="!lignes.length"><td colspan="9" class="empty-state">Aucune ligne. Cherche un article ci-dessus (Entrée ajoute le premier résultat).</td></tr>
      </tbody>
    </table></div>
  </div>
</template>
<style scoped>
.cell-in{width:64px;padding:6px;border:1px solid var(--hairline);border-radius:6px;text-align:right;font-family:'JetBrains Mono',monospace}
.cell-in.wide{width:96px}
</style>
