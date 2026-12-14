<script setup>
// Ordre de réparation : réception de l'engin, diagnostic, pièces posées (sortie de stock immédiate), main-d'œuvre, facture.
import { ref, reactive, computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import ArticlePicker from '../components/ArticlePicker.vue';
import Modal from '../components/Modal.vue';
import { api } from '../api.js';
import { can, confirmDialog, refresh, notify } from '../store.js';
import { fmt, qte, fdate, today, NATURES, STATUTS_OR, pillOR } from '../utils.js';

const route = useRoute(), router = useRouter();
const o = ref(null), erreur = ref(''), busy = ref(false), clients = ref([]), engins = ref([]);
const VIDE = { pour: 'client', client_id: '', engin_id: '', vehicule: '', immatriculation: '', numero_serie: '', compteur: '', date_entree: today(), date_sortie_prevue: '',
  panne: '', diagnostic: '', travaux: '', mecaniciens: '', taux_horaire_ht: '', cout_horaire: '', notes: '' };
const form = reactive({ ...VIDE });
const nouveau = computed(() => route.params.id === 'nouveau');
const ouvert = computed(() => nouveau.value || ['ouvert', 'en_cours', 'termine'].includes(o.value?.statut));
const editable = computed(() => ouvert.value && can('atelier', nouveau.value ? 'creer' : 'modifier'));
const couts = computed(() => can('prix_achat', 'voir'));

async function charger() {
  erreur.value = '';
  if (!clients.value.length && can('clients', 'voir')) clients.value = (await api.get('/clients')).filter((x) => x.type !== 'comptoir');
  if (!engins.value.length) engins.value = await api.get('/engins').catch(() => []);
  if (nouveau.value) {
    o.value = { statut: 'ouvert', lignes: [] };
    Object.assign(form, VIDE, { pour: route.query.engin || route.query.pour === 'parc' ? 'parc' : 'client', engin_id: route.query.engin || '', client_id: route.query.client || '' });
    return;
  }
  try { const d = await api.get('/ordres/' + route.params.id); o.value = d; Object.assign(form, Object.fromEntries(Object.keys(VIDE).map((k) => [k, d[k] ?? VIDE[k]]))); }
  catch (e) { erreur.value = e.message; }
}
watch(() => route.params.id, charger, { immediate: true });
async function action(fn) { busy.value = true; erreur.value = ''; try { await fn(); } catch (e) { erreur.value = e.message; } finally { busy.value = false; } }
async function enregistrer() {
  const d = nouveau.value ? await api.post('/ordres', form) : await api.put('/ordres/' + o.value.id, form);
  refresh(); if (nouveau.value) await router.replace('/atelier/' + d.id); else { o.value = d; notify('Ordre de réparation enregistré.'); }
}

// Lignes
const ml = reactive({ nature: 'piece', article: null, designation: '', quantite: 1, prix_unitaire_ht: '', remise_pct: 0, cout_unitaire: '' });
const choisirPiece = (a) => { ml.nature = 'piece'; ml.article = a; ml.designation = a.designation; ml.prix_unitaire_ht = a.prix_vente_ht; ml.quantite = 1; };
const resetLigne = (nature) => Object.assign(ml, { nature, article: null, designation: nature === 'main_oeuvre' ? '' : '', quantite: 1, prix_unitaire_ht: nature === 'main_oeuvre' ? o.value.taux_horaire_ht : '', remise_pct: 0, cout_unitaire: '' });
async function ajouterLigne(derogation = false) {
  busy.value = true; erreur.value = '';
  try {
    o.value = await api.post(`/ordres/${o.value.id}/lignes`, { nature: ml.nature, article_id: ml.article?.id, designation: ml.designation, quantite: ml.quantite,
      prix_unitaire_ht: ml.prix_unitaire_ht, remise_pct: ml.remise_pct, cout_unitaire: ml.cout_unitaire, derogation });
    resetLigne(ml.nature === 'piece' ? 'piece' : ml.nature); refresh();
  } catch (e) {
    if (e.status === 409 && /dérogation est possible/.test(e.message) && can('derogations', 'valider') && await confirmDialog(e.message + ' Poser la pièce quand même ?', 'Déroger')) { busy.value = false; return ajouterLigne(true); }
    erreur.value = e.message;
  } finally { busy.value = false; }
}
async function retirerLigne(l) {
  if (!(await confirmDialog(l.nature === 'piece' ? `Retirer ${l.designation} ? La pièce revient en stock.` : `Retirer la ligne « ${l.designation} » ?`, 'Retirer'))) return;
  action(async () => { o.value = await api.del(`/ordres/${o.value.id}/lignes/${l.id}`); refresh(); });
}

// Avancement et facturation
const mTerminer = ref(false), fin = reactive({ date_sortie: today(), travaux: '', compteur: '' });
const ouvrirTerminer = () => { Object.assign(fin, { date_sortie: today(), travaux: o.value.travaux || '', compteur: '' }); mTerminer.value = true; };
async function terminer() { o.value = await api.post(`/ordres/${o.value.id}/statut`, { statut: 'termine', ...fin }); refresh(); }
const rouvrir = () => action(async () => { o.value = await api.post(`/ordres/${o.value.id}/statut`, { statut: 'en_cours' }); refresh(); });
const facturer = () => action(async () => { const r = await api.post(`/ordres/${o.value.id}/facturer`); refresh(); router.push('/ventes/' + r.document_id); });
async function annuler() {
  if (!(await confirmDialog(`Annuler l'ordre ${o.value.numero} ? Les pièces posées reviennent en stock.`, 'Annuler l\'ordre'))) return;
  action(async () => { o.value = await api.post(`/ordres/${o.value.id}/annuler`, {}); refresh(); });
}
const pdf = (prix) => window.open(`/api/ordres/${o.value.id}/pdf${prix ? '' : '?prix=0'}`, '_blank');
const totalPieces = computed(() => (o.value?.lignes || []).filter((l) => l.nature === 'piece').reduce((s, l) => s + Number(l.total_ht), 0));
const totalMO = computed(() => (o.value?.lignes || []).filter((l) => l.nature === 'main_oeuvre').reduce((s, l) => s + Number(l.total_ht), 0));
const heures = computed(() => (o.value?.lignes || []).filter((l) => l.nature === 'main_oeuvre').reduce((s, l) => s + Number(l.quantite), 0));
</script>
<template>
  <div class="page active">
    <div v-if="erreur && !o" class="inline-error">{{ erreur }}</div>
    <template v-if="o">
      <div class="page-head">
        <div><div class="sub"><router-link to="/atelier" class="back-link">← Atelier</router-link></div>
          <h1>Ordre de réparation {{ o.numero || '' }} <span class="pill" :class="pillOR[o.statut]">{{ STATUTS_OR[o.statut] }}</span>
            <span v-if="!nouveau" class="pill muted">{{ o.pour === 'parc' ? 'Notre parc' : 'Client' }}</span></h1>
          <div v-if="!nouveau" class="sub">{{ o.pour === 'parc' ? `${o.engin_code} — ${o.engin_designation}` : `${o.vehicule} · ${o.client_nom}` }}</div></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button v-if="editable" class="btn ghost" :disabled="busy" @click="action(enregistrer)">{{ nouveau ? 'Ouvrir l\'ordre de réparation' : 'Enregistrer' }}</button>
          <template v-if="!nouveau">
            <button v-if="['ouvert', 'en_cours'].includes(o.statut) && can('atelier', 'valider')" class="btn amber" :disabled="!o.lignes.length" :title="o.lignes.length ? '' : 'Ajoute au moins une ligne'" @click="ouvrirTerminer">Travaux terminés</button>
            <button v-if="o.statut === 'termine' && can('atelier', 'valider')" class="btn ghost" @click="rouvrir">Rouvrir</button>
            <button v-if="o.statut === 'termine' && o.pour === 'client' && can('atelier', 'valider') && can('ventes', 'creer')" class="btn amber" :disabled="busy" @click="facturer">Préparer la facture</button>
            <router-link v-if="o.facture_id" class="btn ghost" :to="'/ventes/' + o.facture_id">Facture {{ o.facture_numero || '(brouillon)' }}</router-link>
            <button class="btn ghost" @click="pdf(true)">Ordre (PDF)</button>
            <button v-if="o.pour === 'client'" class="btn ghost" title="Fiche atelier sans les prix" @click="pdf(false)">Fiche atelier</button>
            <button v-if="ouvert && can('atelier', 'modifier')" class="btn danger" @click="annuler">Annuler</button>
          </template>
        </div>
      </div>
      <div v-if="erreur" class="inline-error">{{ erreur }}</div>

      <div class="card" style="padding:6px 18px">
        <div v-if="nouveau" class="field-row"><label>Engin</label>
          <label style="margin-right:16px"><input v-model="form.pour" type="radio" value="client"> d'un client</label>
          <label><input v-model="form.pour" type="radio" value="parc"> de notre parc de location</label></div>
        <div class="grid2">
          <template v-if="form.pour === 'client'">
            <div class="field-row"><label>Client *</label><select v-if="editable && nouveau" v-model="form.client_id" required><option value="">— Choisir —</option><option v-for="x in clients" :key="x.id" :value="x.id">{{ x.nom }} ({{ x.code }})</option></select><b v-else>{{ o.client_nom }}</b></div>
            <div class="field-row"><label>Engin *</label><input v-if="editable" v-model="form.vehicule" placeholder="Type, marque, modèle (ex. Chargeuse CAT 950H)" required><span v-else>{{ o.vehicule }}</span></div>
            <div class="field-row"><label>Immatriculation</label><input v-if="editable" v-model="form.immatriculation"><span v-else class="mono">{{ o.immatriculation || '—' }}</span></div>
            <div class="field-row"><label>N° de série</label><input v-if="editable" v-model="form.numero_serie"><span v-else class="mono">{{ o.numero_serie || '—' }}</span></div>
          </template>
          <div v-else class="field-row"><label>Engin du parc *</label>
            <select v-if="editable && nouveau" v-model="form.engin_id" required><option value="">— Choisir —</option>
              <option v-for="e in engins" :key="e.id" :value="e.id" :disabled="e.statut === 'loue'">{{ e.code }} — {{ e.designation }}{{ e.statut === 'loue' ? ' (loué)' : '' }}</option></select>
            <router-link v-else :to="'/parc/' + o.engin_id"><span class="mono">{{ o.engin_code }}</span> {{ o.engin_designation }}</router-link></div>
          <div class="field-row"><label>Compteur (h)</label><input v-if="editable" v-model="form.compteur" type="number" min="0" step="0.1" style="width:120px"><span v-else class="mono">{{ o.compteur != null ? qte(o.compteur) : '—' }}</span></div>
          <div class="field-row"><label>Entrée</label><input v-if="editable" v-model="form.date_entree" type="date"><span v-else>{{ fdate(o.date_entree) }}</span></div>
          <div class="field-row"><label>Sortie prévue</label><input v-if="editable" v-model="form.date_sortie_prevue" type="date"><span v-else>{{ fdate(o.date_sortie_prevue) }}{{ o.date_sortie ? ' · sorti le ' + fdate(o.date_sortie) : '' }}</span></div>
          <div class="field-row"><label>Mécanicien(s)</label><input v-if="editable" v-model="form.mecaniciens"><span v-else>{{ o.mecaniciens || '—' }}</span></div>
          <div class="field-row"><label>Taux horaire HT</label><input v-if="editable" v-model="form.taux_horaire_ht" type="number" min="0" step="0.01" style="width:120px" placeholder="paramètres"><span v-else class="mono">{{ fmt(o.taux_horaire_ht) }}</span></div>
          <div v-if="couts" class="field-row"><label>Coût horaire interne</label><input v-if="editable" v-model="form.cout_horaire" type="number" min="0" step="0.01" style="width:120px" placeholder="paramètres"><span v-else class="mono">{{ fmt(o.cout_horaire) }}</span></div>
        </div>
        <div class="field-row"><label>Panne déclarée</label><input v-if="editable" v-model="form.panne" placeholder="Ce que le client signale"><span v-else>{{ o.panne || '—' }}</span></div>
        <div class="field-row"><label>Diagnostic</label><input v-if="editable" v-model="form.diagnostic"><span v-else>{{ o.diagnostic || '—' }}</span></div>
        <div class="field-row" style="border-bottom:none"><label>Travaux réalisés</label><input v-if="editable" v-model="form.travaux"><span v-else>{{ o.travaux || '—' }}</span></div>
      </div>

      <template v-if="!nouveau">
        <div class="card" style="padding:14px 16px">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">
            <h3 style="margin:0;font-size:15px">Pièces et main-d'œuvre</h3>
            <span v-if="o.pour === 'client'" class="sub-note">Pièces {{ fmt(totalPieces) }} · main-d'œuvre {{ qte(heures) }} h = {{ fmt(totalMO) }}{{ couts && o.cout != null ? ' · coût ' + fmt(o.cout) : '' }}</span>
            <span v-else class="sub-note">Main-d'œuvre {{ qte(heures) }} h{{ couts && o.cout != null ? ' · coût de la réparation ' + fmt(o.cout) + ' Dhs' : '' }}</span>
          </div>
          <div v-if="editable" class="card" style="background:var(--paper);padding:10px 12px;margin-bottom:12px">
            <div class="bascules" style="margin:0 0 8px" role="tablist">
              <button v-for="(l, k) in NATURES" :key="k" type="button" class="bascule" :class="{ on: ml.nature === k }" @click="resetLigne(k)">{{ l }}</button>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
              <template v-if="ml.nature === 'piece'">
                <ArticlePicker v-if="!ml.article" placeholder="Pièce : référence, OEM, code-barres…" @pick="choisirPiece" />
                <span v-else><b class="mono">{{ ml.article.reference }}</b> {{ ml.article.designation }} <span class="sub-note">stock {{ qte(ml.article.stock) }}</span> <button type="button" class="link-btn" @click="ml.article = null">changer</button></span>
              </template>
              <input v-else v-model="ml.designation" :placeholder="ml.nature === 'main_oeuvre' ? 'Travail réalisé (ex. démontage pompe)' : 'Sous-traitance, consommables…'" style="flex:1;min-width:220px">
              <label class="sub-note">{{ ml.nature === 'main_oeuvre' ? 'Heures' : 'Qté' }} <input v-model="ml.quantite" type="number" min="0.01" step="0.25" style="width:80px"></label>
              <label v-if="o.pour === 'client'" class="sub-note">P.U. HT <input v-model="ml.prix_unitaire_ht" type="number" min="0" step="0.01" style="width:100px"></label>
              <label v-if="o.pour === 'client'" class="sub-note">Remise % <input v-model="ml.remise_pct" type="number" min="0" max="100" step="0.5" style="width:70px"></label>
              <label v-if="ml.nature === 'divers' && couts" class="sub-note">Coût <input v-model="ml.cout_unitaire" type="number" min="0" step="0.01" style="width:90px"></label>
              <button type="button" class="btn amber small" :disabled="busy || (ml.nature === 'piece' && !ml.article)" @click="ajouterLigne()">{{ ml.nature === 'piece' ? 'Poser la pièce' : 'Ajouter' }}</button>
            </div>
            <div v-if="ml.nature === 'piece'" class="sub-note" style="margin-top:6px">La pièce sort du stock du magasin dès qu'elle est posée ; si tu la retires, elle y revient.</div>
          </div>
          <div class="tablewrap"><table>
            <thead><tr><th>Date</th><th>Type</th><th>Désignation</th><th class="num">Qté / h</th><th v-if="o.pour === 'client'" class="num">P.U. HT</th><th v-if="o.pour === 'client'" class="num">Total HT</th>
              <th v-if="couts" class="num">Coût</th><th>Par</th><th v-if="editable"></th></tr></thead>
            <tbody>
              <tr v-for="l in o.lignes" :key="l.id">
                <td>{{ fdate(l.date) }}</td><td>{{ NATURES[l.nature] }}</td>
                <td><b v-if="l.reference" class="mono">{{ l.reference }}</b> {{ l.designation }}</td>
                <td class="num mono">{{ qte(l.quantite) }}{{ l.nature === 'main_oeuvre' ? ' h' : '' }}</td>
                <td v-if="o.pour === 'client'" class="num mono">{{ fmt(l.prix_unitaire_ht) }}{{ Number(l.remise_pct) ? ` −${l.remise_pct} %` : '' }}</td>
                <td v-if="o.pour === 'client'" class="num mono"><b>{{ fmt(l.total_ht) }}</b></td>
                <td v-if="couts" class="num mono">{{ l.cout_unitaire != null ? fmt(l.quantite * l.cout_unitaire) : '' }}</td>
                <td class="mono sub-note">{{ l.par_tri }}</td>
                <td v-if="editable"><button type="button" class="link-btn" @click="retirerLigne(l)">retirer</button></td>
              </tr>
              <tr v-if="!o.lignes.length"><td colspan="9" class="empty-state">Aucune pièce ni main-d'œuvre pour le moment.</td></tr>
            </tbody>
          </table></div>
          <div v-if="o.pour === 'client' && o.lignes.length" style="display:flex;justify-content:flex-end;margin-top:10px">
            <div style="min-width:260px;background:var(--navy-900);color:#fff;border-radius:10px;padding:12px 16px">
              <div style="display:flex;justify-content:space-between;color:#B8C1CC"><span>Total HT</span><span class="mono">{{ fmt(o.total_ht) }}</span></div>
              <div v-for="t in o.tva" :key="t.taux" style="display:flex;justify-content:space-between;color:#B8C1CC"><span>TVA {{ t.taux }} %</span><span class="mono">{{ fmt(t.tva) }}</span></div>
              <div style="display:flex;justify-content:space-between;border-top:1px solid rgba(255,138,61,.25);margin-top:6px;padding-top:8px"><b>Total TTC</b><span class="mono" style="font-size:18px;color:#FF8A3D">{{ fmt(o.total_ttc) }} Dhs</span></div>
            </div>
          </div>
        </div>
      </template>

      <Modal v-if="mTerminer" title="Travaux terminés" submit-label="Terminer" :on-submit="terminer" @close="mTerminer = false">
        <p class="sub-note">{{ o.pour === 'client' ? 'L\'ordre passe en « Terminé » : la facture peut ensuite être préparée.' : 'L\'engin redevient disponible à la location.' }}</p>
        <div class="field-row"><label>Date de sortie</label><input v-model="fin.date_sortie" type="date" required></div>
        <div class="field-row"><label>Travaux réalisés</label><input v-model="fin.travaux"></div>
        <div v-if="o.pour === 'parc'" class="field-row"><label>Compteur (h)</label><input v-model="fin.compteur" type="number" min="0" step="0.1" style="width:120px"></div>
      </Modal>
    </template>
  </div>
</template>
