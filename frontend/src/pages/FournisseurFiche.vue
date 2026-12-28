<script setup>
// Fiche fournisseur : coordonnées, solde, et sur la période — chargements à la carrière (voyages), achats, règlements,
// dépenses payées en caisse ou par un chauffeur, matériaux habituels. Chaque bloc suit les droits du compte.
import { ref, computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, qs } from '../api.js';
import { can, notify } from '../store.js';
import { fmt, qte, fdate, today, uniteVoyage, UNITE_COURTE, UNITES_MATERIAU, STATUTS_VOYAGE, pillVoyage, TYPES_ACHAT, STATUTS, STATUT_REGLEMENT } from '../utils.js';

const route = useRoute(), router = useRouter();
const d = ref(null), onglet = ref('');
const periode = ref('mois'), du = ref(''), au = ref('');
const iso = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
function bornes(p) {
  const n = new Date(), y = n.getFullYear(), m = n.getMonth();
  if (p === 'mois') return [iso(new Date(y, m, 1)), today()];
  if (p === 'mois_prec') return [iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0))];
  if (p === 'annee') return [`${y}-01-01`, today()];
  return ['', ''];
}
watch(periode, (p) => { if (p !== 'perso') [du.value, au.value] = bornes(p); }, { immediate: true });
async function charger() {
  d.value = await api.get(`/fournisseurs/${route.params.id}/fiche` + qs({ du: du.value, au: au.value })).catch((e) => { notify(e.message); return null; });
  if (d.value && !ONGLETS.value.some(([k]) => k === onglet.value)) onglet.value = ONGLETS.value[0]?.[0] || '';
}
watch([() => route.params.id, du, au], charger, { immediate: true });
const f = computed(() => d.value?.fournisseur);
const r = computed(() => d.value?.resume || {});
const ONGLETS = computed(() => [
  d.value?.voyages && ['voyages', `Chargements (${d.value.voyages.length})`],
  d.value?.achats && ['achats', `Commandes et factures (${d.value.achats.length})`],
  d.value?.reglements && ['reglements', `Règlements (${d.value.reglements.length})`],
  d.value?.caisse && ['caisse', `Payé comptant (${d.value.caisse.length})`],
  d.value?.materiaux?.length && ['materiaux', `Matériaux (${d.value.materiaux.length})`],
].filter(Boolean));
const telLien = (t) => 'tel:' + String(t || '').replace(/[^\d+]/g, '');
</script>

