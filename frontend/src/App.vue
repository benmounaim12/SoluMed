<script setup>
import { ref, computed, onMounted, watch } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { api } from './api.js';
import { state, can } from './store.js';
import { ROUTES, premierePage } from './router.js';
import Login from './components/Login.vue';
import DialogHost from './components/DialogHost.vue';
import IdleGuard from './components/IdleGuard.vue';
import PasswordModal from './components/PasswordModal.vue';
import BrandMark from './components/BrandMark.vue';
import { brand } from './brand.js';
import Icone from './components/Icone.vue';

const router = useRouter(), route = useRoute();
const userMenu = ref(false), pwModal = ref(false), recherche = ref('');

onMounted(async () => {
  try { state.me = await api.get('/auth/me'); } catch { state.me = null; }
  state.ready = true;
});
watch(() => state.me, (me) => {
  if (!me) return;
  const r = ROUTES.find((x) => x.name === route.name);
  if (route.name === 'racine' || (r && !r.allowed())) router.replace({ name: premierePage() });
});

// Menu horizontal : libellé + pictogramme ; l'administration en pictogrammes seuls à droite
const MENU = [['accueil', 'Accueil'], ['voyages', 'Voyages'], ['locations', 'Location'], ['ventes', 'Ventes'], ['reglements', 'Règlements'], ['banque', 'Banque'], ['caisse', 'Caisse'], ['clients', 'Clients'], ['flotte', 'Flotte'],
  ['fournisseurs', 'Fournisseurs'], ['dashboard', 'Pilotage']];
const ADMIN = [['parametres', 'Paramètres'], ['utilisateurs', 'Utilisateurs et rôles'], ['journal', "Journal d'activité"]];
const ACTIF = { voyage: 'voyages', contrat: 'locations', parc: 'locations', engin: 'locations', ordre: 'atelier', document_vente: 'ventes', document_achat: 'achats', inventaire: 'stock', releve: 'reglements' };
const visible = (n) => ROUTES.find((r) => r.name === n)?.allowed();
const menu = computed(() => MENU.filter(([n]) => visible(n)));
const admin = computed(() => ADMIN.filter(([n]) => visible(n)));
const actif = (n) => route.name === n || ACTIF[route.name] === n;
const lien = (n) => (n === 'accueil' ? '/accueil' : ROUTES.find((r) => r.name === n)?.path);

// Compteurs des boutons Location et Atelier : rafraîchis à chaque changement de page et après chaque enregistrement
const cpt = ref({});
async function compteurs() { if (!state.me || !(can('location', 'voir') || can('voyages', 'voir'))) return; try { cpt.value = await api.get('/activites/compteurs'); } catch { /* sans gravité */ } }
watch(() => [state.me, route.fullPath, state.version], compteurs, { immediate: true });

const initials = computed(() => (state.me ? state.me.user.nom.split(/[\s—-]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') : ''));
const dateLabel = (() => { const s = new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); return s.charAt(0).toUpperCase() + s.slice(1); })();

function chercher() {
  const t = recherche.value.trim(); if (!t) return;
  router.push({ path: '/articles', query: { q: t } }); recherche.value = '';
}
async function logout() {
  try { await api.post('/auth/logout'); } catch { /* on déconnecte quand même */ }
  state.me = null; userMenu.value = false; router.replace('/');
}
function closeMenus(e) { if (!e.target.closest('.user-select-wrap')) userMenu.value = false; }
</script>

<template>
  <div v-if="!state.ready" class="loading">Chargement…</div>
  <Login v-else-if="!state.me" />
  <router-view v-else-if="route.meta.nu" />
  <div v-else class="shell" @click="closeMenus">
    <IdleGuard />
    <div class="strip no-print">
      <span><span class="strip-dot"></span>{{ state.me.societe?.raison_sociale || brand.nom }} · {{ state.me.societe?.ville || brand.ville }} · {{ dateLabel }}</span>
      <button class="strip-out" @click="logout"><Icone nom="deconnexion" :taille="14" /> Se déconnecter</button>
    </div>

    <header class="hdr no-print">
      <router-link to="/accueil" class="hdr-brand" aria-label="Accueil">
        <BrandMark :height="44" />
        <span class="hdr-name">{{ (state.me.societe?.raison_sociale || brand.nom).toUpperCase() }}<small>{{ brand.sous }}</small></span>
      </router-link>
      <form v-if="can('articles', 'voir')" class="hdr-search" role="search" @submit.prevent="chercher">
        <Icone nom="recherche" :taille="20" />
        <label for="rech-globale" class="sr-only">Rechercher une pièce</label>
        <input id="rech-globale" v-model="recherche" placeholder="Référence, OEM, désignation ou engin (ex. 1R0750, JCB 3CX)" autocomplete="off">
        <button type="submit" aria-label="Rechercher"><Icone nom="fleche" :taille="20" /></button>
      </form>
      <div class="hdr-actions">
        <router-link v-if="can('voyages', 'voir')" to="/voyages" class="hdr-big" :class="{ on: actif('voyages') }"><Icone nom="voyages" :taille="22" />
          <span class="hdr-big-txt">Voyages<small v-if="cpt.voyages">{{ cpt.voyages.jour }} aujourd'hui<b v-if="cpt.voyages.a_facturer" style="color:#FED7AA"> · {{ cpt.voyages.a_facturer }} à facturer</b></small></span></router-link>
        <router-link v-if="can('location', 'voir')" to="/locations" class="hdr-big loc" :class="{ on: actif('locations') }"><Icone nom="locations" :taille="22" />
          <span class="hdr-big-txt">Location<small v-if="cpt.location">{{ cpt.location.loues }} / {{ cpt.location.engins }} loués<b v-if="cpt.location.retards"> · {{ cpt.location.retards }} en retard</b></small></span></router-link>

        <div class="user-select-wrap">
          <button class="hdr-user" :aria-expanded="userMenu" @click.stop="userMenu = !userMenu">
            <span class="avatar">{{ initials }}</span>
            <span class="hdr-user-txt"><b>{{ state.me.user.nom }}</b><small>{{ state.me.role.libelle }}</small></span>
          </button>
          <div class="societe-menu" :class="{ open: userMenu }" style="right:0;left:auto;min-width:240px;top:calc(100% + 6px)">
            <div class="user-menu-item" @click="pwModal = true; userMenu = false">Changer mon mot de passe</div>
            <div class="user-menu-item" @click="logout">Se déconnecter</div>
          </div>
        </div>
      </div>
    </header>

    <nav class="navbar no-print" aria-label="Menu principal">
      <div class="navbar-in">
        <router-link v-for="[n, l] in menu" :key="n" :to="lien(n)" class="nav-tab" :class="{ on: actif(n) }"><Icone :nom="n" :taille="18" />{{ l }}</router-link>
        <span class="nav-sep"></span>
        <router-link v-for="[n, l] in admin" :key="n" :to="lien(n)" class="nav-tab icon-only" :class="{ on: actif(n) }" :title="l" :aria-label="l"><Icone :nom="n" :taille="18" /></router-link>
      </div>
    </nav>

    <main class="content"><div class="content-in"><router-view /></div></main>
  </div>
  <PasswordModal v-if="pwModal" @close="pwModal = false" />
  <DialogHost />
</template>
