<script setup>
import { computed } from 'vue';
import { api } from '../api.js';
import { state, can } from '../store.js';
import { useData } from '../composables.js';
import { brand } from '../brand.js';
import { fmt, fdate, qte, TYPES_VENTE, UNITE_VOYAGE, uniteVoyage, STATUTS_ENGIN, pillEngin } from '../utils.js';
import Icone from '../components/Icone.vue';

const today = new Date().toISOString().slice(0, 10);
const { data: a } = useData(() => api.get('/accueil'));
const { data: rv } = useData(() => (can('voyages', 'voir') ? api.get('/voyages-resume') : Promise.resolve(null)));
const { data: vj } = useData(() => (can('voyages', 'voir') ? api.get(`/voyages?du=${today}&au=${today}`) : Promise.resolve(null)));
const { data: engins } = useData(() => (can('location', 'voir') ? api.get('/engins') : Promise.resolve([])));
const prenom = computed(() => (state.me?.user.nom || '').split(' ')[0]);
const loues = computed(() => (engins.value || []).filter((e) => e.statut === 'loue'));

// Grandes tuiles d'action, selon les droits
const TUILES = [
  { icone: 'voyages', couleur: '#111111', titre: 'Nouveau voyage', sous: 'BL de tout-venant', to: '/voyages', droit: ['voyages', 'creer'] },
  { icone: 'facture', couleur: '#7C3AED', titre: 'Facture mensuelle', sous: 'Voyages du mois d\'un client', to: '/voyages', droit: ['voyages', 'valider'] },
  { icone: 'locations', couleur: '#2563EB', titre: 'Louer un engin', sous: 'Contrat, caution, sortie', to: '/locations/nouveau', droit: ['location', 'creer'] },
  { icone: 'reglements', couleur: '#16A34A', titre: 'Encaisser', sous: 'Chèque, LCN, virement, espèces', to: '/reglements', droit: ['reglements', 'creer'] },
  { icone: 'flotte', couleur: '#475569', titre: 'Plein de gasoil', sous: 'Camions et engins', to: { path: '/flotte', query: { onglet: 'gasoil' } }, droit: ['voyages', 'creer'] },
  { icone: 'banque', couleur: '#0D9488', titre: 'Banque', sous: 'Comptes, frais, rapprochement', to: '/banque', droit: ['banque', 'voir'] },
];
const tuiles = computed(() => TUILES.filter((t) => can(...t.droit)).slice(0, 6));
const heure = new Date().getHours();
const salut = heure < 18 ? 'Bonjour' : 'Bonsoir';
</script>

