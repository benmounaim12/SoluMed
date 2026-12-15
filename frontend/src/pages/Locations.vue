<script setup>
import BoutonGps from '../components/BoutonGps.vue';
// Location d'engins : contrats en cours (retards en évidence), à sortir, rendus ; cautions en cours.
import { ref, watch, computed } from 'vue';
import { useRouter } from 'vue-router';
import Icone from '../components/Icone.vue';
import { api, qs } from '../api.js';
import { can, refresh } from '../store.js';
import { useData, useQueryParam } from '../composables.js';
import { fmt, fdate, qte, STATUTS_CONTRAT, STATUTS_ENGIN, UNITE_TARIF, CAUTION, pillContrat, pillEngin, photoEngin, logoMarque } from '../utils.js';

const router = useRouter();
const vue = useQueryParam('vue');
const rq = ref(''), q = ref(''); let t = null;
watch(rq, (v) => { clearTimeout(t); t = setTimeout(() => { q.value = v; }, 250); });
const tableau = computed(() => !vue.value);
const filtres = computed(() => ({ en_cours: { statut: 'en_cours' }, brouillon: { statut: 'brouillon' }, clos: { statut: 'clos' }, retard: { retard: 1 }, caution: { caution: 1 } }[vue.value] || {}));
const { data: contrats, error } = useData(() => (tableau.value ? Promise.resolve([]) : api.get('/contrats' + qs({ ...filtres.value, q: q.value }))));
watch(() => [vue.value, q.value], refresh);
const { data: engins } = useData(() => (can('parc', 'voir') || can('location', 'voir') ? api.get('/engins') : Promise.resolve([])));
const dispo = computed(() => (engins.value || []).filter((e) => e.statut === 'disponible').length);
const loues = computed(() => (engins.value || []).filter((e) => e.statut === 'loue').length);
const ONGLETS = [['', 'Tableau du parc'], ['tous', 'Tous les contrats'], ['en_cours', 'En cours'], ['retard', 'En retard'], ['brouillon', 'À sortir'], ['clos', 'Rendus'], ['caution', 'Cautions à rendre']];
const aujourdhui = new Date().toISOString().slice(0, 10);
const enRetard = (e) => e.statut === 'loue' && e.date_retour_prevue && e.date_retour_prevue < aujourdhui;
const ORDRE = { loue: 0, atelier: 1, disponible: 2, hors_service: 3 };
const categorie = ref('');
const categories = computed(() => [...new Set((engins.value || []).map((e) => e.categorie).filter(Boolean))].sort());
const parc = computed(() => (engins.value || []).filter((e) => !categorie.value || e.categorie === categorie.value).filter((e) => !rq.value || [e.code, e.designation, e.loue_a, e.marque, e.immatriculation, e.categorie].some((x) => (x || '').toLowerCase().includes(rq.value.toLowerCase())))
  .sort((a, b) => (enRetard(b) - enRetard(a)) || (ORDRE[a.statut] - ORDRE[b.statut]) || a.code.localeCompare(b.code)));
