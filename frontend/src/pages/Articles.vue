<script setup>
import Icone from '../components/Icone.vue';
import { ref, reactive, computed, watch } from 'vue';
import { useRoute } from 'vue-router';
import Modal from '../components/Modal.vue';
import { api, qs } from '../api.js';
import { can, refresh, notify, confirmDialog } from '../store.js';
import { useData } from '../composables.js';
import { fmt, qte, downloadCSV, CATEGORIES_VEHICULE, TYPES_REF } from '../utils.js';
import { lireTableur, preparerLignes } from '../import-tableur.js';

const iconeFamille = (l) => { const x = l.toLowerCase();
  return /filtr/.test(x) ? 'filtration' : /joint/.test(x) ? 'joints' : /huile|graisse/.test(x) ? 'huiles' : /liquide|frein/.test(x) ? 'liquides'
    : /nettoy/.test(x) ? 'nettoyants' : /usure|godet/.test(x) ? 'usure' : 'moteur'; };
const voitAchat = computed(() => can('prix_achat', 'voir'));
const route = useRoute();
const f = reactive({ q: route.query.q || '', famille: route.query.famille || '', marque: '', alerte: route.query.alerte === '1', inactifs: false });
// recherche lancée depuis l'en-tête ou l'accueil
watch(() => route.query, (qy) => { if (route.name !== 'articles') return; f.q = qy.q || ''; recherche.value = f.q; f.famille = qy.famille || ''; f.alerte = qy.alerte === '1'; });
// la recherche part 250 ms après la dernière frappe (douchette ou clavier)
const recherche = ref(f.q);
let t = null;
watch(() => f.q, (v) => { clearTimeout(t); t = setTimeout(() => { recherche.value = v; }, 250); });

const { data: articles, error, loading } = useData(() => api.get('/articles' + qs({ q: recherche.value, famille: f.famille, marque: f.marque, alerte: f.alerte ? 1 : '', inactifs: f.inactifs ? 1 : '' })));
watch(() => [recherche.value, f.famille, f.marque, f.alerte, f.inactifs], refresh);
const { data: familles } = useData(() => api.get('/familles'));
const { data: marques } = useData(() => api.get('/marques'));

// ---------------------------------------------------------------- Fiche article
const modal = ref(null), onglet = ref('infos');
const vide = () => ({ id: null, reference: '', designation: '', famille_id: '', marque_id: '', code_barres: '', emplacement: '', unite: 'U',
  prix_achat: '', prix_vente_ht: '', taux_tva: 20, stock_min: 0, stock_initial: '', notes: '', actif: true, references: [], vehicules: [] });
const a = reactive(vide());
const ttc = computed(() => Math.round((Number(a.prix_vente_ht) || 0) * (1 + (Number(a.taux_tva) || 0) / 100) * 100) / 100);
const marge = computed(() => (Number(a.prix_achat) > 0 && Number(a.prix_vente_ht) > 0 ? ((a.prix_vente_ht - a.prix_achat) / a.prix_vente_ht) * 100 : null));

async function ouvrir(art) {
  onglet.value = 'infos';
  if (art) {
    const d = await api.get('/articles/' + art.id);
    Object.assign(a, vide(), d, { famille_id: d.famille_id || '', marque_id: d.marque_id || '', prix_achat: d.prix_achat ?? '', stock_initial: '' });
  } else Object.assign(a, vide());
  modal.value = 'article';
}
async function enregistrer() {
  const body = { ...a, vehicules: a.vehicules.map((v) => v.id) };
  if (a.id) await api.put('/articles/' + a.id, body); else await api.post('/articles', body);
  refresh();
}
async function supprimer() {
  if (!(await confirmDialog(`Supprimer l'article ${a.reference} ?`, 'Supprimer'))) return;
  try { await api.del('/articles/' + a.id); modal.value = null; refresh(); } catch (e) { notify(e.message); }
}
const ajouterRef = () => a.references.push({ type: 'oem', reference: '', marque: '' });

