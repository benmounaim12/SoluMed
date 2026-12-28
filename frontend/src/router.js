import { createRouter, createWebHistory } from 'vue-router';
import { can, canAny, state } from './store.js';
import Articles from './pages/Articles.vue';
import Accueil from './pages/Accueil.vue';
import Clients from './pages/Clients.vue';
import ClientFiche from './pages/ClientFiche.vue';
import CamionSituation from './pages/CamionSituation.vue';
import FournisseurFiche from './pages/FournisseurFiche.vue';
import Fournisseurs from './pages/Fournisseurs.vue';
import Stock from './pages/Stock.vue';
import Parametres from './pages/Parametres.vue';
import Utilisateurs from './pages/Utilisateurs.vue';
import Journal from './pages/Journal.vue';
import Ventes from './pages/Ventes.vue';
import DocumentVente from './pages/DocumentVente.vue';
import Comptoir from './pages/Comptoir.vue';
import TicketImpression from './pages/TicketImpression.vue';
import Reglements from './pages/Reglements.vue';
import Releve from './pages/Releve.vue';
import Achats from './pages/Achats.vue';
import DocumentAchat from './pages/DocumentAchat.vue';
import Inventaire from './pages/Inventaire.vue';
import TableauDeBord from './pages/TableauDeBord.vue';
import Parc from './pages/Parc.vue';
import Banque from './pages/Banque.vue';
import Caisse from './pages/Caisse.vue';
import Voyages from './pages/Voyages.vue';
import Flotte from './pages/Flotte.vue';
import EnginFiche from './pages/EnginFiche.vue';
import Locations from './pages/Locations.vue';
import ContratLocation from './pages/ContratLocation.vue';
import Atelier from './pages/Atelier.vue';
import OrdreReparation from './pages/OrdreReparation.vue';

export const ROUTES = [
  { path: '/', name: 'racine', component: Accueil, allowed: () => true },
  { path: '/accueil', name: 'accueil', component: Accueil, allowed: () => true },
  { path: '/articles', name: 'articles', component: Articles, allowed: () => can('articles', 'voir') },
  { path: '/stock', name: 'stock', component: Stock, allowed: () => can('stock', 'voir') },
  { path: '/clients', name: 'clients', component: Clients, allowed: () => can('clients', 'voir') },
  { path: '/clients/:id', name: 'fiche_client', component: ClientFiche, allowed: () => can('clients', 'voir') },
  { path: '/camions/:id', name: 'situation_camion', component: CamionSituation, allowed: () => can('flotte', 'voir') || can('voyages', 'voir') },
  { path: '/fournisseurs', name: 'fournisseurs', component: Fournisseurs, allowed: () => can('fournisseurs', 'voir') },
  { path: '/fournisseurs/:id', name: 'fiche_fournisseur', component: FournisseurFiche, allowed: () => can('fournisseurs', 'voir') },
  { path: '/ventes', name: 'ventes', component: Ventes, allowed: () => canAny([['ventes', 'voir'], ['comptoir', 'voir']]) },
  { path: '/ventes/:id', name: 'document_vente', component: DocumentVente, allowed: () => canAny([['ventes', 'voir'], ['comptoir', 'voir']]) },
  { path: '/comptoir', name: 'comptoir', component: Comptoir, allowed: () => can('comptoir', 'voir') },
  { path: '/impression/ticket/:id', name: 'impression_ticket', component: TicketImpression, meta: { nu: true }, allowed: () => canAny([['ventes', 'voir'], ['comptoir', 'voir']]) },
  { path: '/reglements', name: 'reglements', component: Reglements, allowed: () => can('reglements', 'voir') },
  { path: '/releve/:sens/:id', name: 'releve', component: Releve, allowed: () => canAny([['clients', 'voir'], ['fournisseurs', 'voir']]) },
  { path: '/achats', name: 'achats', component: Achats, allowed: () => can('achats', 'voir') },
  { path: '/achats/:id', name: 'document_achat', component: DocumentAchat, allowed: () => can('achats', 'voir') },
  { path: '/stock/inventaire', name: 'inventaire', component: Inventaire, allowed: () => can('stock', 'voir') },
  { path: '/voyages', name: 'voyages', component: Voyages, allowed: () => can('voyages', 'voir') },
  { path: '/flotte', name: 'flotte', component: Flotte, allowed: () => canAny([['flotte', 'voir'], ['voyages', 'voir']]) },
  { path: '/banque', name: 'banque', component: Banque, allowed: () => can('banque', 'voir') },
  { path: '/caisse', name: 'caisse', component: Caisse, allowed: () => can('caisse', 'voir') },
  { path: '/locations', name: 'locations', component: Locations, allowed: () => can('location', 'voir') },
  { path: '/locations/:id', name: 'contrat', component: ContratLocation, allowed: () => can('location', 'voir') },
  { path: '/parc', name: 'parc', component: Parc, allowed: () => canAny([['parc', 'voir'], ['location', 'voir']]) },
  { path: '/parc/:id', name: 'engin', component: EnginFiche, allowed: () => canAny([['parc', 'voir'], ['location', 'voir'], ['atelier', 'voir']]) },
  { path: '/atelier', name: 'atelier', component: Atelier, allowed: () => can('atelier', 'voir') },
  { path: '/atelier/:id', name: 'ordre', component: OrdreReparation, allowed: () => can('atelier', 'voir') },
  { path: '/tableau-de-bord', name: 'dashboard', component: TableauDeBord, allowed: () => can('tableau_de_bord', 'voir') },
  { path: '/parametres', name: 'parametres', component: Parametres, allowed: () => can('parametres', 'voir') },
  { path: '/utilisateurs', name: 'utilisateurs', component: Utilisateurs, allowed: () => canAny([['utilisateurs', 'voir'], ['roles', 'voir']]) },
  { path: '/journal', name: 'journal', component: Journal, allowed: () => can('journal', 'voir') },
];

const router = createRouter({ history: createWebHistory(), routes: ROUTES });
// Page d'accueil selon le rôle : tableau de bord, sinon comptoir, sinon catalogue…
// le caissier (comptoir sans ventes) arrive directement au comptoir ; les autres sur l'accueil
export const premierePage = () => (can('comptoir', 'creer') && !can('ventes', 'voir') ? 'comptoir' : can('voyages', 'creer') && !can('ventes', 'voir') ? 'voyages' : 'accueil');
router.beforeEach((to) => {
  if (to.name === 'racine') return state.me ? { name: premierePage() } : true;
  const r = ROUTES.find((x) => x.name === to.name);
  if (state.me && r && !r.allowed()) { const n = premierePage(); return n === to.name ? true : { name: n }; }
  return true;
});
export default router;
