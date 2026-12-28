<script setup>
// Fiche camion : identité, GPS, chauffeur, et sa situation sur une période : voyages de tout-venant, locations (s'il est aussi au parc), recettes, charges et résultat.
import { ref, computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, qs } from '../api.js';
import { can, notify } from '../store.js';
import { fmt, qte, fdate, today, uniteVoyage, STATUTS_VOYAGE, pillVoyage, STATUTS_CONTRAT, pillContrat } from '../utils.js';
import BoutonGps from '../components/BoutonGps.vue';

const route = useRoute(), router = useRouter();
const d = ref(null), onglet = ref('voyages');
const periode = ref('mois'), du = ref(''), au = ref('');
const iso = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
function bornes(p) {
  const n = new Date(), y = n.getFullYear(), m = n.getMonth();
  if (p === 'mois') return [iso(new Date(y, m, 1)), today()];
  if (p === 'mois_prec') return [iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0))];
  if (p === 'trimestre') return [iso(new Date(y, m - 2, 1)), today()];
  if (p === 'annee') return [`${y}-01-01`, today()];
  return ['', ''];
}
watch(periode, (p) => { if (p !== 'perso') [du.value, au.value] = bornes(p); }, { immediate: true });
async function charger() {
  d.value = await api.get(`/camions/${route.params.id}/situation` + qs({ du: du.value, au: au.value })).catch((e) => { notify(e.message); return null; });
}
watch([() => route.params.id, du, au], charger, { immediate: true });
const c = computed(() => d.value?.camion);
const r = computed(() => d.value?.resume || {});
const ONGLETS = computed(() => [
  d.value?.voyages && ['voyages', `Voyages (${r.value.voyages})`],
  c.value?.engin_id && ['locations', `Locations (${d.value.locations.length})`],
  d.value?.charges && ['charges', 'Recettes et charges'],
  d.value?.par_client?.length && ['clients', 'Par client'],
].filter(Boolean));
const imprimer = () => window.print();
const voirVoyage = (x) => router.push({ path: '/voyages', query: { voyage: x.id } });
</script>

