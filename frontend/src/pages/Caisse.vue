<script setup>
// Registre de caisse : toutes les recettes et dépenses saisies librement, solde courant, visa du gérant, export et impression.
import { ref, computed, watch, onMounted } from 'vue';
import Modal from '../components/Modal.vue';
import NouveauMateriau from '../components/NouveauMateriau.vue';
import Icone from '../components/Icone.vue';
import { api, qs } from '../api.js';
import { can, notify, confirmDialog } from '../store.js';
import { fmt, fdate, fdatetime, today, downloadCSV, UNITE_COURTE } from '../utils.js';

const MODES = { especes: 'Espèces', cheque: 'Chèque', virement: 'Virement', effet: 'Effet' };
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function bornes(p) {
  const d = new Date(), y = d.getFullYear(), m = d.getMonth();
  if (p === 'mois') return [iso(new Date(y, m, 1)), iso(new Date(y, m + 1, 0))];
  if (p === 'mois_prec') return [iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0))];
  if (p === 'annee') return [`${y}-01-01`, `${y}-12-31`];
  if (p === 'tout') return ['', ''];
  return null;
}
const periode = ref('mois');
const [d0, a0] = bornes('mois');
const du = ref(d0), au = ref(a0), recherche = ref(''), sens = ref(''), categorie = ref(''), vehicule = ref(''), aValider = ref(false), fournisseur = ref('');
// Listes de saisie : fournisseurs, matériaux (carrière habituelle, prix d'achat si permis), chauffeurs et leur camion
const listes = ref({ fournisseurs: [], materiaux: [], chauffeurs: [] });
const fournisseursActifs = computed(() => listes.value.fournisseurs.filter((f) => f.actif || f.id === op.value?.fournisseur_id || f.id === dep.value?.fournisseur_id));
const materiauxActifs = computed(() => listes.value.materiaux.filter((m) => m.actif || m.id === op.value?.materiau_id || m.id === dep.value?.materiau_id));
const unite = (m) => UNITE_COURTE[m?.unite] || 'm³';
const matDe = (id) => listes.value.materiaux.find((m) => m.id === id);
// Matériau choisi : la carrière habituelle devient le fournisseur, et le montant est proposé (prix d'achat × quantité)
// « + Nouveau matériau » dans la liste : création rapide, puis il est choisi
const nouveauMatPour = ref(null);
function majMateriau(o) {
  if (o.materiau_id === '__nouveau') { o.materiau_id = ''; nouveauMatPour.value = o; return; }
  const m = matDe(o.materiau_id); if (!m) return;
  if (!o.fournisseur_id && m.carriere_id) o.fournisseur_id = m.carriere_id;
  if (m.prix_achat && Number(o.quantite) > 0 && !o.montantTouche) o.montant = Math.round(m.prix_achat * Number(o.quantite) * 100) / 100;
}
// Fonds de route des chauffeurs : remis par la caisse, dépensé, rendu, en main
const fonds = ref(null), ficheFonds = ref(null), dep = ref(null);
const enMain = (id) => fonds.value?.find((c) => c.id === id)?.en_main ?? null;
const chargerFonds = async () => { fonds.value = await api.get('/caisse/fonds-chauffeurs').catch((e) => { notify(e.message); return []; }); };
async function voirFonds() { if (fonds.value && !ficheFonds.value) { fonds.value = null; return; } await chargerFonds(); }
async function ouvrirFiche(id) { ficheFonds.value = await api.get('/caisse/fonds-chauffeurs/' + id).catch((e) => { notify(e.message); return null; }); }
async function rafraichirFonds() { await chargerFonds(); if (ficheFonds.value) await ouvrirFiche(ficheFonds.value.id); }
const nouvelleDep = (c) => { dep.value = { chauffeur_id: c.id, chauffeur_nom: c.nom, date_depense: today(), montant: '', libelle: '', categorie_id: '', fournisseur_id: '', materiau_id: '', quantite: '', reference: '', remarque: '', camion_id: c.camion_id || '' }; };
const modifierDep = (m) => { dep.value = { ...m, date_depense: m.date, chauffeur_id: ficheFonds.value.id, chauffeur_nom: ficheFonds.value.nom, categorie_id: m.categorie_id || '', fournisseur_id: m.fournisseur_id || '', materiau_id: m.materiau_id || '', quantite: m.quantite ?? '', camion_id: m.camion_id || '', montantTouche: true }; };
async function enregistrerDep() {
  const corps = { ...dep.value, categorie_id: dep.value.categorie_id || null, fournisseur_id: dep.value.fournisseur_id || null, materiau_id: dep.value.materiau_id || null, camion_id: dep.value.camion_id || null };
  const r = dep.value.id ? await api.put('/caisse/fonds-chauffeurs/depenses/' + dep.value.id, corps) : await api.post(`/caisse/fonds-chauffeurs/${dep.value.chauffeur_id}/depenses`, corps);
  notify(r.depasse ? `Dépense enregistrée. Le chauffeur a avancé ${fmt(r.depasse)} Dhs de sa poche : la caisse les lui doit.` : 'Dépense du chauffeur enregistrée.');
  await rafraichirFonds();
}
async function supprimerDep(m) {
  if (!(await confirmDialog(`Supprimer la dépense « ${m.libelle} » (${fmt(m.montant)} Dhs) ? Elle sera rajoutée à ce que le chauffeur a en main.`, 'Supprimer'))) return;
  try { await api.del('/caisse/fonds-chauffeurs/depenses/' + m.id); await rafraichirFonds(); } catch (x) { notify(x.message); }
}
// Depuis la fiche du chauffeur : remettre des fonds, ou encaisser le reliquat qu'il rend
function remettreFonds(c) { nouvelle('depense'); Object.assign(op.value, { nature: 'fonds', fonds_chauffeur_id: c.id, libelle: `Fonds de route — ${c.nom}` }); }
function reliquat(c) { nouvelle('recette'); Object.assign(op.value, { nature: 'fonds', fonds_chauffeur_id: c.id, libelle: `Reliquat rendu — ${c.nom}`, montant: c.en_main > 0 ? c.en_main : '' }); }
// Engins du parc et camions de voyages auxquels associer une recette ou une charge
const vehicules = ref([]), parVehicule = ref(null), chauffeurs = ref([]);
const COLL = new Intl.Collator('fr', { sensitivity: 'base', numeric: true });
const vehiculesActifs = computed(() => [...vehicules.value].filter((x) => x.actif).sort((a, b) => COLL.compare(a.code, b.code)));
const libVehicule = (x) => `${x.code} · ${x.libelle || ''}`;
const data = ref(null), cats = ref([]), op = ref(null), reglages = ref(null), selection = ref(new Set());
const ordre = ref('recent');
const peutValider = computed(() => can('caisse', 'valider'));

