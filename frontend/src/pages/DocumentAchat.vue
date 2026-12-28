<script setup>
import { ref, reactive, computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import LignesEditor from '../components/LignesEditor.vue';
import { api } from '../api.js';
import { can, confirmDialog, refresh } from '../store.js';
import { fmt, fdate, today, totauxLignes, TYPES_ACHAT, STATUTS, MODES } from '../utils.js';

const route = useRoute(), router = useRouter();
const doc = ref(null), erreur = ref(''), busy = ref(false), fournisseurs = ref([]);
const form = reactive({ type: 'commande_fournisseur', fournisseur_id: '', date: today(), numero_fournisseur: '', frais_approche: 0, notes: '', lignes: [] });
const nouveau = computed(() => route.params.id === 'nouveau');
const editable = computed(() => (nouveau.value || doc.value?.statut === 'brouillon') && can('achats', nouveau.value ? 'creer' : 'modifier'));
const tot = computed(() => (editable.value ? totauxLignes(form.lignes) : doc.value));
const SUITES = { commande_fournisseur: ['reception', 'facture_fournisseur'], reception: ['facture_fournisseur'] };

async function charger() {
  erreur.value = '';
  if (!fournisseurs.value.length) fournisseurs.value = await api.get('/fournisseurs');
  if (nouveau.value) {
    doc.value = { type: route.query.type || 'commande_fournisseur', statut: 'brouillon', lignes: [] };
    Object.assign(form, { type: doc.value.type, fournisseur_id: route.query.fournisseur || '', date: today(), numero_fournisseur: '', frais_approche: 0, notes: '', lignes: [] });
    return;
  }
  try {
    const d = await api.get('/achats/' + route.params.id); doc.value = d;
    Object.assign(form, { type: d.type, fournisseur_id: d.fournisseur_id, date: d.date, numero_fournisseur: d.numero_fournisseur || '', frais_approche: d.frais_approche, notes: d.notes || '', lignes: d.lignes.map((l) => ({ ...l })) });
  } catch (e) { erreur.value = e.message; }
}
watch(() => route.params.id, charger, { immediate: true });
const corps = () => ({ ...form, lignes: form.lignes.map(({ article_id, quantite, prix_unitaire_ht, remise_pct, taux_tva }) => ({ article_id, quantite, prix_unitaire_ht, remise_pct, taux_tva })) });
async function enregistrer() {
  if (!form.fournisseur_id) throw new Error('Choisis un fournisseur.');
  const d = nouveau.value ? await api.post('/achats', corps()) : await api.put('/achats/' + doc.value.id, corps());
  refresh(); if (nouveau.value) await router.replace('/achats/' + d.id); else await charger();
  return d;
}
async function action(fn) { busy.value = true; erreur.value = ''; try { await fn(); } catch (e) { erreur.value = e.message; } finally { busy.value = false; } }
const valider = () => action(async () => { const d = editable.value ? await enregistrer() : doc.value; await api.post(`/achats/${d.id}/valider`, {}); refresh(); await charger(); });
async function annuler() {
  if (!(await confirmDialog(`Annuler la commande ${doc.value.numero} ? Son numéro reste attribué (numérotation sans trou) et elle sera marquée « Annulée ».`, 'Annuler la commande'))) return;
  action(async () => { await api.post(`/achats/${doc.value.id}/annuler`, {}); refresh(); router.push('/achats'); });
}
const imprimer = () => window.open(`/api/achats/${doc.value.id}/pdf`, '_blank');
const transformer = (vers) => action(async () => { const d = await api.post('/achats/transformer', { vers, sources: [doc.value.id] }); refresh(); router.push('/achats/' + d.id); });
async function supprimer() { if (await confirmDialog('Supprimer ce brouillon ?', 'Supprimer')) action(async () => { await api.del('/achats/' + doc.value.id); refresh(); router.push('/achats'); }); }
</script>
<template>
  <div class="page active">
    <div v-if="erreur && !doc" class="inline-error">{{ erreur }}</div>
    <template v-if="doc">
      <div class="page-head">
        <div><div class="sub"><router-link to="/achats" class="back-link">← Achats</router-link></div>
          <h1>{{ TYPES_ACHAT[doc.type] }} {{ doc.numero || '' }} <span class="pill" :class="{ brouillon: 'muted', valide: 'done', annule: 'overdue' }[doc.statut]">{{ STATUTS[doc.statut] }}</span></h1></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <template v-if="editable">
            <button v-if="!nouveau && can('achats', 'supprimer')" class="btn danger" @click="supprimer">Supprimer</button>
            <button class="btn ghost" :disabled="busy" @click="action(enregistrer)">Enregistrer le brouillon</button>
            <button v-if="can('achats', 'valider')" class="btn amber" :disabled="busy" @click="valider">{{ doc.type === 'reception' ? 'Valider la réception (entrée en stock)' : 'Valider' }}</button>
          </template>
          <template v-if="doc.statut === 'valide' && can('achats', 'creer')">
            <button v-for="v in (SUITES[doc.type] || [])" :key="v" class="btn ghost" @click="transformer(v)">→ {{ TYPES_ACHAT[v] }}</button>
          </template>
          <button v-if="doc.type === 'commande_fournisseur' && !nouveau" class="btn ghost" @click="imprimer">Bon de commande (PDF)</button>
          <button v-if="doc.type === 'commande_fournisseur' && doc.statut === 'valide' && !doc.cibles?.some((c) => c.statut !== 'annule') && can('achats', 'modifier')" class="btn danger" @click="annuler">Annuler la commande</button>
          <router-link v-if="doc.type === 'facture_fournisseur' && doc.reste > 0 && can('reglements', 'creer')" class="btn amber" :to="{ path: '/reglements', query: { vue: 'fournisseurs' } }">Payer</router-link>
        </div>
      </div>
      <div v-if="erreur" class="inline-error">{{ erreur }}</div>
      <div v-if="doc.sources?.length || doc.cibles?.length" class="card" style="padding:10px 16px;display:flex;gap:8px;flex-wrap:wrap;font-size:13px">
        <span class="sub-note">Chaîne :</span>
        <router-link v-for="s in doc.sources" :key="s.id" :to="'/achats/' + s.id" class="chip mono">{{ s.numero }}</router-link><span>→</span>
        <span class="chip mono" style="background:var(--navy-900);color:#FF8A3D">{{ doc.numero || 'ce document' }}</span>
        <template v-if="doc.cibles?.length"><span>→</span><router-link v-for="s in doc.cibles" :key="s.id" :to="'/achats/' + s.id" class="chip mono">{{ s.numero || 'brouillon' }}</router-link></template>
      </div>
      <div class="card" style="padding:6px 18px"><div class="grid2">
        <div class="field-row"><label>Fournisseur</label><select v-if="editable" v-model="form.fournisseur_id" required><option value="">— Choisir —</option><option v-for="x in fournisseurs" :key="x.id" :value="x.id">{{ x.nom }}</option></select><b v-else>{{ doc.fournisseur_nom }}</b></div>
        <div class="field-row"><label>Date</label><input v-if="editable" v-model="form.date" type="date"><span v-else>{{ fdate(doc.date) }}{{ doc.echeance ? ' · échéance ' + fdate(doc.echeance) : '' }}</span></div>
        <div v-if="doc.type === 'facture_fournisseur'" class="field-row"><label>N° facture fournisseur</label><input v-if="editable" v-model="form.numero_fournisseur" required><span v-else class="mono">{{ doc.numero_fournisseur }}</span></div>
        <div v-if="doc.type !== 'facture_fournisseur'" class="field-row"><label>Frais d'approche HT</label><input v-if="editable" v-model="form.frais_approche" type="number" min="0" step="0.01" style="width:130px"><span v-else class="mono">{{ fmt(doc.frais_approche) }}</span>
          <span class="sub-note" style="margin-left:8px">Transport, douane, transit : répartis sur le coût des articles.</span></div>
      </div></div>
      <div class="card" style="padding:14px 16px"><LignesEditor achat :lignes="editable ? form.lignes : doc.lignes" :lecture-seule="!editable" :couts="can('prix_achat', 'voir')" /></div>
      <div style="display:flex;gap:16px;flex-wrap:wrap;justify-content:space-between;align-items:flex-start">
        <div class="card" style="flex:1 1 360px;padding:14px 16px">
          <div class="field-row" style="border-bottom:none"><label>Notes</label><input v-if="editable" v-model="form.notes"><span v-else>{{ doc.notes || '—' }}</span></div>
          <div v-for="r in doc.reglements || []" :key="r.id" class="sub-note">{{ fdate(r.date) }} · {{ MODES[r.mode] }} {{ r.reference || '' }} · <b>{{ fmt(r.montant) }}</b> Dhs</div>
        </div>
        <div style="flex:0 1 320px;background:var(--navy-900);color:#fff;border-radius:10px;padding:16px 18px">
          <div style="display:flex;justify-content:space-between;color:#B8C1CC"><span>Total HT</span><span class="mono">{{ fmt(tot?.total_ht) }}</span></div>
          <div v-for="t in tot?.tva || []" :key="t.taux" style="display:flex;justify-content:space-between;color:#B8C1CC"><span>TVA {{ t.taux }} %</span><span class="mono">{{ fmt(t.tva) }}</span></div>
          <div style="display:flex;justify-content:space-between;border-top:1px solid rgba(255,138,61,.25);margin-top:8px;padding-top:10px"><b>Total TTC</b><span class="mono" style="font-size:20px;color:#FF8A3D">{{ fmt(tot?.total_ttc) }} Dhs</span></div>
          <div v-if="doc.reste != null" style="display:flex;justify-content:space-between;margin-top:8px"><span>Reste dû</span><b class="mono">{{ fmt(doc.reste) }}</b></div>
        </div>
      </div>
    </template>
  </div>
</template>