<template>
  <div class="page active">
    <div v-if="!d" class="loading">Chargement…</div>
    <template v-else>
      <div class="page-head">
        <div><div class="sub-note"><router-link :to="{ path: '/flotte', query: { onglet: 'camions' } }">← Camions</router-link> · fiche camion</div>
          <h1>{{ c.code }} · <span class="mono">{{ c.immatriculation }}</span></h1>
          <div class="sub">{{ c.marque || 'Camion' }}<template v-if="c.capacite_m3"> · {{ qte(c.capacite_m3) }} m³</template><template v-if="c.capacite_t"> · {{ qte(c.capacite_t) }} t</template>
            · {{ c.sous_traitant ? 'Sous-traitant : ' + c.sous_traitant : 'Camion de la société' }}<template v-if="c.chauffeur_nom"> · chauffeur habituel {{ c.chauffeur_nom }}</template><template v-if="!c.actif"> · inactif</template></div>
          <div v-if="c.engin_id" class="sub-note">Aussi au parc de location : <router-link :to="'/parc/' + c.engin_id" class="mono">{{ c.engin_code }}</router-link><template v-if="c.hors_service"> · hors service</template></div></div>
        <div class="no-print" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
          <BoutonGps v-if="c.gps_id || c.lien_gps" :vehicule="c" />
          <router-link v-if="can('voyages', 'voir')" class="btn amber" :to="{ path: '/voyages', query: { camion: c.id } }">Voyages de ce camion</router-link>
          <button v-if="can('flotte', 'modifier')" type="button" class="btn ghost" @click="router.push({ path: '/flotte', query: { onglet: 'camions', modifier_camion: c.id } })">Modifier</button>
          <button type="button" class="btn ghost" @click="imprimer">Imprimer</button>
        </div>
      </div>

      <div class="card" style="padding:12px 16px;display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px 18px">
        <div><div class="sub-note">Immatriculation</div><b class="mono">{{ c.immatriculation }}</b></div>
        <div><div class="sub-note">Marque / modèle</div><b>{{ c.marque || '—' }}</b></div>
        <div><div class="sub-note">Capacité</div><b>{{ [c.capacite_m3 && qte(c.capacite_m3) + ' m³', c.capacite_t && qte(c.capacite_t) + ' t'].filter(Boolean).join(' · ') || '—' }}</b></div>
        <div><div class="sub-note">Kilométrage</div><b>{{ c.compteur_km != null ? qte(c.compteur_km) + ' km' : '—' }}</b></div>
        <div><div class="sub-note">Chauffeur habituel</div><b>{{ c.chauffeur_nom || '—' }}</b><div v-if="c.telephone" class="sub-note">📞 <a :href="'tel:' + c.telephone.replace(/\s/g, '')">{{ c.telephone }}</a></div></div>
        <div><div class="sub-note">Propriété</div><b>{{ c.sous_traitant ? 'Sous-traitant : ' + c.sous_traitant : 'Société' }}</b></div>
        <div><div class="sub-note">Boîtier GPS</div><b>{{ c.gps_id ? 'Relié à Allo GPS' : c.lien_gps ? 'Lien de suivi' : '—' }}</b><div v-if="c.gps_expire_le" class="sub-note">abonnement jusqu'au {{ fdate(c.gps_expire_le) }}</div></div>
        <div><div class="sub-note">Parc de location</div><b v-if="c.engin_id"><router-link :to="'/parc/' + c.engin_id" class="mono">{{ c.engin_code }}</router-link></b><b v-else>—</b></div>
      </div>

      <div class="card no-print" style="padding:10px 14px;display:flex;gap:10px;flex-wrap:wrap;align-items:center">
        <select v-model="periode" aria-label="Période"><option value="mois">Ce mois</option><option value="mois_prec">Mois dernier</option><option value="trimestre">3 derniers mois</option>
          <option value="annee">Cette année</option><option value="tout">Depuis le début</option><option value="perso">Période choisie</option></select>
        <label class="sub-note">Du <input v-model="du" type="date" @change="periode = 'perso'"></label><label class="sub-note">au <input v-model="au" type="date" @change="periode = 'perso'"></label>
      </div>

      <div class="kpi-row">
        <div class="kpi"><div class="label">Voyages de tout-venant</div><div class="value mono">{{ r.voyages }}</div>
          <div class="sub-note">{{ r.jours_voyage }} jour(s) roulé(s)<template v-if="r.m3"> · {{ qte(r.m3) }} m³</template><template v-if="r.tonnes"> · {{ qte(r.tonnes) }} t</template><template v-if="r.a_facturer"> · {{ r.a_facturer }} à facturer</template></div></div>
        <div class="kpi"><div class="label">CA voyages (HT)</div><div class="value mono">{{ fmt(r.ca_voyages) }}</div></div>
        <div v-if="c.engin_id" class="kpi"><div class="label">Location</div><div class="value mono">{{ fmt(r.ca_location) }}</div>
          <div class="sub-note">{{ r.locations }} contrat(s) · {{ r.jours_loues }} jour(s) loué(s) · facturé HT</div></div>
        <div v-if="r.charges != null" class="kpi"><div class="label">Charges</div><div class="value mono" style="color:var(--red)">{{ fmt(r.charges) }}</div></div>
        <div v-if="r.resultat != null" class="kpi"><div class="label">Résultat</div><div class="value mono" :style="{ color: r.resultat < 0 ? 'var(--red)' : 'var(--green)' }">{{ fmt(r.resultat) }}</div>
          <div class="sub-note">recettes {{ fmt(r.recettes) }} − charges</div></div>
      </div>

      <div class="bascules no-print" style="margin:4px 0 12px">
        <button v-for="[k, l] in ONGLETS" :key="k" type="button" class="bascule" :class="{ on: onglet === k }" @click="onglet = k">{{ l }}</button></div>

      <div v-if="onglet === 'voyages' && d.voyages" class="card"><div class="tablewrap"><table>
        <thead><tr><th>BL</th><th>Date</th><th>Client / chantier</th><th>Matériau</th><th>Chauffeur</th><th class="num">Quantité</th><th class="num">Total HT</th><th v-if="d.voyages[0]?.marge_ht !== undefined" class="num">Marge HT</th><th>Statut</th></tr></thead>
        <tbody>
          <tr v-for="x in d.voyages" :key="x.id" class="row-click" :style="x.statut === 'annule' ? 'opacity:.5' : ''" @click="voirVoyage(x)">
            <td class="mono"><b>{{ x.numero }}</b></td><td>{{ fdate(x.date) }}</td>
            <td><b>{{ x.client_nom }}</b><div class="sub-note">{{ x.chantier || '' }}</div></td><td>{{ x.materiau_libelle }}</td><td>{{ x.chauffeur_nom || '—' }}</td>
            <td class="num mono">{{ qte(x.quantite) }} {{ uniteVoyage(x) }}</td><td class="num mono"><b>{{ fmt(x.montant_ht) }}</b></td>
            <td v-if="x.marge_ht !== undefined" class="num mono" :style="{ color: x.marge_ht < 0 ? 'var(--red)' : '' }">{{ fmt(x.marge_ht) }}</td>
            <td><span class="pill" :class="pillVoyage[x.statut]">{{ STATUTS_VOYAGE[x.statut] }}</span><div v-if="x.facture_numero" class="sub-note mono">{{ x.facture_numero }}</div></td></tr>
          <tr v-if="!d.voyages.length"><td colspan="9" class="empty-state">Aucun voyage sur la période.</td></tr>
        </tbody></table></div></div>

      <div v-if="onglet === 'locations'" class="card"><div class="tablewrap"><table>
        <thead><tr><th>Contrat</th><th>Client</th><th>Chantier</th><th>Sortie</th><th>Retour</th><th class="num">Jours sur la période</th><th>Statut</th></tr></thead>
        <tbody>
          <tr v-for="x in d.locations" :key="x.id" class="row-click" @click="router.push('/locations/' + x.id)">
            <td class="mono"><b>{{ x.numero }}</b></td><td>{{ x.client_nom }}</td><td>{{ x.chantier || '—' }}</td><td>{{ fdate(x.date_sortie) }}</td>
            <td>{{ x.date_retour ? fdate(x.date_retour) : 'prévu ' + fdate(x.date_retour_prevue) }}</td><td class="num mono">{{ x.jours }}</td>
            <td><span class="pill" :class="pillContrat[x.statut]">{{ STATUTS_CONTRAT[x.statut] }}</span></td></tr>
          <tr v-if="!d.locations.length"><td colspan="7" class="empty-state">Aucune location sur la période.</td></tr>
        </tbody></table></div></div>

      <div v-if="onglet === 'charges' && d.charges" class="grid2" style="align-items:start">
        <div class="card"><div class="card-head" style="padding:12px 16px"><h3 style="margin:0;font-size:15px">Recettes</h3></div><div class="tablewrap"><table>
          <tbody>
            <tr><td>Voyages de tout-venant ({{ r.voyages }})</td><td class="num mono">{{ fmt(r.ca_voyages) }}</td></tr>
            <tr v-if="c.engin_id"><td>Location (factures)</td><td class="num mono">{{ fmt(r.ca_location) }}</td></tr>
            <tr v-for="x in d.charges.recettes_caisse" :key="x.poste"><td>{{ x.poste }}</td><td class="num mono">{{ fmt(x.montant) }}</td></tr>
            <tr><td><b>Total</b></td><td class="num mono"><b>{{ fmt(r.recettes) }}</b></td></tr>
          </tbody></table></div></div>
        <div class="card"><div class="card-head" style="padding:12px 16px"><h3 style="margin:0;font-size:15px">Charges</h3></div><div class="tablewrap"><table>
          <tbody>
            <tr v-for="x in d.charges.lignes" :key="x.poste"><td>{{ x.poste }}<span v-if="x.nb" class="sub-note"> · {{ x.nb }}</span></td><td class="num mono" style="color:var(--red)">{{ fmt(x.montant) }}</td></tr>
            <tr v-if="!d.charges.lignes.length"><td colspan="2" class="empty-state">Aucune charge sur la période.</td></tr>
            <tr><td><b>Total</b></td><td class="num mono"><b>{{ fmt(d.charges.total) }}</b></td></tr>
            <tr><td><b>Résultat</b></td><td class="num mono"><b :style="{ color: r.resultat < 0 ? 'var(--red)' : 'var(--green)' }">{{ fmt(r.resultat) }}</b></td></tr>
          </tbody></table></div>
          <div class="sub-note" style="padding:8px 16px">Charges rattachées à ce camion<template v-if="c.engin_id"> et à son engin de location</template> : coûts des voyages, gasoil, registre de caisse, dépenses payées par le chauffeur, atelier.</div></div>
      </div>

      <div v-if="onglet === 'clients'" class="card"><div class="tablewrap"><table>
        <thead><tr><th>Client</th><th class="num">Voyages</th><th class="num">CA HT</th></tr></thead>
        <tbody><tr v-for="x in d.par_client" :key="x.id" class="row-click" @click="router.push('/clients/' + x.id)"><td><b>{{ x.nom }}</b></td><td class="num mono">{{ x.nb }}</td><td class="num mono">{{ fmt(x.ca_ht) }}</td></tr></tbody>
      </table></div></div>
    </template>
  </div>
</template>