async function charger() {
  selection.value = new Set();
  data.value = await api.get('/caisse' + qs({ du: du.value, au: au.value, q: recherche.value, sens: sens.value, categorie: categorie.value, a_valider: aValider.value ? '1' : '', vehicule: vehicule.value, fournisseur: fournisseur.value }))
    .catch((e) => { notify(e.message); return null; });
}
const chargerCats = async () => { cats.value = await api.get('/caisse/categories?tous=1').catch(() => []); };
watch(periode, (p) => { const b = bornes(p); if (b) [du.value, au.value] = b; });
let t = null;
watch([du, au, sens, categorie, vehicule, aValider, fournisseur], charger);
watch([du, au], () => { if (parVehicule.value) voirParVehicule(true); });
async function voirParVehicule(garder = false) {
  if (parVehicule.value && !garder) { parVehicule.value = null; return; }
  parVehicule.value = await api.get('/caisse/par-vehicule' + qs({ du: du.value, au: au.value })).catch((e) => { notify(e.message); return null; });
}
watch(recherche, () => { clearTimeout(t); t = setTimeout(charger, 300); });
const lignes = computed(() => { const l = data.value?.ecritures || []; return ordre.value === 'recent' ? [...l].reverse() : l; });
// Paie d'un chauffeur : dépense de la catégorie « Salaires et avances chauffeurs »
const CAT_PAIE = 'Salaires et avances chauffeurs';
const estPaie = (o) => o && o.nature !== 'fonds' && o.sens === 'depense' && (cats.value.find((c) => c.id === o.categorie_id)?.libelle === CAT_PAIE || (!o.categorie_id && o.chauffeur_id));
// Catégories de la saisie (sans celles des fonds de route, posées automatiquement)
const CATS_FONDS = ['Fonds remis aux chauffeurs (route)', 'Reliquat rendu par un chauffeur'];
const catsSens = (s) => cats.value.filter((c) => c.sens === s && c.actif && !CATS_FONDS.includes(c.libelle));
const selectionnables = computed(() => lignes.value.filter((e) => !e.valide_le));
const toutCoche = computed(() => selectionnables.value.length > 0 && selectionnables.value.every((e) => selection.value.has(e.id)));
function cocher(e, on) { const s = new Set(selection.value); if (on) s.add(e.id); else s.delete(e.id); selection.value = s; }
const cocherTout = (on) => { selection.value = on ? new Set(selectionnables.value.map((e) => e.id)) : new Set(); };

const nouvelle = (s) => { op.value = { sens: s, nature: 'normal', date_ecriture: today(), montant: '', libelle: '', mode: 'especes', reference: '', categorie_id: '', tiers: '', remarque: '', chauffeur_id: '', paie_mois: today().slice(0, 7),
  vehicule: vehicule.value && vehicule.value !== 'aucun' ? vehicule.value : '', fournisseur_id: fournisseur.value || '', materiau_id: '', quantite: '', fonds_chauffeur_id: '' }; if (fonds.value === null) chargerFonds(); };
const modifier = (e) => { op.value = { ...e, nature: e.fonds_chauffeur_id ? 'fonds' : 'normal', date_ecriture: e.date, categorie_id: e.categorie_id || '', chauffeur_id: e.chauffeur_id || '', paie_mois: e.paie_mois_txt || today().slice(0, 7),
  vehicule: e.engin_id ? 'e:' + e.engin_id : e.camion_id ? 'c:' + e.camion_id : '', fournisseur_id: e.fournisseur_id || '', materiau_id: e.materiau_id || '', quantite: e.quantite ?? '', fonds_chauffeur_id: e.fonds_chauffeur_id || '', montantTouche: true };
  if (fonds.value === null) chargerFonds(); };
