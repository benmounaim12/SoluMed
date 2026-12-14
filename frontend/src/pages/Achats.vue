<script setup>
import Icone from '../components/Icone.vue';
import { ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { api, qs } from '../api.js';
import { can, refresh } from '../store.js';
import { useData, useQueryParam } from '../composables.js';
import { fmt, fdate, TYPES_ACHAT, STATUTS } from '../utils.js';
const router = useRouter();
const type = useQueryParam('type');
const rq = ref(''), q = ref(''); let t = null;
watch(rq, (v) => { clearTimeout(t); t = setTimeout(() => { q.value = v; }, 250); });
const { data: docs, error } = useData(() => api.get('/achats' + qs({ type: type.value, q: q.value })));
watch(() => [type.value, q.value], refresh);
const ONGLETS = [['', 'Tous', 'achats'], ['commande_fournisseur', 'Commandes', 'commande'], ['reception', 'Réceptions', 'reception'], ['facture_fournisseur', 'Factures', 'facture']];
</script>
<template>
  <div class="page active">
    <div class="page-head">
      <div><h1>Achats</h1><div class="sub">Commandes fournisseurs, réceptions (entrée en stock, coût moyen) et factures fournisseurs.</div></div>
      <div v-if="can('achats', 'creer')">
        <router-link class="btn ghost" :to="{ path: '/achats/nouveau', query: { type: 'reception' } }">+ Réception directe</router-link>
        <router-link class="btn amber" :to="{ path: '/achats/nouveau', query: { type: 'commande_fournisseur' } }">+ Commande fournisseur</router-link>
      </div>
    </div>
    <div class="bascules no-print" role="tablist"><button v-for="[k, l, ic] in ONGLETS" :key="k" type="button" role="tab" class="bascule" :class="{ on: (type || '') === k }" :aria-selected="(type || '') === k" @click="type = k || null"><Icone :nom="ic" />{{ l }}</button></div>
    <div class="card" style="padding:12px 16px"><input v-model="rq" placeholder="Numéro, n° fournisseur ou fournisseur" style="width:100%;padding:9px 12px"></div>
    <div v-if="error" class="inline-error">{{ error }}</div>
    <div class="card"><div class="tablewrap"><table>
      <thead><tr><th>Numéro</th><th>Type</th><th>Date</th><th>Fournisseur</th><th>N° fournisseur</th><th>Statut</th><th class="num">Total TTC</th><th class="num">Reste dû</th></tr></thead>
      <tbody>
        <tr v-for="d in docs || []" :key="d.id" class="row-click" @click="router.push('/achats/' + d.id)">
          <td class="mono"><b>{{ d.numero || '—' }}</b></td><td>{{ TYPES_ACHAT[d.type] }}</td><td>{{ fdate(d.date) }}</td><td>{{ d.fournisseur_nom }}</td><td class="mono">{{ d.numero_fournisseur }}</td>
          <td><span class="pill" :class="{ brouillon: 'muted', valide: 'done', annule: 'overdue' }[d.statut]">{{ STATUTS[d.statut] }}</span></td>
          <td class="num mono">{{ fmt(d.total_ttc) }}</td><td class="num mono">{{ d.reste != null ? fmt(d.reste) : '' }}</td>
        </tr>
        <tr v-if="docs && !docs.length"><td colspan="8" class="empty-state">Aucun document d'achat.</td></tr>
      </tbody>
    </table></div></div>
  </div>
</template>