<template>
  <div class="page active">
    <div v-if="!d" class="loading">Chargement…</div>
    <template v-else>
      <div class="page-head">
        <div><div class="sub-note"><router-link to="/fournisseurs">← Fournisseurs</router-link></div>
          <h1>{{ f.nom }}</h1>
          <div class="sub"><span class="mono">{{ f.code }}</span><template v-if="f.ville"> · {{ f.ville }}</template><template v-if="f.pays && f.pays !== 'Maroc'"> · {{ f.pays }}</template>
            <template v-if="f.telephone"> · <a :href="telLien(f.telephone)">{{ f.telephone }}</a></template><template v-if="f.ice"> · ICE <span class="mono">{{ f.ice }}</span></template>
            <template v-if="f.delai_paiement_j"> · paiement à {{ f.delai_paiement_j }} j</template><template v-if="!f.actif"> · inactif</template></div></div>
        <div class="no-print" style="display:flex;gap:6px;flex-wrap:wrap">
          <router-link v-if="can('achats', 'creer')" class="btn amber" :to="{ path: '/achats/nouveau', query: { type: 'commande_fournisseur', fournisseur: f.id } }">Nouvelle commande</router-link>
          <router-link class="btn ghost" :to="'/releve/fournisseur/' + f.id">Relevé de compte</router-link>
          <button v-if="can('fournisseurs', 'modifier')" class="btn ghost" @click="router.push({ path: '/fournisseurs', query: { modifier: f.id } })">Modifier</button>
        </div>
      </div>

      <div class="card no-print" style="padding:10px 14px;display:flex;gap:10px;flex-wrap:wrap;align-items:center">
        <select v-model="periode" aria-label="Période"><option value="mois">Ce mois</option><option value="mois_prec">Mois dernier</option><option value="annee">Cette année</option>
          <option value="tout">Depuis le début</option><option value="perso">Période choisie</option></select>
        <label class="sub-note">Du <input v-model="du" type="date" @change="periode = 'perso'"></label><label class="sub-note">au <input v-model="au" type="date" @change="periode = 'perso'"></label>
      </div>

      <div class="kpi-row">
        <div class="kpi"><div class="label">Reste dû au fournisseur</div><div class="value mono" :style="{ color: f.solde > 0 ? 'var(--red)' : '' }">{{ fmt(f.solde) }}</div><div class="sub-note">factures validées − règlements (tout)</div></div>
        <div v-if="r.voyages != null" class="kpi"><div class="label">Chargements (voyages)</div><div class="value mono">{{ r.voyages }}</div>
          <div class="sub-note"><template v-if="r.m3">{{ qte(r.m3) }} m³</template><template v-if="r.tonnes"> · {{ qte(r.tonnes) }} t</template><template v-if="r.cout_voyages != null"> · coût {{ fmt(r.cout_voyages) }}</template></div></div>
        <div v-if="r.factures != null" class="kpi"><div class="label">Factures de la période</div><div class="value mono">{{ fmt(r.factures) }}</div><div class="sub-note">TTC · reste {{ fmt(r.reste_factures) }}</div></div>
        <div v-if="r.regle != null" class="kpi"><div class="label">Réglé sur la période</div><div class="value mono">{{ fmt(r.regle) }}</div></div>
        <div v-if="r.paye_comptant != null" class="kpi"><div class="label">Payé comptant</div><div class="value mono">{{ fmt(r.paye_comptant) }}</div><div class="sub-note">caisse et chauffeurs</div></div>
      </div>

      <div class="bascules no-print" style="margin:4px 0 12px">
        <button v-for="[k, l] in ONGLETS" :key="k" type="button" class="bascule" :class="{ on: onglet === k }" @click="onglet = k">{{ l }}</button></div>

      <template v-if="onglet === 'voyages' && d.voyages">
        <div v-if="d.par_materiau?.length" class="card"><div class="tablewrap"><table>
          <thead><tr><th>Matériau chargé</th><th class="num">Voyages</th><th class="num">m³</th><th class="num">Tonnes</th><th v-if="d.couts" class="num">Coût d'achat</th></tr></thead>
          <tbody><tr v-for="x in d.par_materiau" :key="x.libelle"><td><b>{{ x.libelle }}</b></td><td class="num mono">{{ x.voyages }}</td><td class="num mono">{{ x.m3 ? qte(x.m3) : '' }}</td><td class="num mono">{{ x.tonnes ? qte(x.tonnes) : '' }}</td>
            <td v-if="d.couts" class="num mono">{{ fmt(x.montant) }}</td></tr></tbody></table></div></div>
        <div class="card"><div class="tablewrap"><table>
          <thead><tr><th>BL</th><th>Date</th><th>N° bon carrière</th><th>Matériau</th><th>Client / chantier</th><th>Camion / chauffeur</th><th class="num">Quantité</th><th v-if="d.couts" class="num">Coût</th><th>Statut</th></tr></thead>
          <tbody>
            <tr v-for="x in d.voyages" :key="x.id" class="row-click" @click="router.push({ path: '/voyages', query: { voyage: x.id } })">
              <td class="mono"><b>{{ x.numero }}</b></td><td>{{ fdate(x.date) }}</td><td class="mono">{{ x.bon_carriere || '—' }}</td><td>{{ x.materiau_libelle }}</td>
              <td>{{ x.client_nom }}<div class="sub-note">{{ x.chantier || '' }}</div></td><td><span class="mono">{{ x.camion_immat || '—' }}</span><div class="sub-note">{{ x.chauffeur_nom || '' }}</div></td>
              <td class="num mono">{{ qte(x.quantite) }} {{ uniteVoyage(x) }}<div v-if="x.volume_m3 || x.poids_t" class="sub-note">{{ x.volume_m3 ? qte(x.volume_m3) + ' m³' : '' }} {{ x.poids_t ? qte(x.poids_t) + ' t' : '' }}</div></td>
              <td v-if="d.couts" class="num mono">{{ fmt(x.cout_materiau) }}</td>
              <td><span class="pill" :class="pillVoyage[x.statut]">{{ STATUTS_VOYAGE[x.statut] }}</span></td></tr>
            <tr v-if="!d.voyages.length"><td colspan="9" class="empty-state">Aucun chargement chez ce fournisseur sur la période.</td></tr>
          </tbody></table></div></div>
      </template>

      <div v-if="onglet === 'achats' && d.achats" class="card"><div class="tablewrap"><table>
        <thead><tr><th>N°</th><th>Type</th><th>Réf. fournisseur</th><th>Date</th><th>Statut</th><th class="num">Total TTC</th><th class="num">Reste à payer</th></tr></thead>
        <tbody>
          <tr v-for="x in d.achats" :key="x.id" class="row-click" @click="router.push('/achats/' + x.id)">
            <td class="mono"><b>{{ x.numero || 'brouillon' }}</b></td><td>{{ TYPES_ACHAT[x.type] || x.type }}</td><td class="mono">{{ x.numero_fournisseur || '' }}</td>
            <td>{{ fdate(x.date) }}</td><td>{{ STATUTS[x.statut] || x.statut }}</td><td class="num mono">{{ fmt(x.total_ttc) }}</td>
            <td class="num mono" :style="{ color: x.reste > 0.004 ? 'var(--red)' : '' }">{{ x.reste != null ? fmt(x.reste) : '' }}</td></tr>
          <tr v-if="!d.achats.length"><td colspan="7" class="empty-state">Aucun document d'achat sur la période.</td></tr>
        </tbody></table></div></div>

      <div v-if="onglet === 'reglements' && d.reglements" class="card"><div class="tablewrap"><table>
        <thead><tr><th>Date</th><th>Mode</th><th>Référence</th><th>Statut</th><th class="num">Montant</th></tr></thead>
        <tbody>
          <tr v-for="x in d.reglements" :key="x.id"><td>{{ fdate(x.date) }}</td><td style="text-transform:capitalize">{{ x.mode }}</td><td class="mono">{{ x.reference || '' }}</td>
            <td>{{ STATUT_REGLEMENT[x.statut] || x.statut }}</td><td class="num mono">{{ fmt(x.montant) }}</td></tr>
          <tr v-if="!d.reglements.length"><td colspan="5" class="empty-state">Aucun règlement sur la période.</td></tr>
        </tbody></table></div></div>

      <div v-if="onglet === 'caisse' && d.caisse" class="card"><div class="tablewrap"><table>
        <thead><tr><th>Date</th><th>Libellé</th><th>Matériau</th><th>Payé par</th><th>Réf.</th><th class="num">Montant</th></tr></thead>
        <tbody>
          <tr v-for="x in d.caisse" :key="x.source + x.id"><td>{{ fdate(x.date) }}</td><td><b>{{ x.libelle }}</b></td>
            <td>{{ x.materiau || '—' }}<template v-if="x.quantite"> · {{ qte(x.quantite) }} {{ UNITE_COURTE[x.unite] || '' }}</template></td>
            <td>{{ x.source === 'caisse' ? 'Caisse' : '💼 ' + x.chauffeur }}</td><td class="mono">{{ x.reference || '' }}</td><td class="num mono">{{ fmt(x.montant) }}</td></tr>
          <tr v-if="!d.caisse.length"><td colspan="6" class="empty-state">Aucun paiement comptant sur la période.</td></tr>
        </tbody></table></div></div>

      <div v-if="onglet === 'materiaux'" class="card"><div class="tablewrap"><table>
        <thead><tr><th>Code</th><th>Matériau (carrière habituelle)</th><th>Unité</th><th v-if="d.couts" class="num">Prix d'achat HT</th></tr></thead>
        <tbody><tr v-for="x in d.materiaux" :key="x.id" :style="x.actif ? '' : 'opacity:.5'"><td class="mono">{{ x.code }}</td><td><b>{{ x.libelle }}</b></td><td>{{ UNITES_MATERIAU[x.unite] || x.unite }}</td>
          <td v-if="d.couts" class="num mono">{{ x.prix_achat != null ? fmt(x.prix_achat) : '—' }}</td></tr></tbody></table></div></div>
    </template>
  </div>
</template>