async function enregistrer() {
  const o = op.value, f = o.nature === 'fonds';
  const [t, id] = (o.vehicule || '').split(':');
  const corps = { ...o, categorie_id: f ? null : o.categorie_id || null, engin_id: !f && t === 'e' ? id : null, camion_id: !f && t === 'c' ? id : null,
    chauffeur_id: estPaie(o) && o.chauffeur_id ? o.chauffeur_id : null, paie_mois: estPaie(o) && o.chauffeur_id ? o.paie_mois : null,
    fonds_chauffeur_id: f ? o.fonds_chauffeur_id || null : null,
    fournisseur_id: !f && o.sens === 'depense' ? o.fournisseur_id || null : null, materiau_id: !f && o.sens === 'depense' ? o.materiau_id || null : null, quantite: !f && o.sens === 'depense' && o.materiau_id ? o.quantite : null,
    tiers: f ? null : o.tiers };
  if (o.id) await api.put('/caisse/' + o.id, corps); else await api.post('/caisse', corps);
  notify(o.id ? 'Opération modifiée.' : 'Opération enregistrée.'); await charger();
  if (f || fonds.value) await rafraichirFonds();
}
// Chauffeur choisi pour des fonds de route : libellé proposé
watch(() => op.value?.fonds_chauffeur_id, (id) => {
  const o = op.value; if (!o || !id || o.id) return;
  const c = listes.value.chauffeurs.find((x) => x.id === id); if (!c) return;
  if (!o.libelle || /^(Fonds de route|Reliquat rendu) — /.test(o.libelle)) o.libelle = `${o.sens === 'depense' ? 'Fonds de route' : 'Reliquat rendu'} — ${c.nom}`;
});
watch(() => op.value?.sens, (s, avant) => { if (op.value && avant && s !== avant) { op.value.categorie_id = ''; if (op.value.nature === 'fonds' && op.value.fonds_chauffeur_id) op.value.libelle = ''; } });
async function supprimer(e) {
  if (!(await confirmDialog(`Supprimer « ${e.libelle} » (${fmt(e.montant)} Dhs) ? Le solde sera recalculé.`, 'Supprimer'))) return;
  try { await api.del('/caisse/' + e.id); await charger(); } catch (x) { notify(x.message); }
}
async function valider(ids) {
  if (!ids.length) return;
  if (ids.length > 1 && !(await confirmDialog(`Valider ${ids.length} opérations ? Une opération validée ne peut plus être modifiée ni supprimée sans retirer d'abord la validation.`, 'Valider'))) return;
  try { await api.post('/caisse/valider', { ids }); await charger(); } catch (x) { notify(x.message); }
}
async function devalider(e) {
  if (!(await confirmDialog(`Retirer la validation de « ${e.libelle} » ? L'opération redeviendra modifiable (noté dans le journal).`, 'Retirer la validation'))) return;
  try { await api.post(`/caisse/${e.id}/devalider`); await charger(); } catch (x) { notify(x.message); }
}

// Réglages : solde d'ouverture et catégories
const ouvrirReglages = () => { reglages.value = { solde: data.value?.ouverture.solde ?? 0, date: data.value?.ouverture.date || today(), nouvelle: '', sensNouvelle: 'depense' }; };
async function enregistrerOuverture() {
  await api.put('/caisse/ouverture', { solde: reglages.value.solde, date: reglages.value.date });
  notify('Solde d\'ouverture enregistré.'); await charger();
}
async function ajouterCategorie() {
  try { await api.post('/caisse/categories', { libelle: reglages.value.nouvelle, sens: reglages.value.sensNouvelle }); reglages.value.nouvelle = ''; await chargerCats(); }
  catch (x) { notify(x.message); }
}
async function basculerCategorie(c) { try { await api.put('/caisse/categories/' + c.id, { actif: !c.actif }); await chargerCats(); } catch (x) { notify(x.message); } }

const exporter = () => downloadCSV(`registre-caisse${du.value ? '-' + du.value : ''}.csv`, [['Date', 'Libellé', 'Catégorie', 'Engin / camion', 'Tiers', 'Matériau', 'Quantité', 'Fonds chauffeur', 'Mode', 'Référence', 'Recette', 'Dépense', 'Solde', 'Remarque', 'Saisi par', 'Saisi le', 'Validé par', 'Validé le'],
  ...(data.value?.ecritures || []).map((e) => [fdate(e.date), e.libelle, e.categorie || '', e.vehicule || '', e.tiers || '', e.materiau_libelle || '', e.quantite ?? '', e.fonds_chauffeur_nom || '', MODES[e.mode], e.reference || '', e.sens === 'recette' ? e.montant : '', e.sens === 'depense' ? e.montant : '',
    e.solde, e.remarque || '', e.saisi_par || '', fdatetime(e.cree_le), e.valide_par_nom || '', e.valide_le ? fdatetime(e.valide_le) : ''])]);
