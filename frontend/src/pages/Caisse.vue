<script setup>
// Registre de caisse : toutes les recettes et dépenses saisies librement, solde courant, visa du gérant, export et impression.
import { ref, computed, watch, onMounted } from 'vue';
import Modal from '../components/Modal.vue';
import Icone from '../components/Icone.vue';
import { api, qs } from '../api.js';
import { can, notify, confirmDialog } from '../store.js';
import { fmt, fdate, fdatetime, today, downloadCSV } from '../utils.js';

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
const du = ref(d0), au = ref(a0), recherche = ref(''), sens = ref(''), categorie = ref(''), vehicule = ref(''), aValider = ref(false);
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
  data.value = await api.get('/caisse' + qs({ du: du.value, au: au.value, q: recherche.value, sens: sens.value, categorie: categorie.value, a_valider: aValider.value ? '1' : '', vehicule: vehicule.value }))
    .catch((e) => { notify(e.message); return null; });
}
const chargerCats = async () => { cats.value = await api.get('/caisse/categories?tous=1').catch(() => []); };
watch(periode, (p) => { const b = bornes(p); if (b) [du.value, au.value] = b; });
let t = null;
watch([du, au, sens, categorie, vehicule, aValider], charger);
watch([du, au], () => { if (parVehicule.value) voirParVehicule(true); });
async function voirParVehicule(garder = false) {
  if (parVehicule.value && !garder) { parVehicule.value = null; return; }
  parVehicule.value = await api.get('/caisse/par-vehicule' + qs({ du: du.value, au: au.value })).catch((e) => { notify(e.message); return null; });
}
watch(recherche, () => { clearTimeout(t); t = setTimeout(charger, 300); });
const lignes = computed(() => { const l = data.value?.ecritures || []; return ordre.value === 'recent' ? [...l].reverse() : l; });
const catsSens = (s) => cats.value.filter((c) => c.sens === s && c.actif);
const selectionnables = computed(() => lignes.value.filter((e) => !e.valide_le));
const toutCoche = computed(() => selectionnables.value.length > 0 && selectionnables.value.every((e) => selection.value.has(e.id)));
function cocher(e, on) { const s = new Set(selection.value); if (on) s.add(e.id); else s.delete(e.id); selection.value = s; }
const cocherTout = (on) => { selection.value = on ? new Set(selectionnables.value.map((e) => e.id)) : new Set(); };

const nouvelle = (s) => { op.value = { sens: s, date_ecriture: today(), montant: '', libelle: '', mode: 'especes', reference: '', categorie_id: '', tiers: '', remarque: '', chauffeur_id: '', paie_mois: today().slice(0, 7), vehicule: vehicule.value && vehicule.value !== 'aucun' ? vehicule.value : '' }; };
const modifier = (e) => { op.value = { ...e, date_ecriture: e.date, categorie_id: e.categorie_id || '', chauffeur_id: e.chauffeur_id || '', paie_mois: e.paie_mois_txt || today().slice(0, 7), vehicule: e.engin_id ? 'e:' + e.engin_id : e.camion_id ? 'c:' + e.camion_id : '' }; };
async function enregistrer() {
  const [t, id] = (op.value.vehicule || '').split(':');
  const corps = { ...op.value, categorie_id: op.value.categorie_id || null, engin_id: t === 'e' ? id : null, camion_id: t === 'c' ? id : null,
    chauffeur_id: op.value.sens === 'depense' && op.value.chauffeur_id ? op.value.chauffeur_id : null, paie_mois: op.value.sens === 'depense' && op.value.chauffeur_id ? op.value.paie_mois : null };
  if (op.value.id) await api.put('/caisse/' + op.value.id, corps); else await api.post('/caisse', corps);
  notify(op.value.id ? 'Opération modifiée.' : 'Opération enregistrée.'); await charger();
}
watch(() => op.value?.sens, (s, avant) => { if (op.value && avant && s !== avant) op.value.categorie_id = ''; });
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

const exporter = () => downloadCSV(`registre-caisse${du.value ? '-' + du.value : ''}.csv`, [['Date', 'Libellé', 'Catégorie', 'Engin / camion', 'Tiers', 'Mode', 'Référence', 'Recette', 'Dépense', 'Solde', 'Remarque', 'Saisi par', 'Saisi le', 'Validé par', 'Validé le'],
  ...(data.value?.ecritures || []).map((e) => [fdate(e.date), e.libelle, e.categorie || '', e.vehicule || '', e.tiers || '', MODES[e.mode], e.reference || '', e.sens === 'recette' ? e.montant : '', e.sens === 'depense' ? e.montant : '',
    e.solde, e.remarque || '', e.saisi_par || '', fdatetime(e.cree_le), e.valide_par_nom || '', e.valide_le ? fdatetime(e.valide_le) : ''])]);
