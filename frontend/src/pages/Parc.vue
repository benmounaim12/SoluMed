<script setup>
import BoutonGps from '../components/BoutonGps.vue';
// Parc d'engins de location : statut en temps réel (disponible, loué, à l'atelier, hors service), tarifs et compteur.
import { ref, reactive, computed, watch } from 'vue';
import { useRouter } from 'vue-router';
import Modal from '../components/Modal.vue';
import Icone from '../components/Icone.vue';
import { api, qs } from '../api.js';
import { can, refresh } from '../store.js';
import { useData } from '../composables.js';
import { fmt, qte, fdate, STATUTS_ENGIN, pillEngin, photoEngin } from '../utils.js';

const router = useRouter();
const rq = ref(''), q = ref(''), filtre = ref(''); let t = null;
watch(rq, (v) => { clearTimeout(t); t = setTimeout(() => { q.value = v; }, 250); });
const { data: engins, error } = useData(() => api.get('/engins' + qs({ q: q.value })));
watch(q, refresh);
const categorie = ref('');
const categories = computed(() => [...new Set((engins.value || []).map((e) => e.categorie).filter(Boolean))].sort());
const liste = computed(() => (engins.value || []).filter((e) => (!filtre.value || e.statut === filtre.value) && (!categorie.value || e.categorie === categorie.value)));
const compte = computed(() => Object.fromEntries(Object.keys(STATUTS_ENGIN).map((k) => [k, (engins.value || []).filter((e) => e.statut === k).length])));

const VIDE = { code: '', designation: '', categorie: '', marque: '', modele: '', numero_serie: '', immatriculation: '', annee: '', compteur_heures: 0,
  tarif_jour: '', tarif_mois: '', tarif_heure: '', tarif_operateur_jour: '', caution_defaut: '', hors_service: false, notes: '' };
