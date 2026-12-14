<script setup>
import { ref, reactive, computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import LignesEditor from '../components/LignesEditor.vue';
import { api } from '../api.js';
import { can, notify, confirmDialog, refresh } from '../store.js';
import { fmt, fdate, today, totauxLignes, TYPES_VENTE, STATUTS, MODES } from '../utils.js';

const route = useRoute(), router = useRouter();
const doc = ref(null), erreur = ref(''), busy = ref(false);
const clients = ref([]);
const form = reactive({ type: 'devis', client_id: '', date: today(), reference_client: '', remise_globale_pct: 0, notes: '', motif: '', retour_stock: true, lignes: [] });
const nouveau = computed(() => route.params.id === 'nouveau');
const editable = computed(() => (nouveau.value || doc.value?.statut === 'brouillon') && doc.value?.type !== 'ticket' && can('ventes', nouveau.value ? 'creer' : 'modifier'));
const clientSel = computed(() => clients.value.find((c) => c.id === form.client_id));
const tot = computed(() => (editable.value ? totauxLignes(form.lignes, form.remise_globale_pct) : doc.value));
const SUITES = { devis: ['commande', 'bl', 'facture'], commande: ['bl', 'facture'], bl: ['facture'], ticket: ['facture'], facture: ['avoir'] };

async function charger() {
  erreur.value = '';
  if (!clients.value.length && can('clients', 'voir')) clients.value = await api.get('/clients');
  if (nouveau.value) {
    doc.value = { type: route.query.type || 'devis', statut: 'brouillon', lignes: [] };
    Object.assign(form, { type: doc.value.type, client_id: route.query.client || '', date: today(), reference_client: '', remise_globale_pct: 0, notes: '', motif: '', retour_stock: true, lignes: [] });
    return;
  }
  try {
    const d = await api.get('/ventes/' + route.params.id);
    doc.value = d;
    Object.assign(form, { type: d.type, client_id: d.client_id, date: d.date, reference_client: d.reference_client || '', remise_globale_pct: d.remise_globale_pct,
      notes: d.notes || '', motif: d.motif || '', retour_stock: d.retour_stock, lignes: d.lignes.map((l) => ({ ...l })) });
  } catch (e) { erreur.value = e.message; }
}
watch(() => route.params.id, charger, { immediate: true });

const corps = () => ({ ...form, lignes: form.lignes.map(({ article_id, designation, quantite, prix_unitaire_ht, remise_pct, taux_tva }) => ({ article_id, designation, quantite, prix_unitaire_ht, remise_pct, taux_tva })) });
async function enregistrer() {
  if (!form.client_id) throw new Error('Choisis un client.');
  const d = nouveau.value ? await api.post('/ventes', corps()) : await api.put('/ventes/' + doc.value.id, corps());
  refresh();
  if (nouveau.value) await router.replace('/ventes/' + d.id); else await charger();
  return d;
}
async function action(fn) { busy.value = true; erreur.value = ''; try { await fn(); } catch (e) { erreur.value = e.message; } finally { busy.value = false; } }
const sauver = () => action(enregistrer);

async function valider() {
  await action(async () => {
    const d = editable.value ? await enregistrer() : doc.value;
    try { await api.post(`/ventes/${d.id}/valider`, {}); }
    catch (e) {
      if (e.status !== 409) throw e;
      if (!(/dérogation/i.test(e.message) && can('derogations', 'valider'))) throw e;
      if (!(await confirmDialog(e.message + ' Valider quand même (la dérogation sera tracée au journal) ?', 'Valider avec dérogation'))) return;
      await api.post(`/ventes/${d.id}/valider`, { derogation: true });
    }
    refresh(); await charger();
  });
}
async function transformer(vers) {
  await action(async () => { const d = await api.post('/ventes/transformer', { vers, sources: [doc.value.id] }); refresh(); router.push('/ventes/' + d.id); });
}
async function supprimer() {
  if (!(await confirmDialog('Supprimer ce brouillon ?', 'Supprimer'))) return;
  await action(async () => { await api.del('/ventes/' + doc.value.id); refresh(); router.push('/ventes'); });
}
async function annuler() {
  if (!(await confirmDialog(`Annuler ${doc.value.numero} ?`, 'Annuler le document'))) return;
  await action(async () => { await api.post(`/ventes/${doc.value.id}/annuler`, {}); refresh(); await charger(); });
}
const pdf = (prix) => window.open(`/api/ventes/${doc.value.id}/pdf${prix ? '?prix=1' : ''}`, '_blank');
const titre = computed(() => (doc.value ? `${TYPES_VENTE[doc.value.type]} ${doc.value.numero || ''}` : ''));
</script>

<template>
  <div class="page active">
    <div v-if="erreur && !doc" class="inline-error">{{ erreur }}</div>
    <template v-if="doc">
      <div class="page-head">
        <div>
          <div class="sub"><router-link to="/ventes" class="back-link">← Ventes</router-link></div>
          <h1>{{ titre }} <span class="pill" :class="{ brouillon: 'muted', valide: 'done', annule: 'overdue' }[doc.statut]">{{ doc.statut === 'brouillon' ? 'Brouillon · pas encore numéroté' : STATUTS[doc.statut] }}</span>
            <span v-if="doc.activite && doc.activite !== 'magasin'" class="pill info" style="margin-left:6px">{{ { location: 'Location d\'engins', atelier: 'Atelier', voyage: 'Tout-venant' }[doc.activite] }}</span></h1>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <template v-if="!nouveau && doc.type !== 'ticket'">
            <button class="btn ghost" @click="pdf(false)">{{ doc.type === 'bl' ? 'PDF sans prix' : 'PDF' }}</button>
            <button v-if="doc.type === 'bl'" class="btn ghost" @click="pdf(true)">PDF avec prix</button>
          </template>
          <template v-if="editable">
            <button v-if="!nouveau && can('ventes', 'supprimer')" class="btn danger" :disabled="busy" @click="supprimer">Supprimer</button>
            <button class="btn ghost" :disabled="busy" @click="sauver">Enregistrer le brouillon</button>
            <button v-if="can('ventes', 'valider')" class="btn amber" :disabled="busy" @click="valider">Valider {{ doc.type === 'facture' ? 'la facture' : '' }}</button>
          </template>
          <template v-if="doc.statut === 'valide'">
            <button v-for="v in (SUITES[doc.type] || [])" v-show="can('ventes', 'creer')" :key="v" class="btn ghost" :disabled="busy" @click="transformer(v)">→ {{ TYPES_VENTE[v] }}</button>
            <router-link v-if="doc.type === 'facture' && doc.reste > 0 && can('reglements', 'creer')" class="btn amber" :to="{ path: '/reglements', query: { encaisser: doc.client_id } }">Encaisser</router-link>
            <button v-if="['devis', 'commande'].includes(doc.type) && can('ventes', 'modifier')" class="btn danger" @click="annuler">Annuler</button>
          </template>
        </div>
      </div>
      <div v-if="erreur" class="inline-error">{{ erreur }}</div>

      <div v-if="doc.sources?.length || doc.cibles?.length || doc.origine_numero" class="card" style="padding:10px 16px;display:flex;gap:8px;flex-wrap:wrap;align-items:center;font-size:13px">
        <span class="sub-note">Chaîne :</span>
        <router-link v-for="s in doc.sources" :key="s.id" :to="'/ventes/' + s.id" class="chip mono">{{ s.numero || TYPES_VENTE[s.type] }}</router-link>
        <router-link v-if="doc.origine_numero && !doc.sources?.length" :to="'/ventes/' + doc.document_origine_id" class="chip mono">{{ doc.origine_numero }}</router-link>
        <span>→</span><span class="chip mono" style="background:var(--navy-900);color:#FF8A3D">{{ doc.numero || 'ce document' }}</span>
        <template v-if="doc.cibles?.length"><span>→</span><router-link v-for="s in doc.cibles" :key="s.id" :to="'/ventes/' + s.id" class="chip mono">{{ s.numero || TYPES_VENTE[s.type] + ' (brouillon)' }}</router-link></template>
        <template v-if="doc.avoirs_lies?.length"><span class="sub-note">Avoirs :</span><router-link v-for="s in doc.avoirs_lies" :key="s.id" :to="'/ventes/' + s.id" class="chip mono">{{ s.numero || 'brouillon' }}</router-link></template>
      </div>

      <div v-if="doc.contrat || doc.ordre || doc.voyages" class="card" style="padding:10px 16px;font-size:13px">
        <template v-if="doc.contrat">Contrat de location <router-link :to="'/locations/' + doc.contrat.id" class="chip mono">{{ doc.contrat.numero }}</router-link>
          {{ doc.contrat.engin }} ({{ doc.contrat.engin_code }}) · période du {{ fdate(doc.contrat.du) }} au {{ fdate(doc.contrat.au) }}{{ doc.contrat.finale ? ' · facture finale' : '' }}</template>
        <template v-if="doc.voyages">{{ doc.voyages.nb }} bon(s) de livraison du {{ fdate(doc.voyages.du) }} au {{ fdate(doc.voyages.au) }}
          <a :href="'/api/voyages-recap/pdf?document=' + doc.id" target="_blank" class="chip">Relevé des bons (PDF)</a></template>
        <template v-if="doc.ordre">Ordre de réparation <router-link :to="'/atelier/' + doc.ordre.id" class="chip mono">{{ doc.ordre.numero }}</router-link> {{ doc.ordre.vehicule || '' }}
          <span class="sub-note">— les pièces sont déjà sorties du stock sur l'ordre de réparation.</span></template>
      </div>

      <div class="card" style="padding:6px 18px">
        <div class="grid2">
          <div class="field-row"><label>Client</label>
            <select v-if="editable && doc.type !== 'avoir'" v-model="form.client_id" required><option value="">— Choisir —</option><option v-for="c in clients" :key="c.id" :value="c.id">{{ c.nom }} ({{ c.code }})</option></select>
            <span v-else><b>{{ doc.client_nom }}</b> <span class="mono sub-note">{{ doc.client_code }}</span></span></div>
          <div class="field-row"><label>Date</label><input v-if="editable" v-model="form.date" type="date"><span v-else>{{ fdate(doc.date) }}{{ doc.echeance ? ' · échéance ' + fdate(doc.echeance) : '' }}</span></div>
          <div class="field-row"><label>Réf. client</label><input v-if="editable" v-model="form.reference_client" placeholder="N° de commande du client"><span v-else>{{ doc.reference_client || '—' }}</span></div>
          <div class="field-row"><label>Remise globale %</label><input v-if="editable" v-model="form.remise_globale_pct" type="number" min="0" max="100" step="0.5" style="width:90px"><span v-else>{{ doc.remise_globale_pct || 0 }} %</span></div>
          <template v-if="doc.type === 'avoir'">
            <div class="field-row"><label>Motif</label><input v-if="editable" v-model="form.motif" placeholder="Retour, erreur de prix…"><span v-else>{{ doc.motif }}</span></div>
            <div class="field-row"><label>Retour en stock</label><input type="checkbox" v-model="form.retour_stock" :disabled="!editable"><span class="sub-note" style="margin-left:8px">Les articles reviennent en stock à la validation.</span></div>
          </template>
        </div>
        <div v-if="clientSel && editable" class="sub-note" style="padding:6px 0 10px">Remise client {{ clientSel.remise_defaut }} % · solde {{ fmt(clientSel.solde) }} Dhs{{ clientSel.plafond_credit != null ? ' / plafond ' + fmt(clientSel.plafond_credit) : '' }} · paiement à {{ clientSel.delai_paiement_j }} j</div>
      </div>

      <div class="card" style="padding:14px 16px">
        <LignesEditor :lignes="editable ? form.lignes : doc.lignes" :lecture-seule="!editable" :remise-defaut="clientSel ? Number(clientSel.remise_defaut) : 0" :couts="can('prix_achat', 'voir')" />
      </div>

      <div style="display:flex;gap:16px;flex-wrap:wrap;justify-content:space-between;align-items:flex-start">
        <div class="card" style="flex:1 1 360px;padding:14px 16px">
          <div class="field-row" style="border-bottom:none"><label>Notes</label><input v-if="editable" v-model="form.notes" placeholder="Imprimées sur le document"><span v-else>{{ doc.notes || '—' }}</span></div>
          <template v-if="doc.reglements?.length">
            <h3 style="font-size:14px;margin:8px 0">Règlements</h3>
            <div v-for="r in doc.reglements" :key="r.id" class="sub-note">{{ fdate(r.date) }} · {{ MODES[r.mode] }} {{ r.reference || '' }} · <b>{{ fmt(r.montant) }}</b> Dhs{{ r.statut === 'impaye' ? ' · IMPAYÉ' : r.statut === 'en_portefeuille' ? ' · en portefeuille' : '' }}</div>
          </template>
        </div>
        <div style="flex:0 1 320px;background:var(--navy-900);color:#fff;border-radius:10px;padding:16px 18px">
          <div style="display:flex;justify-content:space-between;color:#B8C1CC;padding:3px 0"><span>Total HT</span><span class="mono">{{ fmt(tot?.total_ht) }}</span></div>
          <div v-for="t in tot?.tva || []" :key="t.taux" style="display:flex;justify-content:space-between;color:#B8C1CC;padding:3px 0"><span>TVA {{ t.taux }} %</span><span class="mono">{{ fmt(t.tva) }}</span></div>
          <div style="display:flex;justify-content:space-between;align-items:baseline;border-top:1px solid rgba(255,138,61,.25);margin-top:8px;padding-top:10px"><b>Total TTC</b><span class="mono" style="font-size:22px;color:#FF8A3D">{{ fmt(tot?.total_ttc) }} Dhs</span></div>
          <div v-if="doc.reste != null" style="display:flex;justify-content:space-between;margin-top:8px"><span>Reste dû</span><b class="mono">{{ fmt(doc.reste) }} Dhs</b></div>
        </div>
      </div>
    </template>
  </div>
</template>