// Familles et marques : création rapide depuis la fiche
async function nouveau(table, champ) {
  const libelle = window.prompt(table === 'familles' ? 'Nouvelle famille' : 'Nouvelle marque');
  if (!libelle) return;
  try { const r = await api.post('/' + table, { libelle }); a[champ] = r.id; refresh(); } catch (e) { notify(e.message); }
}

// Compatibilités véhicules / engins
const vq = ref(''), vehicules = ref([]);
watch(vq, async (v) => { vehicules.value = v.trim().length >= 2 ? await api.get('/vehicules' + qs({ q: v })) : []; });
const ajouterVeh = (v) => { if (!a.vehicules.some((x) => x.id === v.id)) a.vehicules.push(v); vq.value = ''; };
const nv = reactive({ categorie: 'engin_tp', marque: '', modele: '', motorisation: '' });
async function creerVeh() {
  try { const v = await api.post('/vehicules', nv); ajouterVeh(v); Object.assign(nv, { marque: '', modele: '', motorisation: '' }); } catch (e) { notify(e.message); }
}

// ---------------------------------------------------------------- Import et export
const COLONNES = ['reference', 'designation', 'famille', 'marque', 'references_oem', 'prix_achat_ht', 'prix_achat_ttc', 'prix_vente_ht', 'taux_tva', 'stock', 'code_barres', 'emplacement'];
const imp = reactive({ fichier: '', lignes: [], colonnes: [], prixAmbigu: false, prixTtc: true, coef: 30, res: null, erreur: '' });
const sansRef = computed(() => imp.lignes.filter((l) => !l.reference).length);
function modeleImport() { downloadCSV('modele-import-articles.csv', [COLONNES, ['FH-0100', 'Filtre à huile', 'Filtration', 'Mann-Filter', 'W 712/95; 15208-65F0C', '40', '', '70', '20', '12', '', 'A3']]); }
async function lireFichier(e) {
  const file = e.target.files[0]; if (!file) return;
  Object.assign(imp, { fichier: file.name, lignes: [], res: null, erreur: '' });
  try { Object.assign(imp, await lireTableur(file)); } catch (err) { imp.erreur = err.message; }
  modal.value = 'import'; e.target.value = '';
}
async function importer() {
  imp.res = await api.post('/articles/import', { lignes: preparerLignes(imp.lignes, { prixTtc: imp.prixTtc, coef: imp.coef }) });
  refresh();
  if (imp.res.nb_erreurs) throw new Error(`${imp.res.nb_erreurs} ligne(s) refusée(s) : voir le détail ci-dessus.`);
}
function exporter() {
  downloadCSV('articles.csv', [['Référence', 'Désignation', 'Famille', 'Marque', 'Emplacement', 'Stock', 'Stock min', 'PV HT', 'TVA %', 'PV TTC', ...(voitAchat.value ? ['Prix achat', 'CMUP'] : [])],
    ...(articles.value || []).map((x) => [x.reference, x.designation, x.famille, x.marque, x.emplacement, x.stock, x.stock_min, x.prix_vente_ht, x.taux_tva, x.prix_vente_ttc,
      ...(voitAchat.value ? [x.prix_achat, x.cmup] : [])])]);
}
</script>