const modal = ref(false), form = reactive({ ...VIDE });
const ouvrir = () => { Object.assign(form, VIDE); modal.value = true; };
async function enregistrer() { const e = await api.post('/engins', form); refresh(); router.push('/parc/' + e.id); }
</script>
<template>
  <div class="page active">
    <div class="page-head">
      <div><div class="sub"><router-link to="/locations" class="back-link">← Location</router-link></div>
        <h1>Parc d'engins</h1><div class="sub">Engins proposés à la location : statut, compteur horaire, tarifs, historique et rentabilité.</div></div>
      <div style="display:flex;gap:6px;flex-wrap:wrap"><BoutonGps /><button v-if="can('parc', 'creer')" class="btn amber" @click="ouvrir"><Icone nom="plus" :taille="17" /> Ajouter un engin</button></div>
    </div>
    <div class="bascules no-print" role="tablist">
      <button type="button" role="tab" class="bascule" :class="{ on: !filtre }" @click="filtre = ''">Tous <b>{{ engins?.length || 0 }}</b></button>
      <button v-for="(l, k) in STATUTS_ENGIN" :key="k" type="button" role="tab" class="bascule" :class="{ on: filtre === k }" @click="filtre = k">{{ l }} <b>{{ compte[k] }}</b></button>
    </div>
    <div class="card" style="padding:12px 16px;display:flex;gap:10px;flex-wrap:wrap"><input v-model="rq" placeholder="Code, désignation, marque, immatriculation, n° de série" style="flex:1;min-width:240px;padding:9px 12px">
      <select v-model="categorie" aria-label="Catégorie"><option value="">Toutes les catégories</option><option v-for="c in categories" :key="c" :value="c">{{ c }}</option></select></div>
    <div v-if="error" class="inline-error">{{ error }}</div>
    <div class="card"><div class="tablewrap"><table>
      <thead><tr><th></th><th>Code</th><th>Engin</th><th>Marque / modèle</th><th>Statut</th><th class="num">Compteur</th><th class="num">Jour HT</th><th class="num">Mois HT</th><th class="num">Heure HT</th></tr></thead>
      <tbody>
        <tr v-for="e in liste" :key="e.id" class="row-click" @click="router.push('/parc/' + e.id)">
          <td><img v-if="photoEngin(e)" :src="photoEngin(e)" alt="" class="engin-vignette" loading="lazy"><div v-else class="engin-vignette"></div></td>
          <td class="mono"><b>{{ e.code }}</b></td>
          <td>{{ e.designation }}<div class="sub-note">{{ [e.categorie, e.immatriculation].filter(Boolean).join(' · ') }}
            <BoutonGps v-if="e.gps_id || e.lien_gps || e.camion_id" compact :vehicule="{ immatriculation: e.immatriculation, lien_gps: e.lien_gps || e.camion_lien_gps }" style="margin-left:6px" @click.stop /></div></td>
          <td>{{ [e.marque, e.modele].filter(Boolean).join(' ') || '—' }}</td>
          <td><span class="pill" :class="pillEngin[e.statut]">{{ STATUTS_ENGIN[e.statut] }}</span>
            <div v-if="e.statut === 'loue'" class="sub-note">{{ e.loue_a }}{{ e.date_retour_prevue ? ' · retour ' + fdate(e.date_retour_prevue) : '' }}</div>
            <div v-if="e.statut === 'atelier'" class="sub-note mono">{{ e.ordre_numero }}</div></td>
          <td class="num mono">{{ qte(e.compteur_heures) }} h</td>
          <td class="num mono">{{ e.tarif_jour != null ? fmt(e.tarif_jour) : '' }}</td><td class="num mono">{{ e.tarif_mois != null ? fmt(e.tarif_mois) : '' }}</td><td class="num mono">{{ e.tarif_heure != null ? fmt(e.tarif_heure) : '' }}</td>
        </tr>
        <tr v-if="engins && !liste.length"><td colspan="9" class="empty-state">Aucun engin{{ filtre ? ' dans ce statut' : '' }}.</td></tr>
      </tbody>
    </table></div></div>

    <Modal v-if="modal" title="Ajouter un engin au parc" wide submit-label="Ajouter" :on-submit="enregistrer" @close="modal = false">
      <div class="grid2">
        <div class="field-row"><label>Code *</label><input v-model="form.code" required placeholder="PEL-01" maxlength="30"></div>
        <div class="field-row"><label>Désignation *</label><input v-model="form.designation" required placeholder="Mini-pelle 3,5 t"></div>
        <div class="field-row"><label>Catégorie</label><input v-model="form.categorie" placeholder="Pelle, chargeuse, compacteur…" list="cats-engin"></div>
        <div class="field-row"><label>Marque</label><input v-model="form.marque"></div>
        <div class="field-row"><label>Modèle</label><input v-model="form.modele"></div>
        <div class="field-row"><label>Année</label><input v-model="form.annee" type="number" min="1950" max="2100" style="width:100px"></div>
        <div class="field-row"><label>N° de série</label><input v-model="form.numero_serie"></div>
        <div class="field-row"><label>Immatriculation</label><input v-model="form.immatriculation"></div>
        <div class="field-row"><label>Compteur (h)</label><input v-model="form.compteur_heures" type="number" min="0" step="0.1" style="width:120px"></div>
        <div class="field-row"><label>Caution par défaut</label><input v-model="form.caution_defaut" type="number" min="0" step="0.01" style="width:120px"></div>
        <div class="field-row"><label>Tarif jour HT</label><input v-model="form.tarif_jour" type="number" min="0" step="0.01" style="width:120px"></div>
        <div class="field-row"><label>Tarif mois HT</label><input v-model="form.tarif_mois" type="number" min="0" step="0.01" style="width:120px"></div>
        <div class="field-row"><label>Tarif heure HT</label><input v-model="form.tarif_heure" type="number" min="0" step="0.01" style="width:120px"></div>
        <div class="field-row"><label>Opérateur / jour HT</label><input v-model="form.tarif_operateur_jour" type="number" min="0" step="0.01" style="width:120px"></div>
      </div>
      <datalist id="cats-engin"><option v-for="c in ['Pelle', 'Mini-pelle', 'Chargeuse', 'Tractopelle', 'Niveleuse', 'Compacteur', 'Bulldozer', 'Chariot élévateur', 'Nacelle', 'Grue', 'Camion', 'Groupe électrogène']" :key="c" :value="c" /></datalist>
    </Modal>
  </div>
</template>