const imprimer = () => window.print();
onMounted(async () => {
  vehicules.value = await api.get('/caisse/vehicules').catch(() => []);
  listes.value = await api.get('/caisse/listes').catch(() => ({ fournisseurs: [], materiaux: [], chauffeurs: [] }));
  chauffeurs.value = listes.value.chauffeurs.filter((c) => c.actif);
  await chargerCats(); await charger();
});
</script>
<template>
  <div class="page active">
    <div class="page-head">
      <div><h1>Registre de caisse</h1><div class="sub">Toutes les recettes et dépenses de la caisse, avec le solde après chaque opération.</div></div>
      <div class="no-print">
        <template v-if="can('caisse', 'exporter')"><button class="btn ghost" @click="exporter">Exporter (CSV)</button> <button class="btn ghost" @click="imprimer">Imprimer</button> </template>
        <button v-if="peutValider" class="btn ghost" @click="ouvrirReglages">Réglages</button>
        <template v-if="can('caisse', 'creer')">
          <button class="btn ghost" style="color:var(--green)" @click="nouvelle('recette')"><Icone nom="plus" :taille="17" /> Recette</button>
          <button class="btn amber" @click="nouvelle('depense')"><Icone nom="plus" :taille="17" /> Dépense</button></template>
      </div>
    </div>

    <div class="card no-print" style="padding:12px 14px;display:flex;gap:10px;flex-wrap:wrap;align-items:center">
      <select v-model="periode" aria-label="Période"><option value="mois">Ce mois</option><option value="mois_prec">Mois dernier</option><option value="annee">Cette année</option>
        <option value="tout">Tout</option><option value="perso">Période choisie</option></select>
      <label class="sub-note">Du <input v-model="du" type="date" @change="periode = 'perso'"></label><label class="sub-note">au <input v-model="au" type="date" @change="periode = 'perso'"></label>
      <select v-model="sens" aria-label="Sens"><option value="">Recettes et dépenses</option><option value="recette">Recettes</option><option value="depense">Dépenses</option></select>
      <select v-model="categorie" aria-label="Catégorie"><option value="">Toutes catégories</option>
        <optgroup label="Recettes"><option v-for="c in cats.filter((x) => x.sens === 'recette')" :key="c.id" :value="c.id">{{ c.libelle }}</option></optgroup>
        <optgroup label="Dépenses"><option v-for="c in cats.filter((x) => x.sens === 'depense')" :key="c.id" :value="c.id">{{ c.libelle }}</option></optgroup></select>
      <select v-model="vehicule" aria-label="Engin ou camion"><option value="">Tous engins et camions</option><option value="aucun">Sans engin associé</option>
        <option v-for="x in vehiculesActifs" :key="x.id" :value="x.id">{{ libVehicule(x) }}</option></select>
      <select v-if="listes.fournisseurs.length" v-model="fournisseur" aria-label="Fournisseur"><option value="">Tous fournisseurs</option>
        <option v-for="f in listes.fournisseurs" :key="f.id" :value="f.id">{{ f.nom }}</option></select>
      <input v-model="recherche" placeholder="Libellé, tiers, n° de pièce…" style="flex:1;min-width:200px;padding:8px 10px">
      <button v-if="chauffeurs.length" type="button" class="btn ghost small" :class="{ on: fonds && !op }" @click="voirFonds()">💼 Fonds des chauffeurs</button>
      <button type="button" class="btn ghost small" :class="{ on: parVehicule }" @click="voirParVehicule()">{{ parVehicule ? 'Masquer le bilan par engin' : 'Bilan par engin' }}</button>
      <button type="button" class="btn ghost small" @click="ordre = ordre === 'recent' ? 'ancien' : 'recent'">{{ ordre === 'recent' ? '↓ Plus récentes d\'abord' : '↑ Plus anciennes d\'abord' }}</button>
    </div>

    <div v-if="data" class="kpi-row">
      <div class="kpi"><div class="label">{{ du ? 'Solde au ' + fdate(du) : 'Solde d\'ouverture' }}</div><div class="value mono">{{ fmt(data.solde_debut) }}</div>
        <div class="sub-note">{{ du ? 'avant la période' : 'au ' + fdate(data.ouverture.date) }}</div></div>
      <div class="kpi"><div class="label">Recettes</div><div class="value mono" style="color:var(--green)">{{ fmt(data.recettes) }}</div></div>
      <div class="kpi"><div class="label">Dépenses</div><div class="value mono" style="color:var(--red)">{{ fmt(data.depenses) }}</div></div>
      <div class="kpi"><div class="label">{{ au ? 'Solde au ' + fdate(au) : 'Solde actuel' }}</div><div class="value mono" :style="{ color: data.solde_fin < 0 ? 'var(--red)' : '' }">{{ fmt(data.solde_fin) }}</div>
        <div class="sub-note">solde actuel de la caisse : {{ fmt(data.solde_actuel) }}</div></div>
    </div>

    <div v-if="fonds && chauffeurs.length" class="card" style="margin-bottom:14px"><div class="card-head" style="padding:12px 16px;display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap">
        <div><h3 style="margin:0;font-size:15px">💼 Fonds de route des chauffeurs</h3><span class="sub-note">argent remis par la caisse, dépensé par le chauffeur (carrière, gasoil, péage…), rendu, et ce qu'il a encore en main · cliquez un chauffeur pour son détail</span></div>
        <button type="button" class="link-btn" @click="fonds = null">fermer</button></div>
      <div class="tablewrap"><table>
        <thead><tr><th>Chauffeur</th><th class="num">Remis par la caisse</th><th class="num">Dépensé (justifié)</th><th class="num">Rendu</th><th class="num">En main</th><th>Dernier mouvement</th><th class="no-print"></th></tr></thead>
        <tbody>
          <tr v-for="c in fonds" :key="c.id" class="row-click" @click="ouvrirFiche(c.id)">
            <td><b>{{ c.nom }}</b> <span v-if="c.camion_code" class="sub-note">· {{ c.camion_code }}</span><span v-if="!c.actif" class="sub-note"> · inactif</span></td>
            <td class="num mono">{{ fmt(c.remis) }}</td><td class="num mono" style="color:var(--red)">{{ fmt(c.depense) }}</td><td class="num mono">{{ fmt(c.rendu) }}</td>
            <td class="num mono"><b :style="{ color: c.en_main < 0 ? 'var(--red)' : c.en_main > 0 ? 'var(--green)' : '' }">{{ fmt(c.en_main) }}</b><div v-if="c.en_main < 0" class="sub-note" style="color:var(--red)">la caisse lui doit</div></td>
            <td class="sub-note">{{ c.dernier ? fdate(c.dernier) : '—' }}</td>
            <td class="no-print" style="white-space:nowrap" @click.stop>
              <button v-if="can('caisse', 'creer') && c.actif" class="btn ghost small" @click="remettreFonds(c)">Remettre des fonds</button>
              <button v-if="can('caisse', 'creer')" class="btn ghost small" style="margin-left:4px" @click="nouvelleDep(c)">+ Dépense</button></td></tr>
          <tr v-if="!fonds.length"><td colspan="7" class="empty-state">Aucun chauffeur.</td></tr>
        </tbody></table></div></div>

    <div v-if="parVehicule" class="card" style="margin-bottom:14px"><div class="card-head" style="padding:12px 16px"><h3 style="margin:0;font-size:15px">Bilan par engin et camion</h3><span class="sub-note">période choisie · cliquez une ligne pour voir ses opérations</span></div>
      <div class="tablewrap"><table>
        <thead><tr><th>Engin / camion</th><th class="num">Opérations</th><th class="num">Recettes</th><th class="num">Charges</th><th class="num">Résultat</th></tr></thead>
        <tbody>
          <tr v-for="x in parVehicule" :key="x.id" class="row-click" @click="vehicule = x.id"><td><b class="mono">{{ x.code }}</b> · {{ x.libelle }} <span class="sub-note">{{ x.type === 'camion' ? 'camion' : '' }}</span></td>
            <td class="num">{{ x.nb }}</td><td class="num mono" style="color:var(--green)">{{ fmt(x.recettes) }}</td><td class="num mono" style="color:var(--red)">{{ fmt(x.depenses) }}</td>
            <td class="num mono"><b :style="{ color: x.recettes - x.depenses < 0 ? 'var(--red)' : '' }">{{ fmt(x.recettes - x.depenses) }}</b></td></tr>
          <tr v-if="!parVehicule.length"><td colspan="5" class="empty-state">Aucune opération associée à un engin sur cette période.</td></tr>
        </tbody></table></div></div>

    <div v-if="data && (data.a_valider || aValider)" class="info-box no-print" style="margin-bottom:12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <span><b>{{ data.a_valider }}</b> opération(s) en attente de validation.</span>
      <button class="btn ghost small" @click="aValider = !aValider">{{ aValider ? 'Afficher toutes les opérations' : 'Afficher seulement celles à valider' }}</button>
      <button v-if="peutValider && selection.size" class="btn amber small" @click="valider([...selection])">✓ Valider la sélection ({{ selection.size }})</button>
    </div>

    <div class="card"><div class="tablewrap"><table>
      <thead><tr><th v-if="peutValider" class="no-print" style="width:30px"><input type="checkbox" :checked="toutCoche" :disabled="!selectionnables.length" aria-label="Tout sélectionner" @change="cocherTout($event.target.checked)"></th>
        <th>Date</th><th>Libellé</th><th class="num">Recettes</th><th class="num">Dépenses</th><th class="num">Solde</th><th>Remarque</th><th class="no-print"></th></tr></thead>
      <tbody>
        <tr v-for="e in lignes" :key="e.id">
          <td v-if="peutValider" class="no-print"><input v-if="!e.valide_le" type="checkbox" :checked="selection.has(e.id)" :aria-label="'Sélectionner ' + e.libelle" @change="cocher(e, $event.target.checked)"></td>
          <td style="white-space:nowrap">{{ fdate(e.date) }}</td>
          <td><b>{{ e.libelle }}</b><div>
            <span v-if="e.vehicule" class="chip fg">🚜 {{ e.vehicule }}</span>
            <span v-if="e.chauffeur_nom" class="chip fg">👷 Paie {{ e.chauffeur_nom }} · {{ e.paie_mois_txt }}</span>
            <router-link v-if="e.voyage_id" class="chip fg" :to="{ path: '/voyages', query: { voyage: e.voyage_id } }" title="Achat carrière du BL : il se modifie depuis le BL">🚚 BL {{ e.voyage_numero }}</router-link>
            <span v-if="e.fonds_chauffeur_nom" class="chip fg" style="cursor:pointer" title="Voir les fonds de ce chauffeur" @click="ouvrirFiche(e.fonds_chauffeur_id)">💼 {{ e.sens === 'depense' ? 'Fonds remis à' : 'Reliquat rendu par' }} {{ e.fonds_chauffeur_nom }}</span>
            <span v-if="e.materiau_libelle" class="chip">⛰ {{ e.materiau_libelle }}<template v-if="e.quantite"> · {{ String(e.quantite).replace('.', ',') }} {{ UNITE_COURTE[e.materiau_unite] || 'm³' }}</template></span>
            <span v-if="e.categorie" class="chip">{{ e.categorie }}</span>
            <span v-if="e.tiers" class="chip">{{ e.fournisseur_id ? '🏭 ' : '' }}{{ e.tiers }}</span>
            <span v-if="e.mode !== 'especes'" class="chip">{{ MODES[e.mode] }}<template v-if="e.reference"> · n° {{ e.reference }}</template></span>
            <span v-else-if="e.reference" class="chip">Pièce n° {{ e.reference }}</span>
            <span class="chip" :title="'saisi le ' + fdatetime(e.cree_le) + (e.modifie_le ? ' · modifié par ' + e.modifie_par_nom + ' le ' + fdatetime(e.modifie_le) : '')">{{ e.saisi_par || '—' }}<template v-if="e.modifie_le"> · modifié</template></span>
            <span v-if="e.valide_le" class="chip link" :title="'validée le ' + fdatetime(e.valide_le)">✓ Validée · {{ e.valide_par_nom }}</span><span v-else class="pill pending" style="margin:3px 4px 0 0">À valider</span></div></td>
          <td class="num mono" style="color:var(--green)">{{ e.sens === 'recette' ? fmt(e.montant) : '' }}</td>
          <td class="num mono" style="color:var(--red)">{{ e.sens === 'depense' ? fmt(e.montant) : '' }}</td>
          <td class="num mono"><b :style="{ color: e.solde < 0 ? 'var(--red)' : '' }">{{ fmt(e.solde) }}</b></td>
          <td class="sub-note">{{ e.remarque }}</td>
          <td class="no-print" style="white-space:nowrap">
            <template v-if="!e.valide_le">
              <button v-if="peutValider" class="btn amber small" @click="valider([e.id])">✓ Valider</button>
              <template v-if="!e.voyage_id"><button v-if="can('caisse', 'modifier')" class="link-btn" style="margin-left:6px" @click="modifier(e)">modifier</button>
              <button v-if="can('caisse', 'supprimer')" class="link-btn" style="margin-left:6px;color:var(--red)" @click="supprimer(e)">supprimer</button></template></template>
            <button v-else-if="peutValider" class="link-btn" @click="devalider(e)">retirer la validation</button></td>
        </tr>
        <tr v-if="data && !lignes.length"><td :colspan="peutValider ? 8 : 7" class="empty-state">Aucune opération sur cette période.</td></tr>
      </tbody>
    </table></div></div>

    <Modal v-if="op" :title="(op.id ? 'Modifier ' : 'Nouvelle ') + (op.sens === 'recette' ? 'recette' : 'dépense')" :on-submit="enregistrer" @close="op = null">
      <div class="bascules" style="margin-top:0"><button type="button" class="bascule" :class="{ on: op.sens === 'recette' }" @click="op.sens = 'recette'">Recette (entrée)</button>
        <button type="button" class="bascule" :class="{ on: op.sens === 'depense' }" @click="op.sens = 'depense'">Dépense (sortie)</button></div>
      <div v-if="chauffeurs.length || op.nature === 'fonds'" class="bascules" style="margin-top:6px">
        <button type="button" class="bascule" :class="{ on: op.nature !== 'fonds' }" @click="op.nature = 'normal'">{{ op.sens === 'depense' ? 'Charge payée par la caisse' : 'Recette' }}</button>
        <button type="button" class="bascule" :class="{ on: op.nature === 'fonds' }" @click="op.nature = 'fonds'">{{ op.sens === 'depense' ? '💼 Fonds remis à un chauffeur' : '💼 Reliquat rendu par un chauffeur' }}</button></div>
      <div v-if="op.nature === 'fonds'" class="info-box" style="margin:6px 0 10px">{{ op.sens === 'depense'
        ? 'L\'argent sort de la caisse et reste chez le chauffeur. Ses achats (carrière, gasoil, péage…) se saisissent ensuite dans « Fonds des chauffeurs » et se déduisent de ce qu\'il a en main.'
        : 'Le chauffeur rend à la caisse ce qui lui reste des fonds remis.' }}</div>
      <div class="field-row"><label>Date</label><input v-model="op.date_ecriture" type="date" required></div>
      <div v-if="op.nature === 'fonds'" class="field-row"><label>Chauffeur</label>
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><select v-model="op.fonds_chauffeur_id" required><option value="">—</option><option v-for="c in listes.chauffeurs.filter((x) => x.actif || x.id === op.fonds_chauffeur_id)" :key="c.id" :value="c.id">{{ c.nom }}{{ c.camion_code ? ' · ' + c.camion_code : '' }}</option></select>
          <span v-if="op.fonds_chauffeur_id && enMain(op.fonds_chauffeur_id) != null" class="sub-note">a en main : <b class="mono">{{ fmt(enMain(op.fonds_chauffeur_id)) }}</b> Dhs</span></div></div>
      <div class="field-row"><label>Libellé</label><input v-model="op.libelle" maxlength="200" required :placeholder="op.sens === 'recette' ? 'Ex. Livraison tout-venant payée au comptant' : 'Ex. Gasoil camion, péage, achat carrière…'"></div>
      <template v-if="op.nature !== 'fonds' && op.sens === 'depense' && !estPaie(op)">
        <div class="field-row"><label>Fournisseur</label><select v-model="op.fournisseur_id"><option value="">— Autre (à saisir ci-dessous)</option><option v-for="f in fournisseursActifs" :key="f.id" :value="f.id">{{ f.nom }}</option></select></div>
        <div class="field-row"><label>Matériau</label>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><select v-model="op.materiau_id" @change="majMateriau(op)"><option value="">— Aucun</option><option v-for="m in materiauxActifs" :key="m.id" :value="m.id">{{ m.libelle }}</option><option v-if="can('flotte', 'creer')" value="__nouveau">+ Nouveau matériau…</option></select>
            <template v-if="op.materiau_id"><input v-model="op.quantite" type="number" min="0.01" step="0.01" placeholder="Quantité" style="width:110px" aria-label="Quantité" @input="majMateriau(op)"> <span class="sub-note">{{ unite(matDe(op.materiau_id)) }}</span></template></div></div>
      </template>
      <div class="field-row"><label>Montant (Dhs)</label><input v-model="op.montant" type="number" min="0.01" step="0.01" required style="width:160px" @input="op.montantTouche = true"></div>
      <div v-if="op.nature !== 'fonds'" class="field-row"><label>Catégorie</label><select v-model="op.categorie_id"><option value="">—</option><option v-for="c in catsSens(op.sens)" :key="c.id" :value="c.id">{{ c.libelle }}</option></select></div>
      <!-- Catégorie « Salaires et avances chauffeurs » : le chauffeur payé et le mois de paie (suivi dans Flotte → Paie chauffeurs) -->
      <div v-if="estPaie(op)" class="field-row"><label>Chauffeur payé</label>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><select v-model="op.chauffeur_id" required><option value="">—</option><option v-for="c in listes.chauffeurs.filter((x) => x.actif || x.id === op.chauffeur_id)" :key="c.id" :value="c.id">{{ c.nom }}</option></select>
          <input v-model="op.paie_mois" type="month" required aria-label="Mois de paie"><span class="sub-note" style="align-self:center">mois de paie</span></div></div>
      <div v-if="op.nature !== 'fonds'" class="field-row"><label>Engin ou camion</label><select v-model="op.vehicule"><option value="">— Aucun (charge générale)</option>
        <optgroup label="Engins du parc"><option v-for="x in vehiculesActifs.filter((v) => v.type === 'engin' || v.id === op.vehicule)" :key="x.id" :value="x.id">{{ libVehicule(x) }}</option></optgroup>
        <optgroup v-if="vehicules.some((v) => v.type === 'camion')" label="Camions de voyages"><option v-for="x in vehiculesActifs.filter((v) => v.type === 'camion')" :key="x.id" :value="x.id">{{ libVehicule(x) }}</option></optgroup></select></div>
      <div v-if="op.nature !== 'fonds' && !(op.sens === 'depense' && op.fournisseur_id)" class="field-row"><label>{{ op.sens === 'recette' ? 'Reçu de' : 'Payé à' }}</label><input v-model="op.tiers" maxlength="200" placeholder="Client, fournisseur, salarié…"></div>
      <div class="field-row"><label>Mode</label><select v-model="op.mode"><option v-for="(l, k) in MODES" :key="k" :value="k">{{ l }}</option></select></div>
      <div class="field-row"><label>{{ op.mode === 'especes' ? 'N° de pièce' : 'N° de chèque / réf.' }}</label><input v-model="op.reference" maxlength="60" placeholder="facultatif"></div>
      <div class="field-row"><label>Remarque</label><input v-model="op.remarque" maxlength="500"></div>
    </Modal>

    <Modal v-if="ficheFonds && !dep && !op" :title="'Fonds de route — ' + ficheFonds.nom" wide hide-submit @close="ficheFonds = null">
      <div class="kpi-row" style="margin-bottom:12px">
        <div class="kpi"><div class="label">Remis par la caisse</div><div class="value mono">{{ fmt(ficheFonds.remis) }}</div></div>
        <div class="kpi"><div class="label">Dépensé (justifié)</div><div class="value mono" style="color:var(--red)">{{ fmt(ficheFonds.depense) }}</div></div>
        <div class="kpi"><div class="label">Rendu à la caisse</div><div class="value mono">{{ fmt(ficheFonds.rendu) }}</div></div>
        <div class="kpi"><div class="label">En main</div><div class="value mono" :style="{ color: ficheFonds.en_main < 0 ? 'var(--red)' : 'var(--green)' }">{{ fmt(ficheFonds.en_main) }}</div>
          <div class="sub-note">{{ ficheFonds.en_main < 0 ? 'la caisse lui doit cette somme' : ficheFonds.en_main > 0 ? 'reste pour le prochain voyage, ou à rendre' : 'compte soldé' }}</div></div>
      </div>
      <div v-if="can('caisse', 'creer')" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
        <button type="button" class="btn amber small" @click="nouvelleDep(ficheFonds)">+ Dépense du chauffeur</button>
        <button v-if="ficheFonds.actif" type="button" class="btn ghost small" @click="remettreFonds(ficheFonds)">Remettre des fonds</button>
        <button v-if="ficheFonds.en_main > 0" type="button" class="btn ghost small" @click="reliquat(ficheFonds)">Reliquat rendu à la caisse</button></div>
      <div class="tablewrap"><table>
        <thead><tr><th>Date</th><th>Mouvement</th><th class="num">Remis</th><th class="num">Dépensé / rendu</th><th class="num">En main</th><th></th></tr></thead>
        <tbody>
          <tr v-for="m in [...ficheFonds.mouvements].reverse()" :key="m.type + m.id">
            <td style="white-space:nowrap">{{ fdate(m.date) }}</td>
            <td><b>{{ m.libelle }}</b><div>
              <span class="chip" :class="{ fg: m.type !== 'depense' }">{{ m.type === 'remise' ? '💼 Remis par la caisse' : m.type === 'retour' ? '↩ Rendu à la caisse' : m.categorie || 'Dépense' }}</span>
              <span v-if="m.fournisseur" class="chip">🏭 {{ m.fournisseur }}</span>
              <span v-if="m.materiau" class="chip">⛰ {{ m.materiau }}<template v-if="m.quantite"> · {{ String(m.quantite).replace('.', ',') }} {{ UNITE_COURTE[m.unite] || 'm³' }}</template></span>
              <span v-if="m.vehicule" class="chip fg">🚚 {{ m.vehicule }}</span>
              <span v-if="m.reference" class="chip">Bon n° {{ m.reference }}</span>
              <span v-if="m.saisi_par" class="chip">{{ m.saisi_par }}</span></div>
              <div v-if="m.remarque" class="sub-note">{{ m.remarque }}</div></td>
            <td class="num mono">{{ m.type === 'remise' ? fmt(m.montant) : '' }}</td>
            <td class="num mono" style="color:var(--red)">{{ m.type !== 'remise' ? fmt(m.montant) : '' }}</td>
            <td class="num mono"><b :style="{ color: m.en_main < 0 ? 'var(--red)' : '' }">{{ fmt(m.en_main) }}</b></td>
            <td style="white-space:nowrap"><router-link v-if="m.voyage_id" class="link-btn" :to="{ path: '/voyages', query: { voyage: m.voyage_id } }">voir le BL</router-link>
              <template v-else-if="m.type === 'depense'">
              <button v-if="can('caisse', 'modifier')" type="button" class="link-btn" @click="modifierDep(m)">modifier</button>
              <button v-if="can('caisse', 'supprimer')" type="button" class="link-btn" style="margin-left:6px;color:var(--red)" @click="supprimerDep(m)">supprimer</button></template>
              <span v-else class="sub-note">au registre de caisse</span></td></tr>
          <tr v-if="!ficheFonds.mouvements.length"><td colspan="6" class="empty-state">Aucun mouvement : commencez par « Remettre des fonds ».</td></tr>
        </tbody></table></div>
    </Modal>

    <Modal v-if="dep" :title="(dep.id ? 'Modifier une dépense de ' : 'Dépense payée par ') + dep.chauffeur_nom" :on-submit="enregistrerDep" @close="dep = null">
      <div class="info-box" style="margin:0 0 10px">Payée par le chauffeur avec les fonds remis : elle se déduit de ce qu'il a en main (la caisse n'est pas touchée une 2e fois)<template v-if="enMain(dep.chauffeur_id) != null"> · en main : <b class="mono">{{ fmt(enMain(dep.chauffeur_id)) }}</b> Dhs</template>.</div>
      <div class="field-row"><label>Date</label><input v-model="dep.date_depense" type="date" required></div>
      <div class="field-row"><label>Catégorie</label><select v-model="dep.categorie_id"><option value="">—</option><option v-for="c in catsSens('depense').filter((x) => x.libelle !== 'Salaires et avances chauffeurs')" :key="c.id" :value="c.id">{{ c.libelle }}</option></select></div>
      <div class="field-row"><label>Fournisseur</label><select v-model="dep.fournisseur_id"><option value="">—</option><option v-for="f in fournisseursActifs" :key="f.id" :value="f.id">{{ f.nom }}</option></select></div>
      <div class="field-row"><label>Matériau</label>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><select v-model="dep.materiau_id" @change="majMateriau(dep)"><option value="">— Aucun</option><option v-for="m in materiauxActifs" :key="m.id" :value="m.id">{{ m.libelle }}</option><option v-if="can('flotte', 'creer')" value="__nouveau">+ Nouveau matériau…</option></select>
          <template v-if="dep.materiau_id"><input v-model="dep.quantite" type="number" min="0.01" step="0.01" placeholder="Quantité" style="width:110px" aria-label="Quantité" @input="majMateriau(dep)"> <span class="sub-note">{{ unite(matDe(dep.materiau_id)) }}</span></template></div></div>
      <div class="field-row"><label>Montant payé (Dhs)</label><input v-model="dep.montant" type="number" min="0.01" step="0.01" required style="width:160px" @input="dep.montantTouche = true"></div>
      <div class="field-row"><label>Libellé</label><input v-model="dep.libelle" maxlength="200" placeholder="facultatif si fournisseur ou matériau choisi (ex. Gasoil, péage Fès-Meknès…)"></div>
      <div class="field-row"><label>Camion</label><select v-model="dep.camion_id"><option value="">— Aucun</option>
        <option v-for="x in vehiculesActifs.filter((v) => v.type === 'camion')" :key="x.id" :value="x.id.slice(2)">{{ libVehicule(x) }}</option>
        <option v-for="c in listes.chauffeurs.filter((c) => c.camion_id && !vehiculesActifs.some((v) => v.id === 'c:' + c.camion_id))" :key="'k' + c.camion_id" :value="c.camion_id">{{ c.camion_code }}</option></select></div>
      <div class="field-row"><label>N° du bon / ticket</label><input v-model="dep.reference" maxlength="60" placeholder="bon de la carrière, ticket de pesée, reçu…"></div>
      <div class="field-row"><label>Remarque</label><input v-model="dep.remarque" maxlength="500"></div>
    </Modal>

    <NouveauMateriau v-if="nouveauMatPour" @close="nouveauMatPour = null" @cree="(m) => { listes.materiaux = [...listes.materiaux, { ...m, prix_achat: m.prix_achat_m3 != null && m.prix_achat_m3 !== '' ? Number(m.prix_achat_m3) : null }]; nouveauMatPour.materiau_id = m.id; majMateriau(nouveauMatPour); nouveauMatPour = null; }" />
    <Modal v-if="reglages" title="Réglages du registre de caisse" wide :on-submit="enregistrerOuverture" submit-label="Enregistrer le solde d'ouverture" @close="reglages = null">
      <h4 style="margin:0 0 6px">Solde d'ouverture</h4>
      <div class="sub-note" style="margin-bottom:8px">L'argent présent dans la caisse au démarrage du registre. Les opérations commencent à cette date.</div>
      <div class="field-row"><label>Solde (Dhs)</label><input v-model="reglages.solde" type="number" step="0.01" style="width:160px"></div>
      <div class="field-row"><label>À la date du</label><input v-model="reglages.date" type="date" required></div>
      <h4 style="margin:18px 0 6px">Catégories</h4>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">
        <div v-for="s in ['recette', 'depense']" :key="s"><div class="sub-note" style="font-weight:700;margin-bottom:4px">{{ s === 'recette' ? 'Recettes' : 'Dépenses' }}</div>
          <div v-for="c in cats.filter((x) => x.sens === s)" :key="c.id" style="display:flex;justify-content:space-between;gap:8px;padding:3px 0;border-bottom:1px solid var(--hairline)" :style="{ opacity: c.actif ? 1 : 0.5 }">
            <span>{{ c.libelle }}<span v-if="c.nb" class="sub-note"> · {{ c.nb }}</span></span>
            <button type="button" class="link-btn" @click="basculerCategorie(c)">{{ c.actif ? 'retirer' : 'rétablir' }}</button></div></div>
      </div>
      <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
        <select v-model="reglages.sensNouvelle" aria-label="Sens de la catégorie"><option value="depense">Dépense</option><option value="recette">Recette</option></select>
        <input v-model="reglages.nouvelle" maxlength="80" placeholder="Nouvelle catégorie" style="flex:1;min-width:180px" @keydown.enter.prevent="ajouterCategorie">
        <button type="button" class="btn ghost small" :disabled="!reglages.nouvelle.trim()" @click="ajouterCategorie">Ajouter</button></div>
    </Modal>
  </div>
</template>