const joursRestants = (d) => Math.round((new Date(d + 'T00:00:00') - new Date(aujourdhui + 'T00:00:00')) / 86400000);
</script>
<template>
  <div class="page active">
    <div class="page-head">
      <div><h1>Location d'engins</h1><div class="sub">Contrats : sortie de l'engin, facturation par période, retour avec compteur et carburant, caution.</div></div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        <BoutonGps />
        <router-link v-if="can('parc', 'voir')" class="btn ghost" to="/parc"><Icone nom="parc" :taille="17" /> Parc d'engins</router-link>
        <router-link v-if="can('location', 'creer')" class="btn amber" to="/locations/nouveau"><Icone nom="plus" :taille="17" /> Nouveau contrat</router-link>
      </div>
    </div>
    <div v-if="engins?.length" class="kpi-row">
      <div class="kpi"><div class="label">Engins loués</div><div class="value">{{ loues }} / {{ engins.length }}</div><div class="sub-note">taux d'occupation {{ engins.length ? Math.round(loues / engins.length * 100) : 0 }} %</div></div>
      <div class="kpi"><div class="label">Disponibles</div><div class="value">{{ dispo }}</div></div>
      <div class="kpi"><div class="label">Retours en retard</div><div class="value" :style="{ color: (contrats || []).some((c) => c.en_retard) ? 'var(--red)' : '' }">{{ (engins || []).filter((e) => e.statut === 'loue' && e.date_retour_prevue && e.date_retour_prevue < aujourdhui).length }}</div></div>
      <div class="kpi"><div class="label">Hors service</div><div class="value">{{ (engins || []).filter((e) => e.statut === 'hors_service').length }}</div></div>
    </div>
    <div class="bascules no-print" role="tablist"><button v-for="[k, l] in ONGLETS" :key="k" type="button" role="tab" class="bascule" :class="{ on: (vue || '') === k }" @click="vue = k || null">{{ l }}</button></div>
    <div class="card" style="padding:12px 16px"><input v-model="rq" :placeholder="tableau ? 'Code, engin, marque, client' : 'N° de contrat, client, engin, chantier'" style="width:100%;padding:9px 12px"></div>
    <div v-if="error" class="inline-error">{{ error }}</div>

    <template v-if="tableau">
      <div class="legende"><span><i style="background:#16A34A"></i>Disponible</span><span><i style="background:#2563EB"></i>Loué</span><span><i style="background:#DC2626"></i>Retour en retard</span>
        <span><i style="background:#B42318"></i>Hors service</span></div>
      <div v-if="categories.length > 1" class="bascules" style="margin-top:0">
        <button type="button" class="bascule" :class="{ on: !categorie }" @click="categorie = ''">Toutes les catégories <b>{{ engins.length }}</b></button>
        <button v-for="c in categories" :key="c" type="button" class="bascule" :class="{ on: categorie === c }" @click="categorie = c">{{ c }} <b>{{ engins.filter((e) => e.categorie === c).length }}</b></button>
      </div>
      <div class="parc-grille">
        <router-link v-for="e in parc" :key="e.id" :to="e.statut === 'loue' ? '/locations/' + e.contrat_id : '/parc/' + e.id" class="engin-carte" :class="[e.statut, { retard: enRetard(e) }]">
          <div class="ec-photo">
            <img v-if="photoEngin(e)" :src="photoEngin(e)" :alt="e.designation" loading="lazy">
            <Icone v-else nom="parc" :taille="54" class="ec-sans-photo" />
            <span class="ec-marque"><img v-if="logoMarque(e)" :src="logoMarque(e)" :alt="e.marque"><b v-else-if="e.marque">{{ e.marque }}</b></span>
            <span class="pill ec-statut" :class="enRetard(e) ? 'overdue' : pillEngin[e.statut]">{{ enRetard(e) ? 'En retard' : STATUTS_ENGIN[e.statut] }}</span>
          </div>
          <div class="ec-tete"><span class="ec-code">{{ e.code }}</span><span v-if="e.immatriculation" class="ec-immat">{{ e.immatriculation }}</span></div>
          <div class="ec-des">{{ e.designation }}<span v-if="e.categorie" class="sub-note"> · {{ e.categorie }}</span></div>
          <div class="ec-info">
            <template v-if="e.statut === 'loue'"><b>{{ e.loue_a }}</b><br><span class="mono">{{ e.contrat_numero }}</span>
              <template v-if="e.date_retour_prevue"> · retour {{ fdate(e.date_retour_prevue) }}{{ enRetard(e) ? ` (${-joursRestants(e.date_retour_prevue)} j de retard)` : joursRestants(e.date_retour_prevue) <= 2 ? ` (dans ${joursRestants(e.date_retour_prevue)} j)` : '' }}</template></template>
            <template v-else-if="e.statut === 'atelier'">Réparation <span class="mono">{{ e.ordre_numero }}</span></template>
            <template v-else>{{ [e.marque, e.modele].filter(Boolean).join(' ') }} · {{ qte(e.compteur_heures) }} h<br>
              {{ e.tarif_jour != null ? fmt(e.tarif_jour) + ' / jour' : e.tarif_heure != null ? fmt(e.tarif_heure) + ' / heure' : '' }}</template>
          </div>
          <div class="ec-actions">
            <router-link v-if="e.statut === 'disponible' && can('location', 'creer')" class="btn amber small" :to="{ path: '/locations/nouveau', query: { engin: e.id } }" @click.stop>Louer</router-link>
            <span v-if="e.statut === 'loue' && can('location', 'valider')" class="btn ghost small">Retour / facturer →</span>
          </div>
        </router-link>
        <router-link v-if="can('parc', 'creer')" to="/parc" class="engin-carte" style="border-left-color:#CBD2DB;align-items:center;justify-content:center;color:var(--ink-soft)">+ Ajouter un engin au parc</router-link>
      </div>
      <div v-if="engins && !engins.length" class="empty-state card">Aucun engin dans le parc. Commence par <router-link to="/parc">ajouter les engins</router-link> avec leurs tarifs.</div>
    </template>

    <div v-else class="card"><div class="tablewrap"><table>
      <thead><tr><th>Contrat</th><th>Engin</th><th>Client / chantier</th><th>Sortie</th><th>Retour</th><th class="num">Tarif HT</th><th>Caution</th><th>Statut</th></tr></thead>
      <tbody>
        <tr v-for="c in contrats || []" :key="c.id" class="row-click" @click="router.push('/locations/' + c.id)">
          <td class="mono"><b>{{ c.numero || '—' }}</b></td>
          <td><span class="mono">{{ c.engin_code }}</span> {{ c.engin_designation }}</td>
          <td>{{ c.client_nom }}<div v-if="c.chantier" class="sub-note">{{ c.chantier }}</div></td>
          <td>{{ fdate(c.date_sortie) }}</td>
          <td :style="{ color: c.en_retard ? 'var(--red)' : '' }">{{ c.date_retour ? fdate(c.date_retour) : c.date_retour_prevue ? fdate(c.date_retour_prevue) + ' (prévu)' : '—' }}<b v-if="c.en_retard"> · retard</b></td>
          <td class="num mono">{{ fmt(c.prix_unitaire) }} {{ UNITE_TARIF[c.mode_tarif] }}</td>
          <td>{{ Number(c.caution_montant) ? fmt(c.caution_montant) : '' }}<div v-if="Number(c.caution_montant)" class="sub-note">{{ CAUTION[c.caution_statut] }}</div></td>
          <td><span class="pill" :class="pillContrat[c.statut]">{{ STATUTS_CONTRAT[c.statut] }}</span></td>
        </tr>
        <tr v-if="contrats && !contrats.length"><td colspan="8" class="empty-state">Aucun contrat.</td></tr>
      </tbody>
    </table></div></div>
  </div>
</template>