<template>
  <div class="page active accueil">
    <section class="hero">
      <div class="hero-top">
        <div>
          <div class="hero-kicker">{{ salut }} {{ prenom }}</div>
          <h1 class="hero-titre">{{ state.me.societe?.raison_sociale || brand.nom }}</h1>
          <div class="hero-chips"><span class="hero-chip">{{ state.me.role.libelle }}</span></div>
        </div>
        <router-link v-if="can('voyages', 'creer')" to="/voyages" class="hero-cta"><Icone nom="voyages" :taille="22" /> Saisir les voyages</router-link>
      </div>
      <div class="hero-kpis">
        <div v-if="rv" class="hero-kpi"><div class="k-lbl"><span class="k-ic" style="background:#111111"><Icone nom="voyages" :taille="15" /></span>Voyages aujourd'hui</div>
          <div class="k-val">{{ rv.jour }}</div><div class="k-sub">{{ rv.mois }} ce mois · {{ fmt(rv.ca_mois) }} Dhs HT</div></div>
        <div v-if="rv" class="hero-kpi"><div class="k-lbl"><span class="k-ic" style="background:#7C3AED"><Icone nom="facture" :taille="15" /></span>Voyages à facturer</div>
          <div class="k-val">{{ rv.a_facturer }}</div><div class="k-sub">{{ fmt(rv.a_facturer_ht) }} Dhs HT</div></div>
        <div v-if="engins?.length" class="hero-kpi"><div class="k-lbl"><span class="k-ic" style="background:#2563EB"><Icone nom="locations" :taille="15" /></span>Engins loués</div>
          <div class="k-val">{{ loues.length }} / {{ engins.length }}</div><div class="k-sub">{{ engins.filter((e) => e.statut === 'disponible').length }} disponible(s)</div></div>
        <div v-if="a?.encours" class="hero-kpi"><div class="k-lbl"><span class="k-ic" style="background:#16A34A"><Icone nom="reglements" :taille="15" /></span>À encaisser</div>
          <div class="k-val">{{ fmt(a.encours.total).split(',')[0] }}<small> Dhs</small></div><div class="k-sub">{{ a.encours.nb }} facture(s) · <b :class="{ rouge: a.encours.echues }">{{ a.encours.echues }} échue(s)</b></div></div>
      </div>
    </section>

    <div class="tuiles">
      <router-link v-for="t in tuiles" :key="t.titre" :to="t.to" class="tuile">
        <span class="tuile-ic" :style="{ background: t.couleur }"><Icone :nom="t.icone" :taille="26" /></span>
        <span class="tuile-txt"><b>{{ t.titre }}</b><small>{{ t.sous }}</small></span>
        <Icone nom="fleche" :taille="18" class="tuile-go" />
      </router-link>
    </div>

    <div class="accueil-grille">
      <section v-if="vj" class="bloc">
        <h2 class="bloc-titre"><span class="bloc-ic" style="background:#111111"><Icone nom="voyages" :taille="16" /></span>Voyages du jour
          <router-link to="/voyages" class="bloc-lien">Tous</router-link></h2>
        <router-link v-for="v in vj.voyages.slice(0, 8)" :key="v.id" to="/voyages" class="ligne-doc">
          <span class="mono"><b>{{ v.camion_immat || v.numero }}</b></span><span class="sub-note">{{ v.heure ? String(v.heure).slice(0, 5) : '' }} · {{ v.materiau_libelle }}</span>
          <span class="ligne-client">{{ v.client_nom }}{{ v.chantier ? ' — ' + v.chantier : '' }}</span><b class="mono">{{ qte(v.quantite) }} {{ uniteVoyage(v) }}</b>
        </router-link>
        <p v-if="!vj.voyages.length" class="sub-note">Aucun voyage saisi aujourd'hui.</p>
      </section>
      <section v-if="engins?.length" class="bloc">
        <h2 class="bloc-titre"><span class="bloc-ic" style="background:#2563EB"><Icone nom="locations" :taille="16" /></span>Engins loués
          <router-link to="/locations" class="bloc-lien">Parc</router-link></h2>
        <router-link v-for="e in loues" :key="e.id" :to="'/locations/' + e.contrat_id" class="ligne-doc">
          <span class="mono"><b>{{ e.code }}</b></span><span class="sub-note">{{ e.designation }}</span>
          <span class="ligne-client">{{ e.loue_a }}</span><span class="pill" :class="e.date_retour_prevue && e.date_retour_prevue < today ? 'overdue' : pillEngin[e.statut]">{{ e.date_retour_prevue ? 'retour ' + fdate(e.date_retour_prevue) : STATUTS_ENGIN[e.statut] }}</span>
        </router-link>
        <p v-if="!loues.length" class="sub-note">Aucun engin loué en ce moment.</p>
      </section>
    </div>

    <div class="accueil-grille">
      <section v-if="a?.derniers" class="bloc">
        <h2 class="bloc-titre"><span class="bloc-ic" style="background:#7C3AED"><Icone nom="ventes" :taille="16" /></span>Dernières factures
          <router-link to="/ventes" class="bloc-lien">Toutes</router-link></h2>
        <router-link v-for="d in a.derniers" :key="d.id" :to="'/ventes/' + d.id" class="ligne-doc">
          <span class="mono"><b>{{ d.numero || 'Brouillon' }}</b></span><span class="sub-note">{{ TYPES_VENTE[d.type] }} · {{ fdate(d.date) }}</span>
          <span class="ligne-client">{{ d.client }}</span><b class="mono">{{ fmt(d.total_ttc) }}</b>
        </router-link>
        <p v-if="!a.derniers.length" class="sub-note">Aucune facture pour l'instant.</p>
      </section>
    </div>
  </div>
</template>
