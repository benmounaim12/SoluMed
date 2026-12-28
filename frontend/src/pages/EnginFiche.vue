<script setup>
import BoutonGps from '../components/BoutonGps.vue';
// Fiche d'un engin du parc : informations, tarifs, contrats, réparations et rentabilité.
import { ref, reactive, watch, computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api.js';
import { can, confirmDialog, notify } from '../store.js';
import { redimensionner, photoEngin, logoMarque, fmt, qte, fdate, STATUTS_ENGIN, STATUTS_CONTRAT, STATUTS_OR, MODES_TARIF, UNITE_TARIF, pillEngin, pillContrat, pillOR } from '../utils.js';

const route = useRoute(), router = useRouter();
const e = ref(null), erreur = ref(''), edition = ref(false), busy = ref(false);
// Recettes et charges saisies au registre de caisse pour cet engin (et son camion de voyages s'il y en a un)
const caisse = ref(null), annee = ref(String(new Date().getFullYear()));
async function chargerCaisse() {
  if (!can('caisse', 'voir')) return;
  const [du, au] = annee.value ? [`${annee.value}-01-01`, `${annee.value}-12-31`] : ['', ''];
  caisse.value = await api.get('/caisse?' + new URLSearchParams({ vehicule: 'e:' + route.params.id, du, au })).catch(() => null);
}
const totCaisse = computed(() => { const l = caisse.value?.ecritures || []; const r = l.filter((x) => x.sens === 'recette').reduce((t, x) => t + x.montant, 0), d = l.filter((x) => x.sens === 'depense').reduce((t, x) => t + x.montant, 0); return { r, d }; });
watch([() => route.params.id, annee], chargerCaisse, { immediate: true });
const form = reactive({});
async function charger() {
  erreur.value = '';
  try { e.value = await api.get('/engins/' + route.params.id); Object.assign(form, e.value); } catch (x) { erreur.value = x.message; }
}
watch(() => route.params.id, charger, { immediate: true });
async function enregistrer() {
  busy.value = true; erreur.value = '';
  try { await api.put('/engins/' + e.value.id, form); edition.value = false; await charger(); } catch (x) { erreur.value = x.message; } finally { busy.value = false; }
}
async function retirer() {
  if (!(await confirmDialog(`Retirer ${e.value.code} du parc ? S'il a un historique, il est conservé et l'engin est seulement désactivé.`, 'Retirer du parc'))) return;
  try { const r = await api.del('/engins/' + e.value.id); notify(r.desactive ? 'Engin désactivé (historique conservé).' : 'Engin supprimé.'); router.push('/parc'); } catch (x) { erreur.value = x.message; }
}
// Photo de l'engin et logo de sa marque (le logo sert à tous les engins de la même marque)
async function envoyer(ev, logo = false) {
  const f = ev.target.files?.[0]; ev.target.value = ''; if (!f) return;
  erreur.value = '';
  try {
    const image = await redimensionner(f, logo ? 400 : 1200, logo && f.type === 'image/png');
    if (logo) await api.put('/marques-engin/logo', { nom: e.value.marque, image }); else await api.put(`/engins/${e.value.id}/photo`, { image });
    notify(logo ? `Logo ${e.value.marque} enregistré.` : 'Photo enregistrée.'); await charger();
  } catch (x) { erreur.value = x.message; }
}
async function retirerPhoto() { if (await confirmDialog('Retirer la photo de cet engin ?', 'Retirer')) { await api.del(`/engins/${e.value.id}/photo`); await charger(); } }
const CHAMPS = [['code', 'Code'], ['designation', 'Désignation'], ['categorie', 'Catégorie'], ['marque', 'Marque'], ['modele', 'Modèle'], ['annee', 'Année'],
  ['numero_serie', 'N° de série'], ['immatriculation', 'Immatriculation'], ['lien_gps', 'Lien de suivi GPS'], ['gps_id', 'N° de boîtier GPS']];
const TARIFS = [['tarif_jour', 'Tarif jour HT'], ['tarif_mois', 'Tarif mois HT'], ['tarif_heure', 'Tarif heure HT'], ['tarif_operateur_jour', 'Opérateur / jour HT'], ['caution_defaut', 'Caution par défaut']];
</script>
<template>
  <div class="page active">
    <div v-if="erreur && !e" class="inline-error">{{ erreur }}</div>
    <template v-if="e">
      <div class="page-head">
        <div><div class="sub"><router-link to="/parc" class="back-link">← Parc d'engins</router-link></div>
          <h1><span class="mono">{{ e.code }}</span> · {{ e.designation }} <span class="pill" :class="pillEngin[e.statut]">{{ STATUTS_ENGIN[e.statut] }}</span>
            <span v-if="!e.actif" class="pill muted">Retiré du parc</span></h1>
          <div v-if="e.statut === 'loue'" class="sub">Loué à <b>{{ e.loue_a }}</b> — <router-link :to="'/locations/' + e.contrat_id" class="mono">{{ e.contrat_numero }}</router-link>{{ e.date_retour_prevue ? ', retour prévu le ' + fdate(e.date_retour_prevue) : '' }}</div>
          <div v-if="e.camion_code" class="sub">Aussi camion de voyages <span class="mono">{{ e.camion_code }}</span> : pensez à ne pas le programmer en voyage pendant une location.
            <router-link v-if="e.camion_id" :to="'/camions/' + e.camion_id" class="btn ghost small" style="margin-left:8px">Situation du camion (voyages + locations)</router-link></div>
          <div v-if="e.statut === 'atelier'" class="sub">À l'atelier — <router-link :to="'/atelier/' + e.ordre_id" class="mono">{{ e.ordre_numero }}</router-link></div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <BoutonGps :vehicule="{ immatriculation: e.immatriculation, lien_gps: e.lien_gps || e.camion_lien_gps }" />
          <router-link v-if="e.statut === 'disponible' && can('location', 'creer')" class="btn amber" :to="{ path: '/locations/nouveau', query: { engin: e.id } }">Louer cet engin</router-link>
          <router-link v-if="e.statut !== 'loue' && e.statut !== 'atelier' && can('atelier', 'creer')" class="btn ghost" :to="{ path: '/atelier/nouveau', query: { engin: e.id } }">Envoyer à l'atelier</router-link>
          <button v-if="can('parc', 'modifier') && !edition" class="btn ghost" @click="edition = true">Modifier</button>
          <button v-if="can('parc', 'supprimer') && e.actif" class="btn danger" @click="retirer">Retirer du parc</button>
        </div>
      </div>
      <div v-if="erreur" class="inline-error">{{ erreur }}</div>

      <div class="card" style="padding:14px 16px;display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr);gap:16px;align-items:start">
        <div>
          <img v-if="photoEngin(e)" :src="photoEngin(e)" :alt="e.designation" class="engin-photo-fiche">
          <div v-else class="engin-photo-fiche" style="height:180px;display:flex;align-items:center;justify-content:center;color:var(--ink-soft)">Pas encore de photo</div>
          <div v-if="can('parc', 'modifier')" style="display:flex;gap:8px;margin-top:8px">
            <label class="btn ghost small">{{ photoEngin(e) ? 'Changer la photo' : 'Ajouter une photo' }}<input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" hidden @change="envoyer($event)"></label>
            <button v-if="photoEngin(e)" class="btn ghost small" @click="retirerPhoto">Retirer</button>
          </div>
        </div>
        <div>
          <div class="sub-note">Marque</div>
          <div style="display:flex;align-items:center;gap:10px;margin:6px 0 10px;min-height:44px">
            <img v-if="logoMarque(e)" :src="logoMarque(e)" :alt="e.marque" style="height:40px;max-width:160px;object-fit:contain">
            <b style="font-size:18px">{{ e.marque || '—' }}</b></div>
          <label v-if="e.marque && can('parc', 'modifier')" class="btn ghost small">{{ logoMarque(e) ? 'Changer le logo' : 'Ajouter le logo' }} {{ e.marque }}<input type="file" accept="image/png,image/jpeg,image/webp" hidden @change="envoyer($event, true)"></label>
          <div v-if="e.marque" class="sub-note" style="margin-top:6px">Le logo s'affiche sur tous les engins {{ e.marque }}.</div>
          <div class="sub-note" style="margin-top:14px">Immatriculation</div>
          <div><span v-if="e.immatriculation" class="ec-immat" style="font-size:15px">{{ e.immatriculation }}</span><span v-else>—</span></div>
          <div class="sub-note" style="margin-top:10px">Catégorie</div><div>{{ e.categorie || '—' }}</div>
        </div>
      </div>

      <div class="kpi-row">
        <div class="kpi"><div class="label">Compteur</div><div class="value mono">{{ qte(e.compteur_heures) }} h</div></div>
        <div class="kpi"><div class="label">Jours loués</div><div class="value mono">{{ e.rentabilite.jours_loues }}</div><div class="sub-note">depuis l'entrée au parc</div></div>
        <div class="kpi"><div class="label">CA location HT</div><div class="value mono">{{ fmt(e.rentabilite.ca_ht) }}</div><div class="sub-note">factures validées − avoirs</div></div>
        <div v-if="e.rentabilite.marge != null" class="kpi"><div class="label">Après atelier</div><div class="value mono" :style="{ color: e.rentabilite.marge < 0 ? 'var(--red)' : '' }">{{ fmt(e.rentabilite.marge) }}</div><div class="sub-note">coût des réparations {{ fmt(e.rentabilite.cout_atelier) }}</div></div>
      </div>

      <div class="card" style="padding:8px 18px">
        <div class="grid2">
          <div v-for="[k, l] in CHAMPS" :key="k" class="field-row"><label>{{ l }}</label><input v-if="edition" v-model="form[k]" :type="k === 'annee' ? 'number' : 'text'"><span v-else :class="{ mono: ['code', 'numero_serie', 'immatriculation'].includes(k) }">{{ e[k] || '—' }}</span></div>
          <div class="field-row"><label>Compteur (h)</label><input v-if="edition" v-model="form.compteur_heures" type="number" min="0" step="0.1" style="width:120px"><span v-else class="mono">{{ qte(e.compteur_heures) }}</span></div>
          <div v-for="[k, l] in TARIFS" :key="k" class="field-row"><label>{{ l }}</label><input v-if="edition" v-model="form[k]" type="number" min="0" step="0.01" style="width:120px"><span v-else class="mono">{{ e[k] != null ? fmt(e[k]) : '—' }}</span></div>
          <div class="field-row"><label>Hors service</label><input type="checkbox" v-model="form.hors_service" :disabled="!edition"><span class="sub-note" style="margin-left:8px">Immobilisé : ne peut pas être loué.</span></div>
          <div class="field-row"><label>Actif</label><input type="checkbox" v-model="form.actif" :disabled="!edition"></div>
        </div>
        <div class="field-row" style="border-bottom:none"><label>Notes</label><input v-if="edition" v-model="form.notes"><span v-else>{{ e.notes || '—' }}</span></div>
        <div v-if="edition" style="display:flex;gap:6px;justify-content:flex-end;padding:8px 0">
          <button class="btn ghost" @click="edition = false; Object.assign(form, e)">Annuler</button><button class="btn amber" :disabled="busy" @click="enregistrer">Enregistrer</button>
        </div>
      </div>

      <div v-if="caisse" class="card"><div class="card-head" style="padding:12px 16px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
          <h3 style="margin:0;font-size:15px">Recettes et charges (registre de caisse)</h3>
          <select v-model="annee" aria-label="Année"><option value="">Toutes les années</option><option v-for="y in [0, 1, 2, 3].map((k) => String(new Date().getFullYear() - k))" :key="y" :value="y">{{ y }}</option></select>
          <span class="sub-note" style="margin-left:auto">Recettes <b class="mono" style="color:var(--green)">{{ fmt(totCaisse.r) }}</b> · Charges <b class="mono" style="color:var(--red)">{{ fmt(totCaisse.d) }}</b> ·
            Résultat <b class="mono" :style="{ color: totCaisse.r - totCaisse.d < 0 ? 'var(--red)' : '' }">{{ fmt(totCaisse.r - totCaisse.d) }}</b></span></div>
        <div class="tablewrap"><table>
          <thead><tr><th>Date</th><th>Libellé</th><th>Catégorie</th><th class="num">Recette</th><th class="num">Charge</th></tr></thead>
          <tbody>
            <tr v-for="x in [...caisse.ecritures].reverse()" :key="x.id"><td>{{ fdate(x.date) }}</td><td>{{ x.libelle }}<span v-if="x.tiers" class="sub-note"> · {{ x.tiers }}</span></td><td>{{ x.categorie || '—' }}</td>
              <td class="num mono" style="color:var(--green)">{{ x.sens === 'recette' ? fmt(x.montant) : '' }}</td><td class="num mono" style="color:var(--red)">{{ x.sens === 'depense' ? fmt(x.montant) : '' }}</td></tr>
            <tr v-if="!caisse.ecritures.length"><td colspan="5" class="empty-state">Aucune opération associée à cet engin{{ annee ? ' en ' + annee : '' }}. Choisissez l'engin dans le registre de caisse en saisissant une recette ou une charge.</td></tr>
          </tbody></table></div></div>

      <div class="grid2" style="gap:16px;align-items:start">
        <div class="card"><div class="card-head" style="padding:12px 16px"><h3 style="margin:0;font-size:15px">Contrats de location</h3></div><div class="tablewrap"><table>
          <thead><tr><th>Contrat</th><th>Client</th><th>Période</th><th>Tarif</th><th>Statut</th></tr></thead>
          <tbody>
            <tr v-for="c in e.contrats" :key="c.id" class="row-click" @click="router.push('/locations/' + c.id)">
              <td class="mono"><b>{{ c.numero || '—' }}</b></td><td>{{ c.client_nom }}</td>
              <td>{{ fdate(c.date_sortie) }} → {{ c.date_retour ? fdate(c.date_retour) : (c.date_retour_prevue ? fdate(c.date_retour_prevue) + ' (prévu)' : '…') }}</td>
              <td class="mono" :title="MODES_TARIF[c.mode_tarif]">{{ fmt(c.prix_unitaire) }} {{ UNITE_TARIF[c.mode_tarif] }}</td>
              <td><span class="pill" :class="pillContrat[c.statut]">{{ STATUTS_CONTRAT[c.statut] }}</span></td>
            </tr>
            <tr v-if="!e.contrats.length"><td colspan="5" class="empty-state">Jamais loué.</td></tr>
          </tbody>
        </table></div></div>
        <div class="card"><div class="card-head" style="padding:12px 16px"><h3 style="margin:0;font-size:15px">Entretien et réparations</h3></div><div class="tablewrap"><table>
          <thead><tr><th>Ordre</th><th>Entrée</th><th>Motif</th><th>Statut</th><th v-if="can('prix_achat', 'voir')" class="num">Coût</th></tr></thead>
          <tbody>
            <tr v-for="o in e.ordres" :key="o.id" class="row-click" @click="router.push('/atelier/' + o.id)">
              <td class="mono"><b>{{ o.numero }}</b></td><td>{{ fdate(o.date_entree) }}</td><td>{{ o.panne || '—' }}</td>
              <td><span class="pill" :class="pillOR[o.statut]">{{ STATUTS_OR[o.statut] }}</span></td>
              <td v-if="can('prix_achat', 'voir')" class="num mono">{{ fmt(o.cout) }}</td>
            </tr>
            <tr v-if="!e.ordres.length"><td colspan="5" class="empty-state">Aucune réparation.</td></tr>
          </tbody>
        </table></div></div>
      </div>
    </template>
  </div>
</template>