<template>
  <div class="page active">
    <div class="page-head">
      <div><h1>Pièces</h1><div class="sub">Recherche par référence interne, référence constructeur ou équivalente, code-barres, désignation ou véhicule.</div></div>
      <div>
        <button v-if="can('articles', 'exporter')" class="btn ghost" @click="exporter">Exporter</button>
        <template v-if="can('articles', 'creer')">
          <label class="btn ghost" style="cursor:pointer">Importer (Excel ou CSV)<input type="file" accept=".xlsx,.csv,text/csv" style="display:none" @change="lireFichier"></label>
          <button class="btn amber" @click="ouvrir()">+ Nouvel article</button>
        </template>
      </div>
    </div>

    <div class="card" style="padding:12px 16px;display:flex;gap:10px;flex-wrap:wrap;align-items:center">
      <input v-model="f.q" placeholder="Référence, OEM, code-barres, désignation, véhicule…" autofocus style="flex:1;min-width:280px;padding:9px 12px;font-size:15px">
      <select v-model="f.marque"><option value="">Toutes marques</option><option v-for="x in marques || []" :key="x.id" :value="x.id">{{ x.libelle }}</option></select>
      <button type="button" class="bascule" :class="{ on: f.alerte }" :aria-pressed="f.alerte" @click="f.alerte = !f.alerte"><Icone nom="alerte" />Sous le minimum</button>
      <label class="sub-note"><input type="checkbox" v-model="f.inactifs"> Inclure les inactifs</label>
    </div>

    <div class="bascules" role="tablist" aria-label="Familles">
      <button type="button" role="tab" class="bascule" :class="{ on: !f.famille }" :aria-selected="!f.famille" @click="f.famille = ''"><Icone nom="articles" />Toutes</button>
      <button v-for="x in (familles || []).filter((x) => x.nb_articles)" :key="x.id" type="button" role="tab" class="bascule" :class="{ on: f.famille === x.id }" :aria-selected="f.famille === x.id"
              @click="f.famille = x.id"><Icone :nom="iconeFamille(x.libelle)" />{{ x.libelle }}<span class="compteur">{{ x.nb_articles }}</span></button>
    </div>
    <div v-if="error" class="inline-error">{{ error }}</div>
    <div class="card"><div class="tablewrap"><table>
      <thead><tr><th>Référence</th><th>Désignation</th><th>Marque</th><th>Famille</th><th>Empl.</th><th class="num">Stock</th><th class="num">PV HT</th><th class="num">PV TTC</th><th v-if="voitAchat" class="num">Achat</th></tr></thead>
      <tbody>
        <tr v-for="x in articles || []" :key="x.id" class="row-click" :class="{ muted: !x.actif }" @click="ouvrir(x)">
          <td class="mono"><b>{{ x.reference }}</b></td><td>{{ x.designation }}</td><td>{{ x.marque }}</td><td>{{ x.famille }}</td><td>{{ x.emplacement }}</td>
          <td class="num"><span class="pill" :class="x.stock <= 0 ? 'overdue' : x.stock <= x.stock_min ? 'pending' : 'done'">{{ qte(x.stock) }}</span></td>
          <td class="num mono">{{ fmt(x.prix_vente_ht) }}</td><td class="num mono">{{ fmt(x.prix_vente_ttc) }}</td>
          <td v-if="voitAchat" class="num mono">{{ fmt(x.prix_achat) }}</td>
        </tr>
        <tr v-if="!loading && articles && !articles.length"><td colspan="9" class="empty-state">Aucun article trouvé.</td></tr>
      </tbody>
    </table></div></div>

    <Modal v-if="modal === 'article'" wide :title="a.id ? `Article ${a.reference}` : 'Nouvel article'" :on-submit="can(a.id ? 'articles' : 'articles', a.id ? 'modifier' : 'creer') ? enregistrer : null"
           :hide-submit="!can('articles', a.id ? 'modifier' : 'creer')" @close="modal = null">
      <div class="tabs-inline" style="margin:-4px 0 12px">
        <div :class="{ active: onglet === 'infos' }" @click="onglet = 'infos'">Fiche</div>
        <div :class="{ active: onglet === 'refs' }" @click="onglet = 'refs'">Références ({{ a.references.length }})</div>
        <div :class="{ active: onglet === 'veh' }" @click="onglet = 'veh'">Compatibilités ({{ a.vehicules.length }})</div>
      </div>

      <template v-if="onglet === 'infos'">
        <div class="grid2">
          <div class="field-row"><label>Référence interne</label><input v-model="a.reference" required></div>
          <div class="field-row"><label>Code-barres</label><input v-model="a.code_barres" placeholder="Scanner ici"></div>
        </div>
        <div class="field-row"><label>Désignation</label><input v-model="a.designation" required></div>
        <div class="grid2">
          <div class="field-row"><label>Famille</label><select v-model="a.famille_id"><option value="">—</option><option v-for="x in familles || []" :key="x.id" :value="x.id">{{ x.libelle }}</option></select>
            <button v-if="can('articles', 'creer')" type="button" class="link-btn" @click="nouveau('familles', 'famille_id')">+ nouvelle</button></div>
          <div class="field-row"><label>Marque</label><select v-model="a.marque_id"><option value="">—</option><option v-for="x in marques || []" :key="x.id" :value="x.id">{{ x.libelle }}</option></select>
            <button v-if="can('articles', 'creer')" type="button" class="link-btn" @click="nouveau('marques', 'marque_id')">+ nouvelle</button></div>
          <div class="field-row"><label>Emplacement</label><input v-model="a.emplacement" placeholder="Rayon / casier"></div>
          <div class="field-row"><label>Unité</label><input v-model="a.unite" style="width:80px"></div>
          <div v-if="voitAchat" class="field-row"><label>Prix d'achat HT</label><input v-model="a.prix_achat" type="number" step="0.01" min="0"></div>
          <div class="field-row"><label>Prix de vente HT</label><input v-model="a.prix_vente_ht" type="number" step="0.01" min="0" required></div>
          <div class="field-row"><label>TVA %</label><input v-model="a.taux_tva" type="number" step="0.01" min="0" max="100" style="width:90px"></div>
          <div class="field-row"><label>Prix TTC</label><span class="mono">{{ fmt(ttc) }} Dhs</span><span v-if="voitAchat && marge != null" class="sub-note" style="margin-left:10px">marge {{ marge.toFixed(1) }} %</span></div>
          <div class="field-row"><label>Stock minimum</label><input v-model="a.stock_min" type="number" step="1" min="0" style="width:90px"></div>
          <div v-if="!a.id && can('stock', 'modifier')" class="field-row"><label>Stock initial</label><input v-model="a.stock_initial" type="number" step="1" min="0" style="width:90px"></div>
          <div v-if="a.id" class="field-row"><label>Stock actuel</label><b class="mono">{{ qte(a.stock) }}</b><router-link :to="{ name: 'stock', query: { article: a.id } }" class="link-btn" style="margin-left:8px">mouvements</router-link></div>
        </div>
        <div class="field-row"><label>Notes</label><input v-model="a.notes"></div>
        <div v-if="a.id" class="field-row" style="border-bottom:none"><label>Actif</label><input type="checkbox" v-model="a.actif"><span class="sub-note" style="margin-left:8px">Un article inactif n'apparaît plus dans les recherches de vente.</span></div>
        <button v-if="a.id && can('articles', 'supprimer')" type="button" class="btn danger small" @click="supprimer">Supprimer l'article</button>
      </template>

      <template v-else-if="onglet === 'refs'">
        <div class="sub-note" style="margin-bottom:8px">Ces références sont trouvées par la recherche, même saisies sans espaces ni tirets.</div>
        <table><thead><tr><th>Type</th><th>Référence</th><th>Marque</th><th></th></tr></thead><tbody>
          <tr v-for="(r, i) in a.references" :key="i">
            <td><select v-model="r.type"><option v-for="(l, k) in TYPES_REF" :key="k" :value="k">{{ l }}</option></select></td>
            <td><input v-model="r.reference" class="mono"></td><td><input v-model="r.marque" placeholder="ex. Toyota, Mann"></td>
            <td><button type="button" class="link-btn" @click="a.references.splice(i, 1)">retirer</button></td></tr>
        </tbody></table>
        <button type="button" class="btn ghost small" style="margin-top:8px" @click="ajouterRef">+ Ajouter une référence</button>
      </template>

      <template v-else>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px">
          <span v-for="(v, i) in a.vehicules" :key="v.id" class="chip">{{ v.marque }} {{ v.modele }} {{ v.motorisation || '' }}
            <button type="button" class="link-btn" @click="a.vehicules.splice(i, 1)">✕</button></span>
          <span v-if="!a.vehicules.length" class="sub-note">Aucun véhicule ou engin associé.</span>
        </div>
        <input v-model="vq" placeholder="Chercher un véhicule ou engin (ex. JCB 3CX, Logan)" style="width:100%">
        <div v-for="v in vehicules" :key="v.id" class="societe-item" @click="ajouterVeh(v)"><span>{{ v.marque }} {{ v.modele }} {{ v.motorisation || '' }}</span><span class="act">{{ CATEGORIES_VEHICULE[v.categorie] }}</span></div>
        <div v-if="can('articles', 'creer')" style="margin-top:14px;display:flex;gap:6px;flex-wrap:wrap;align-items:center">
          <span class="sub-note">Nouveau :</span>
          <select v-model="nv.categorie"><option v-for="(l, k) in CATEGORIES_VEHICULE" :key="k" :value="k">{{ l }}</option></select>
          <input v-model="nv.marque" placeholder="Marque" style="width:120px"><input v-model="nv.modele" placeholder="Modèle" style="width:120px"><input v-model="nv.motorisation" placeholder="Motorisation" style="width:130px">
          <button type="button" class="btn ghost small" @click="creerVeh">Créer et ajouter</button>
        </div>
      </template>
    </Modal>

    <Modal v-if="modal === 'import'" wide :title="'Importer des articles — ' + imp.fichier" :on-submit="imp.res || imp.erreur ? null : importer" :hide-submit="!!imp.res || !!imp.erreur" submit-label="Importer" @close="modal = null">
      <div v-if="imp.erreur" class="inline-error">{{ imp.erreur }}</div>
      <template v-else>
        <p class="sub-note">Une référence déjà connue met à jour l'article (désignation, prix d'achat) sans toucher à son prix de vente ni à son stock ; le stock du fichier
          est repris pour les nouveaux articles. <button type="button" class="link-btn" @click="modeleImport">Modèle de fichier</button></p>
        <div class="grid2">
          <div class="field-row"><label>Lignes lues</label><b>{{ imp.lignes.length }}</b><span v-if="sansRef" class="sub-note" style="margin-left:8px;color:var(--red)">{{ sansRef }} sans référence (refusées)</span></div>
          <div class="field-row"><label>Colonnes reconnues</label><span class="sub-note">{{ imp.colonnes.map((c) => c === 'prix_achat_ambigu' ? 'prix d\'achat' : c).join(', ') }}</span></div>
          <div v-if="imp.prixAmbigu" class="field-row"><label>Prix d'achat du fichier</label>
            <select v-model="imp.prixTtc"><option :value="true">TTC (convertis en HT)</option><option :value="false">HT</option></select></div>
          <div v-if="!imp.colonnes.includes('prix_vente_ht')" class="field-row"><label>Prix de vente</label>
            achat HT + <input v-model="imp.coef" type="number" min="0" step="1" style="width:70px;margin:0 6px"> %<span class="sub-note" style="margin-left:6px">nouveaux articles</span></div>
        </div>
        <div class="tablewrap" style="max-height:260px;overflow:auto"><table>
          <thead><tr><th>Ligne</th><th>Référence</th><th>Désignation</th><th class="num">Stock</th><th class="num">Achat {{ imp.prixAmbigu ? (imp.prixTtc ? 'TTC' : 'HT') : '' }}</th></tr></thead>
          <tbody><tr v-for="l in imp.lignes.slice(0, 50)" :key="l.ligne" :style="{ color: l.reference ? '' : 'var(--red)' }"><td>{{ l.ligne }}</td><td class="mono">{{ l.reference || '—' }}</td><td>{{ l.designation }}</td>
            <td class="num">{{ l.stock }}</td><td class="num mono">{{ l.prix_achat_ambigu ?? l.prix_achat_ttc ?? l.prix_achat }}</td></tr></tbody>
        </table></div>
        <div v-if="imp.res" class="info-box" style="margin-top:10px">{{ imp.res.crees }} article(s) créé(s), {{ imp.res.mis_a_jour }} mis à jour, {{ imp.res.nb_erreurs }} erreur(s).
          <div v-for="e in imp.res.erreurs" :key="e.ligne">Ligne {{ e.ligne }} : {{ e.erreur }}</div></div>
      </template>
    </Modal>
  </div>
</template>
