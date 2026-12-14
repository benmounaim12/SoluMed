<script setup>
// Contrat de location : préparation, sortie de l'engin, factures par période, retour (facture finale) et caution.
import { ref, reactive, computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Modal from '../components/Modal.vue';
import { api } from '../api.js';
import { can, confirmDialog, refresh, notify } from '../store.js';
import { fmt, qte, fdate, today, MODES, MODES_TARIF, UNITE_TARIF, STATUTS_CONTRAT, STATUTS, CAUTION, pillContrat } from '../utils.js';

const route = useRoute(), router = useRouter();
const c = ref(null), erreur = ref(''), busy = ref(false), clients = ref([]), engins = ref([]);
const VIDE = { client_id: '', engin_id: '', chantier: '', mode_tarif: 'jour', prix_unitaire: '', minimum_heures_jour: '', avec_operateur: false, prix_operateur_jour: '',
  transport_ht: 0, taux_tva: 20, date_sortie: today(), date_retour_prevue: '', compteur_sortie: '', caution_montant: '', caution_mode: 'cheque', caution_reference: '', etat_sortie: '', notes: '' };
const form = reactive({ ...VIDE });
const nouveau = computed(() => route.params.id === 'nouveau');
const brouillon = computed(() => nouveau.value || c.value?.statut === 'brouillon');
const editable = computed(() => brouillon.value && can('location', nouveau.value ? 'creer' : 'modifier'));
const engin = computed(() => engins.value.find((e) => e.id === form.engin_id));
const choixEngins = computed(() => engins.value.filter((e) => e.statut === 'disponible' || e.id === form.engin_id));

// Tarif proposé selon l'engin et le mode (modifiable)
function tarifEngin() {
  const e = engin.value; if (!e) return;
  const t = { jour: e.tarif_jour, mois: e.tarif_mois, heure: e.tarif_heure }[form.mode_tarif];
  form.prix_unitaire = t ?? '';
  if (form.avec_operateur && e.tarif_operateur_jour != null) form.prix_operateur_jour = e.tarif_operateur_jour;
}
watch(() => [form.engin_id, form.mode_tarif], () => { if (editable.value) { tarifEngin(); if (engin.value && form.caution_montant === '') form.caution_montant = engin.value.caution_defaut ?? 0; if (engin.value) form.compteur_sortie = engin.value.compteur_heures; } });
watch(() => form.avec_operateur, (v) => { if (v && engin.value && form.prix_operateur_jour === '') form.prix_operateur_jour = engin.value.tarif_operateur_jour ?? ''; });

async function charger() {
  erreur.value = '';
  if (!clients.value.length && can('clients', 'voir')) clients.value = (await api.get('/clients')).filter((x) => x.type !== 'comptoir');
  engins.value = await api.get('/engins');
  if (nouveau.value) {
    c.value = { statut: 'brouillon', factures: [] };
    Object.assign(form, VIDE, { engin_id: route.query.engin || '', client_id: route.query.client || '' });
    if (form.engin_id) { tarifEngin(); form.caution_montant = engin.value?.caution_defaut ?? 0; form.compteur_sortie = engin.value?.compteur_heures ?? ''; }
    return;
  }
  try {
    const d = await api.get('/contrats/' + route.params.id); c.value = d;
    Object.assign(form, Object.fromEntries(Object.keys(VIDE).map((k) => [k, d[k] ?? VIDE[k]])));
  } catch (e) { erreur.value = e.message; }
}
watch(() => route.params.id, charger, { immediate: true });

async function action(fn) { busy.value = true; erreur.value = ''; try { await fn(); } catch (e) { erreur.value = e.message; } finally { busy.value = false; } }
async function enregistrer() {
  const d = nouveau.value ? await api.post('/contrats', form) : await api.put('/contrats/' + c.value.id, form);
  refresh(); if (nouveau.value) await router.replace('/locations/' + d.id); else await charger();
  return d;
}
const sortir = () => action(async () => { const d = editable.value ? await enregistrer() : c.value; await api.post(`/contrats/${d.id}/sortie`, {}); refresh(); await charger(); });
const majEnCours = () => action(async () => { await api.put('/contrats/' + c.value.id, form); await charger(); notify('Contrat mis à jour.'); });
async function supprimer() { if (await confirmDialog('Supprimer ce contrat pas encore sorti ?', 'Supprimer')) action(async () => { await api.del('/contrats/' + c.value.id); refresh(); router.push('/locations'); }); }
async function annuler() {
  if (!(await confirmDialog(`Annuler le contrat ${c.value.numero} ? L'engin redevient disponible. À utiliser seulement si l'engin n'est finalement pas parti.`, 'Annuler le contrat'))) return;
  action(async () => { await api.post(`/contrats/${c.value.id}/annuler`, {}); refresh(); await charger(); });
}
const pdf = () => window.open(`/api/contrats/${c.value.id}/pdf`, '_blank');

// Facture d'une période (location longue)
const mFacture = ref(false), fp = reactive({ au: today(), compteur: '' });
const ouvrirFacture = () => { Object.assign(fp, { au: today(), compteur: c.value.mode_tarif === 'heure' ? c.value.engin_compteur : '' }); mFacture.value = true; };
async function facturer() { const r = await api.post(`/contrats/${c.value.id}/facturer`, fp); refresh(); router.push('/ventes/' + r.document_id); }

// Retour de l'engin
const mRetour = ref(false), rt = reactive({ date_retour: today(), compteur_retour: '', carburant_ht: 0, etat_retour: '' });
const ouvrirRetour = () => { Object.assign(rt, { date_retour: today(), compteur_retour: '', carburant_ht: 0, etat_retour: '' }); mRetour.value = true; };
async function retour() {
  const r = await api.post(`/contrats/${c.value.id}/retour`, rt); refresh();
  if (r.document_id) { notify('Engin rendu : la facture finale est prête en brouillon.'); router.push('/ventes/' + r.document_id); } else await charger();
}
async function caution(statut) {
  const txt = statut === 'restituee' ? `Confirmer la restitution de la caution de ${fmt(c.value.caution_montant)} Dhs au client ?` : `Retenir la caution de ${fmt(c.value.caution_montant)} Dhs (dégâts, impayé) ?`;
  if (await confirmDialog(txt, statut === 'restituee' ? 'Caution restituée' : 'Retenir la caution')) action(async () => { await api.post(`/contrats/${c.value.id}/caution`, { statut }); await charger(); });
}
const facturable = computed(() => c.value?.statut === 'en_cours' && can('location', 'valider') && !c.value.brouillon_en_attente);
</script>
<template>
  <div class="page active">
    <div v-if="erreur && !c" class="inline-error">{{ erreur }}</div>
    <template v-if="c">
      <div class="page-head">
        <div><div class="sub"><router-link to="/locations" class="back-link">← Location</router-link></div>
          <h1>Contrat de location {{ c.numero || '' }} <span class="pill" :class="pillContrat[c.statut]">{{ STATUTS_CONTRAT[c.statut] }}</span>
            <span v-if="c.en_retard" class="pill overdue">Retour en retard</span></h1>
          <div v-if="!nouveau" class="sub"><span class="mono">{{ c.engin_code }}</span> {{ c.engin_designation }} · {{ c.client_nom }}</div></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <template v-if="editable">
            <button v-if="!nouveau && can('location', 'supprimer')" class="btn danger" @click="supprimer">Supprimer</button>
            <button class="btn ghost" :disabled="busy" @click="action(enregistrer)">Enregistrer</button>
            <button v-if="can('location', 'valider')" class="btn amber" :disabled="busy" @click="sortir">Sortie de l'engin</button>
          </template>
          <template v-if="c.statut === 'en_cours'">
            <button v-if="facturable" class="btn ghost" @click="ouvrirFacture">Facturer une période</button>
            <button v-if="can('location', 'valider')" class="btn amber" :disabled="c.brouillon_en_attente" :title="c.brouillon_en_attente ? 'Valide ou supprime d\'abord la facture en brouillon' : ''" @click="ouvrirRetour">Retour de l'engin</button>
            <button v-if="!c.factures.length && can('location', 'modifier')" class="btn danger" @click="annuler">Annuler</button>
          </template>
          <template v-if="c.caution_statut === 'encaissee' && can('location', 'valider') && c.statut !== 'brouillon'">
            <button class="btn ghost" @click="caution('restituee')">Caution restituée</button>
            <button class="btn ghost" @click="caution('retenue')">Retenir la caution</button>
          </template>
          <button v-if="!nouveau" class="btn ghost" @click="pdf">Contrat (PDF)</button>
        </div>
      </div>
      <div v-if="erreur" class="inline-error">{{ erreur }}</div>
      <div v-if="c.brouillon_en_attente" class="info-box warn" style="margin-bottom:12px">Une facture de ce contrat est en brouillon : valide-la (ou supprime-la) avant de facturer la période suivante ou d'enregistrer le retour.</div>

      <!-- Préparation (brouillon) -->
      <template v-if="editable">
        <div class="card" style="padding:6px 18px">
          <div class="grid2">
            <div class="field-row"><label>Client *</label><select v-model="form.client_id" required><option value="">— Choisir —</option><option v-for="x in clients" :key="x.id" :value="x.id">{{ x.nom }} ({{ x.code }})</option></select></div>
            <div class="field-row"><label>Engin *</label><select v-model="form.engin_id" required><option value="">— Choisir un engin disponible —</option>
              <option v-for="e in choixEngins" :key="e.id" :value="e.id">{{ e.code }} — {{ e.designation }}</option></select></div>
            <div class="field-row"><label>Chantier</label><input v-model="form.chantier" placeholder="Lieu d'utilisation"></div>
            <div class="field-row"><label>Date de sortie</label><input v-model="form.date_sortie" type="date"></div>
            <div class="field-row"><label>Retour prévu</label><input v-model="form.date_retour_prevue" type="date"></div>
            <div class="field-row"><label>Compteur de sortie (h)</label><input v-model="form.compteur_sortie" type="number" min="0" step="0.1" style="width:120px"></div>
          </div>
        </div>
        <div class="card" style="padding:6px 18px">
          <h3 style="font-size:14px;margin:10px 0 2px">Tarif</h3>
          <div class="grid2">
            <div class="field-row"><label>Mode</label><select v-model="form.mode_tarif"><option v-for="(l, k) in MODES_TARIF" :key="k" :value="k">{{ l }}</option></select></div>
            <div class="field-row"><label>Prix HT {{ UNITE_TARIF[form.mode_tarif] }} *</label><input v-model="form.prix_unitaire" type="number" min="0" step="0.01" style="width:130px" required></div>
            <div v-if="form.mode_tarif === 'heure'" class="field-row"><label>Minimum h / jour</label><input v-model="form.minimum_heures_jour" type="number" min="0" step="0.5" style="width:100px"><span class="sub-note" style="margin-left:8px">facultatif</span></div>
            <div class="field-row"><label>Avec opérateur</label><input type="checkbox" v-model="form.avec_operateur">
              <input v-if="form.avec_operateur" v-model="form.prix_operateur_jour" type="number" min="0" step="0.01" style="width:120px;margin-left:10px" aria-label="Prix opérateur par jour"><span v-if="form.avec_operateur" class="sub-note" style="margin-left:6px">HT / jour</span></div>
            <div class="field-row"><label>Transport HT</label><input v-model="form.transport_ht" type="number" min="0" step="0.01" style="width:130px"><span class="sub-note" style="margin-left:8px">aller + retour, sur la facture finale</span></div>
            <div class="field-row"><label>TVA %</label><input v-model="form.taux_tva" type="number" min="0" max="100" style="width:80px"></div>
          </div>
          <h3 style="font-size:14px;margin:10px 0 2px">Caution</h3>
          <div class="grid2">
            <div class="field-row"><label>Montant</label><input v-model="form.caution_montant" type="number" min="0" step="0.01" style="width:130px"></div>
            <div v-if="Number(form.caution_montant) > 0" class="field-row"><label>Mode</label><select v-model="form.caution_mode"><option v-for="(l, k) in MODES" :key="k" :value="k">{{ l }}</option></select>
              <input v-model="form.caution_reference" placeholder="N° chèque / LCN" style="margin-left:8px;width:150px"></div>
          </div>
          <div class="field-row"><label>État à la sortie</label><input v-model="form.etat_sortie" placeholder="Rayures, pneus, niveau de gasoil…"></div>
          <div class="field-row" style="border-bottom:none"><label>Notes</label><input v-model="form.notes"></div>
        </div>
      </template>

      <!-- Contrat sorti / clos -->
      <template v-else>
        <div class="grid2" style="gap:16px;align-items:start">
          <div class="card" style="padding:14px 18px"><div class="kv">
            <span>Client</span><b>{{ c.client_nom }} <span class="mono sub-note">{{ c.client_code }}</span></b>
            <span>Engin</span><span><router-link :to="'/parc/' + c.engin_id" class="mono">{{ c.engin_code }}</router-link> {{ c.engin_designation }}</span>
            <span>Chantier</span><span><input v-if="c.statut === 'en_cours' && can('location', 'modifier')" v-model="form.chantier" @change="majEnCours"><template v-else>{{ c.chantier || '—' }}</template></span>
            <span>Tarif</span><span class="mono">{{ fmt(c.prix_unitaire) }} HT {{ UNITE_TARIF[c.mode_tarif] }}{{ c.mode_tarif === 'heure' && c.minimum_heures_jour ? ` · min. ${c.minimum_heures_jour} h/j` : '' }}</span>
            <span>Opérateur</span><span>{{ c.avec_operateur ? fmt(c.prix_operateur_jour) + ' HT / jour' : 'Non' }}</span>
            <span>Transport</span><span>{{ Number(c.transport_ht) ? fmt(c.transport_ht) + ' HT' : '—' }}</span>
            <span>Caution</span><span>{{ Number(c.caution_montant) ? `${fmt(c.caution_montant)} · ${MODES[c.caution_mode] || ''} ${c.caution_reference || ''}` : 'Aucune' }}
              <span v-if="Number(c.caution_montant)" class="pill" :class="{ encaissee: 'pending', restituee: 'done', retenue: 'overdue' }[c.caution_statut]">{{ CAUTION[c.caution_statut] }}</span></span>
          </div></div>
          <div class="card" style="padding:14px 18px"><div class="kv">
            <span>Sortie</span><span>{{ fdate(c.date_sortie) }} · compteur {{ c.compteur_sortie != null ? qte(c.compteur_sortie) + ' h' : '—' }}</span>
            <span>Retour prévu</span><span><input v-if="c.statut === 'en_cours' && can('location', 'modifier')" v-model="form.date_retour_prevue" type="date" @change="majEnCours"><template v-else>{{ fdate(c.date_retour_prevue) }}</template></span>
            <span>Retour</span><span>{{ c.date_retour ? fdate(c.date_retour) + (c.compteur_retour != null ? ' · compteur ' + qte(c.compteur_retour) + ' h' : '') : '—' }}</span>
            <span v-if="Number(c.carburant_ht)">Carburant</span><span v-if="Number(c.carburant_ht)">{{ fmt(c.carburant_ht) }} HT</span>
            <span>État sortie</span><span>{{ c.etat_sortie || '—' }}</span>
            <span>État retour</span><span>{{ c.etat_retour || '—' }}</span>
            <span>Facturé jusqu'au</span><span>{{ c.facture_jusqu_au ? fdate(c.facture_jusqu_au) : '—' }}</span>
            <span v-if="c.notes">Notes</span><span v-if="c.notes" style="white-space:pre-line">{{ c.notes }}</span>
          </div></div>
        </div>
        <div class="card"><div style="padding:12px 16px"><h3 style="margin:0;font-size:15px">Factures du contrat</h3></div><div class="tablewrap"><table>
          <thead><tr><th>Facture</th><th>Période</th><th>Statut</th><th class="num">Total TTC</th></tr></thead>
          <tbody>
            <tr v-for="f in c.factures" :key="f.id" class="row-click" @click="router.push('/ventes/' + f.id)">
              <td class="mono"><b>{{ f.numero || 'Brouillon' }}</b></td>
              <td>{{ fdate(f.du) }} → {{ fdate(f.au) }}{{ f.finale ? ' · finale (transport, carburant)' : '' }}{{ f.compteur_au != null && c.mode_tarif === 'heure' ? ` · ${qte(f.compteur_du)} → ${qte(f.compteur_au)} h` : '' }}</td>
              <td><span class="pill" :class="{ brouillon: 'muted', valide: 'done', annule: 'overdue' }[f.statut]">{{ STATUTS[f.statut] }}</span></td>
              <td class="num mono">{{ fmt(f.total_ttc) }}</td>
            </tr>
            <tr v-if="!c.factures.length"><td colspan="4" class="empty-state">{{ c.statut === 'en_cours' ? 'Pas encore facturé. Pour une location longue, facture par période ; sinon la facture est préparée au retour.' : 'Aucune facture.' }}</td></tr>
          </tbody>
        </table></div></div>
      </template>

      <Modal v-if="mFacture" title="Facturer une période" submit-label="Préparer la facture" :on-submit="facturer" @close="mFacture = false">
        <p class="sub-note">La facture couvre la période depuis {{ c.facture_jusqu_au ? 'le lendemain du ' + fdate(c.facture_jusqu_au) : 'la sortie (' + fdate(c.date_sortie) + ')' }} jusqu'à la date choisie. Elle est créée en brouillon (série FL).</p>
        <div class="field-row"><label>Jusqu'au</label><input v-model="fp.au" type="date" required></div>
        <div v-if="c.mode_tarif === 'heure'" class="field-row"><label>Compteur relevé (h)</label><input v-model="fp.compteur" type="number" min="0" step="0.1" required style="width:130px"></div>
      </Modal>
      <Modal v-if="mRetour" title="Retour de l'engin" submit-label="Enregistrer le retour" :on-submit="retour" @close="mRetour = false">
        <p class="sub-note">Le contrat est clos et la facture finale (reste de la période, transport, carburant) est préparée en brouillon.</p>
        <div class="field-row"><label>Date de retour</label><input v-model="rt.date_retour" type="date" required></div>
        <div class="field-row"><label>Compteur (h)</label><input v-model="rt.compteur_retour" type="number" min="0" step="0.1" :required="c.mode_tarif === 'heure'" style="width:130px">
          <span class="sub-note" style="margin-left:8px">sortie : {{ c.compteur_sortie != null ? qte(c.compteur_sortie) + ' h' : '—' }}</span></div>
        <div class="field-row"><label>Carburant à refacturer HT</label><input v-model="rt.carburant_ht" type="number" min="0" step="0.01" style="width:130px"></div>
        <div class="field-row"><label>État au retour</label><input v-model="rt.etat_retour" placeholder="RAS, dégâts constatés…"></div>
      </Modal>
    </template>
  </div>
</template>