const imprimer = () => window.print();
onMounted(async () => { vehicules.value = await api.get('/caisse/vehicules').catch(() => []); chauffeurs.value = (await api.get('/chauffeurs').catch(() => [])).filter((c) => c.actif); await chargerCats(); await charger(); });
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
      <input v-model="recherche" placeholder="Libellé, tiers, n° de pièce…" style="flex:1;min-width:200px;padding:8px 10px">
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
            <span v-if="e.categorie" class="chip">{{ e.categorie }}</span>
            <span v-if="e.tiers" class="chip">{{ e.tiers }}</span>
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
              <button v-if="can('caisse', 'modifier')" class="link-btn" style="margin-left:6px" @click="modifier(e)">modifier</button>
              <button v-if="can('caisse', 'supprimer')" class="link-btn" style="margin-left:6px;color:var(--red)" @click="supprimer(e)">supprimer</button></template>
            <button v-else-if="peutValider" class="link-btn" @click="devalider(e)">retirer la validation</button></td>
        </tr>
        <tr v-if="data && !lignes.length"><td :colspan="peutValider ? 8 : 7" class="empty-state">Aucune opération sur cette période.</td></tr>
      </tbody>
    </table></div></div>

    <Modal v-if="op" :title="(op.id ? 'Modifier ' : 'Nouvelle ') + (op.sens === 'recette' ? 'recette' : 'dépense')" :on-submit="enregistrer" @close="op = null">
      <div class="bascules" style="margin-top:0"><button type="button" class="bascule" :class="{ on: op.sens === 'recette' }" @click="op.sens = 'recette'">Recette (entrée)</button>
        <button type="button" class="bascule" :class="{ on: op.sens === 'depense' }" @click="op.sens = 'depense'">Dépense (sortie)</button></div>
      <div class="field-row"><label>Date</label><input v-model="op.date_ecriture" type="date" required></div>
      <div class="field-row"><label>Libellé</label><input v-model="op.libelle" maxlength="200" required :placeholder="op.sens === 'recette' ? 'Ex. Livraison tout-venant payée au comptant' : 'Ex. Gasoil camion, péage, avance chauffeur…'"></div>
      <div class="field-row"><label>Montant (Dhs)</label><input v-model="op.montant" type="number" min="0.01" step="0.01" required style="width:160px"></div>
      <div class="field-row"><label>Catégorie</label><select v-model="op.categorie_id"><option value="">—</option><option v-for="c in catsSens(op.sens)" :key="c.id" :value="c.id">{{ c.libelle }}</option></select></div>
      <div v-if="op.sens === 'depense' && chauffeurs.length" class="field-row"><label>Paie d'un chauffeur</label>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><select v-model="op.chauffeur_id"><option value="">Non</option><option v-for="c in chauffeurs" :key="c.id" :value="c.id">{{ c.nom }}</option></select>
          <input v-if="op.chauffeur_id" v-model="op.paie_mois" type="month" required aria-label="Mois de paie"></div></div>
      <div class="field-row"><label>Engin ou camion</label><select v-model="op.vehicule"><option value="">— Aucun (charge générale)</option>
        <optgroup label="Engins du parc"><option v-for="x in vehiculesActifs.filter((v) => v.type === 'engin' || v.id === op.vehicule)" :key="x.id" :value="x.id">{{ libVehicule(x) }}</option></optgroup>
        <optgroup v-if="vehicules.some((v) => v.type === 'camion')" label="Camions de voyages"><option v-for="x in vehiculesActifs.filter((v) => v.type === 'camion')" :key="x.id" :value="x.id">{{ libVehicule(x) }}</option></optgroup></select></div>
      <div class="field-row"><label>{{ op.sens === 'recette' ? 'Reçu de' : 'Payé à' }}</label><input v-model="op.tiers" maxlength="200" placeholder="Client, fournisseur, salarié…"></div>
      <div class="field-row"><label>Mode</label><select v-model="op.mode"><option v-for="(l, k) in MODES" :key="k" :value="k">{{ l }}</option></select></div>
      <div class="field-row"><label>{{ op.mode === 'especes' ? 'N° de pièce' : 'N° de chèque / réf.' }}</label><input v-model="op.reference" maxlength="60" placeholder="facultatif"></div>
      <div class="field-row"><label>Remarque</label><input v-model="op.remarque" maxlength="500"></div>
    </Modal>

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
