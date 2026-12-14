<script setup>
import Icone from '../components/Icone.vue';
import { ref, reactive, computed, onMounted } from 'vue';
import Modal from '../components/Modal.vue';
import ArticlePicker from '../components/ArticlePicker.vue';
import { api } from '../api.js';
import { can, notify, confirmDialog, refresh } from '../store.js';
import { fmt, fdatetime, totauxLignes, MODES } from '../utils.js';

const session = ref(undefined), clients = ref([]), picker = ref(null);
const fond = ref(500);
const panier = reactive({ client_id: '', lignes: [] });
const pay = reactive({ mode: 'especes', recu: '', carte: '', cheque_ref: '', cheque_banque: '' });
const termine = ref(null), busy = ref(false), erreur = ref('');
const clotureModal = ref(false), comptees = ref(''), factureModal = ref(false), factClient = ref('');

async function charger() {
  session.value = await api.get('/comptoir/session');
  if (!clients.value.length && can('clients', 'voir')) { clients.value = await api.get('/clients'); panier.client_id = clients.value.find((c) => c.type === 'comptoir')?.id || ''; }
}
onMounted(charger);

const r2 = (n) => Math.round(n * 100) / 100;
const tot = computed(() => totauxLignes(panier.lignes));
const ttcLigne = (l) => r2(l.quantite * l.prix_unitaire_ht * (1 - l.remise_pct / 100) * (1 + l.taux_tva / 100));
const client = computed(() => clients.value.find((c) => c.id === panier.client_id));
function ajouter(a) {
  termine.value = null; erreur.value = '';
  const ex = panier.lignes.find((l) => l.article_id === a.id);
  if (ex) ex.quantite++;
  else panier.lignes.push({ article_id: a.id, reference: a.reference, designation: a.designation, marque: a.marque, stock: a.stock, quantite: 1,
    prix_unitaire_ht: a.prix_vente_ht, remise_pct: Number(client.value?.remise_defaut || 0), taux_tva: a.taux_tva });
}
const partCarte = computed(() => (pay.mode === 'carte' ? tot.value.total_ttc : pay.mode === 'mixte' ? Number(pay.carte) || 0 : 0));
const partEspeces = computed(() => (pay.mode === 'especes' ? tot.value.total_ttc : pay.mode === 'mixte' ? r2(tot.value.total_ttc - partCarte.value) : 0));
const rendu = computed(() => (partEspeces.value > 0 && Number(pay.recu) ? r2(Number(pay.recu) - partEspeces.value) : null));
const RAPIDES = computed(() => { const t = partEspeces.value; return [...new Set([Math.ceil(t / 10) * 10, Math.ceil(t / 50) * 50, Math.ceil(t / 100) * 100, Math.ceil(t / 200) * 200])].filter((x) => x >= t).slice(0, 4); });

async function ouvrir() { try { await api.post('/comptoir/ouvrir', { fond_initial: fond.value }); await charger(); } catch (e) { notify(e.message); } }

async function encaisser(derogation = false) {
  if (!panier.lignes.length) return;
  busy.value = true; erreur.value = '';
  const paiements = pay.mode === 'especes' ? [{ mode: 'especes' }] : pay.mode === 'carte' ? [{ mode: 'carte', montant: tot.value.total_ttc }]
    : pay.mode === 'cheque' ? [{ mode: 'cheque', montant: tot.value.total_ttc, reference: pay.cheque_ref, banque: pay.cheque_banque }]
    : [{ mode: 'carte', montant: partCarte.value }, { mode: 'especes' }];
  try {
    const t = await api.post('/comptoir/tickets', { client_id: panier.client_id, lignes: panier.lignes, paiements,
      montant_recu: partEspeces.value > 0 ? (Number(pay.recu) || partEspeces.value) : undefined, derogation });
    termine.value = t;
    panier.lignes = []; Object.assign(pay, { mode: 'especes', recu: '', carte: '', cheque_ref: '', cheque_banque: '' });
    refresh(); await charger();
  } catch (e) {
    if (e.status === 409 && /dérogation/i.test(e.message) && can('derogations', 'valider') && !derogation
        && (await confirmDialog(e.message + ' Encaisser quand même (tracé au journal) ?', 'Encaisser avec dérogation'))) return encaisser(true);
    erreur.value = e.message;
  } finally { busy.value = false; picker.value?.focus(); }
}
const imprimer = (id) => window.open('/impression/ticket/' + id, '_blank', 'width=420,height=700');
async function facturer() {
  const r = await api.post(`/comptoir/tickets/${termine.value.id}/facture`, { client_id: factClient.value || termine.value.client_id });
  window.open(`/api/ventes/${r.id}/pdf`, '_blank');
  termine.value = { ...termine.value, facture: r.numero };
}
async function cloturer() {
  const r = await api.post('/comptoir/cloturer', { especes_comptees: comptees.value });
  await charger();
  notify(`Caisse clôturée. ${r.nb_tickets} ticket(s), ${fmt(r.total)} Dhs. Espèces attendues ${fmt(r.especes_attendues)}, comptées ${fmt(r.especes_comptees)} : écart ${fmt(r.ecart)} Dhs.`);
}
</script>

<template>
  <div class="page active">
    <div class="page-head">
      <div><h1>Comptoir</h1>
        <div v-if="session" class="sub"><span class="pill done">Caisse ouverte depuis {{ fdatetime(session.ouverte_le).slice(11) }} par {{ session.ouverte_par_nom }} · fond {{ fmt(session.fond_initial) }} Dhs</span>
          &nbsp;{{ session.nb_tickets }} ticket(s) · {{ fmt(session.total) }} Dhs</div></div>
      <div v-if="session">
        <router-link class="btn ghost" :to="{ path: '/ventes', query: { type: 'ticket' } }">Tickets</router-link>
        <button v-if="can('comptoir', 'valider')" class="btn ghost" @click="comptees = ''; clotureModal = true">Clôturer la caisse</button>
      </div>
    </div>

    <div v-if="session === null" class="card" style="padding:28px;max-width:460px">
      <h3 style="margin-top:0">La caisse est fermée</h3>
      <template v-if="can('comptoir', 'creer')">
        <div class="field-row"><label for="fond">Fond de caisse (Dhs)</label><input id="fond" v-model="fond" type="number" min="0" step="10" style="width:120px"></div>
        <button class="btn amber" style="margin-top:12px" @click="ouvrir">Ouvrir la caisse</button>
      </template>
      <p v-else class="sub-note">Seul un caissier peut ouvrir la caisse.</p>
    </div>

    <div v-else-if="session" style="display:flex;gap:18px;flex-wrap:wrap;align-items:flex-start">
      <section style="flex:999 1 520px;min-width:0;display:flex;flex-direction:column;gap:14px">
        <ArticlePicker ref="picker" big autofocus placeholder="Douchette, référence, OEM ou désignation — Entrée pour ajouter" @pick="ajouter" />
        <div v-if="termine" class="info-box" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;background:var(--green-bg);color:var(--green)">
          <b>Ticket {{ termine.numero }} encaissé · {{ fmt(termine.total_ttc) }} Dhs</b><span v-if="termine.rendu">· rendu {{ fmt(termine.rendu) }} Dhs</span>
          <span v-if="termine.facture">· facture {{ termine.facture }}</span>
          <button class="btn amber small" @click="imprimer(termine.id)">Imprimer le ticket</button>
          <button v-if="!termine.facture" class="btn ghost small" @click="factClient = termine.client_id; factureModal = true">Faire une facture</button>
        </div>
        <div class="card"><div class="tablewrap"><table>
          <thead><tr><th>Réf.</th><th>Désignation</th><th class="num">Qté</th><th class="num">P.U. TTC</th><th class="num">Remise %</th><th class="num">Total TTC</th><th></th></tr></thead>
          <tbody>
            <tr v-for="(l, i) in panier.lignes" :key="l.article_id">
              <td class="mono"><b>{{ l.reference }}</b></td>
              <td>{{ l.designation }}<span v-if="l.stock < l.quantite" class="pill overdue" style="margin-left:6px">stock {{ l.stock }}</span></td>
              <td class="num"><span style="display:inline-flex;gap:6px;align-items:center">
                <button class="btn ghost small" :aria-label="'Moins ' + l.reference" @click="l.quantite > 1 ? l.quantite-- : panier.lignes.splice(i, 1)">−</button>
                <b>{{ l.quantite }}</b><button class="btn ghost small" :aria-label="'Plus ' + l.reference" @click="l.quantite++">+</button></span></td>
              <td class="num mono">{{ fmt(l.prix_unitaire_ht * (1 + l.taux_tva / 100)) }}</td>
              <td class="num"><input v-model="l.remise_pct" type="number" min="0" max="100" step="1" style="width:60px;text-align:right" :aria-label="'Remise ' + l.reference"></td>
              <td class="num mono"><b>{{ fmt(ttcLigne(l)) }}</b></td>
              <td><button class="link-btn" @click="panier.lignes.splice(i, 1)">retirer</button></td>
            </tr>
            <tr v-if="!panier.lignes.length"><td colspan="7" class="empty-state">Scanne ou cherche un article pour commencer le ticket.</td></tr>
          </tbody>
        </table></div></div>
      </section>

      <aside style="flex:1 1 320px;max-width:400px;display:flex;flex-direction:column;gap:12px">
        <div class="card" style="padding:14px 16px">
          <label class="mini-label" for="cl">Client</label>
          <select id="cl" v-model="panier.client_id" style="width:100%;margin-top:4px"><option v-for="c in clients" :key="c.id" :value="c.id">{{ c.nom }}</option></select>
        </div>
        <div style="background:var(--navy-900);color:#fff;border-radius:10px;padding:16px 18px">
          <div style="display:flex;justify-content:space-between;color:#B8C1CC"><span>Total HT</span><span class="mono">{{ fmt(tot.total_ht) }}</span></div>
          <div v-for="t in tot.tva" :key="t.taux" style="display:flex;justify-content:space-between;color:#B8C1CC"><span>TVA {{ t.taux }} %</span><span class="mono">{{ fmt(t.tva) }}</span></div>
          <div style="display:flex;justify-content:space-between;align-items:baseline;border-top:1px solid rgba(255,138,61,.25);margin-top:8px;padding-top:10px">
            <b>À payer</b><span class="mono" style="font-size:30px;color:#FF8A3D">{{ fmt(tot.total_ttc) }}</span></div>
        </div>
        <div class="card" style="padding:14px 16px;display:flex;flex-direction:column;gap:10px">
          <div class="bascules grandes" style="margin:0">
            <button v-for="m in ['especes', 'carte', 'cheque', 'mixte']" :key="m" type="button" class="bascule" :class="{ on: pay.mode === m }" :aria-pressed="pay.mode === m" @click="pay.mode = m"><Icone :nom="m" :taille="24" />{{ MODES[m] || 'Mixte' }}</button>
          </div>
          <div v-if="pay.mode === 'mixte'" class="field-row"><label for="pc">Part carte</label><input id="pc" v-model="pay.carte" type="number" min="0" step="0.01" style="width:130px"></div>
          <template v-if="pay.mode === 'cheque'">
            <div class="field-row"><label for="cr">N° de chèque</label><input id="cr" v-model="pay.cheque_ref"></div>
            <div class="field-row"><label for="cb">Banque</label><input id="cb" v-model="pay.cheque_banque"></div>
          </template>
          <template v-if="partEspeces > 0">
            <div class="field-row"><label for="recu">Espèces reçues</label><input id="recu" v-model="pay.recu" type="number" min="0" step="1" style="width:130px;font-size:16px" :placeholder="fmt(partEspeces)"></div>
            <div style="display:flex;gap:6px;flex-wrap:wrap"><button v-for="x in RAPIDES" :key="x" class="btn ghost small" @click="pay.recu = x">{{ x }}</button></div>
            <div v-if="rendu != null" class="info-box" :style="{ background: rendu < 0 ? 'var(--red-bg)' : 'var(--green-bg)', color: rendu < 0 ? 'var(--red)' : 'var(--green)' }">
              {{ rendu < 0 ? 'Il manque' : 'Rendu monnaie' }} <b class="mono" style="float:right">{{ fmt(Math.abs(rendu)) }} Dhs</b></div>
          </template>
          <div v-if="erreur" class="inline-error">{{ erreur }}</div>
          <button class="btn amber" style="min-height:52px;font-size:16px" :disabled="busy || !panier.lignes.length || !can('comptoir', 'creer') || (rendu != null && rendu < 0)" @click="encaisser()">Encaisser {{ fmt(tot.total_ttc) }} Dhs</button>
          <button v-if="panier.lignes.length" class="btn ghost" @click="panier.lignes = []">Vider le ticket</button>
        </div>
      </aside>
    </div>

    <Modal v-if="clotureModal && session" title="Clôturer la caisse" :on-submit="cloturer" submit-label="Clôturer" @close="clotureModal = false">
      <div class="field-row"><label>Tickets</label><span>{{ session.nb_tickets }} · {{ fmt(session.total) }} Dhs</span></div>
      <div v-for="(v, m) in session.par_mode" :key="m" class="field-row"><label>{{ MODES[m] }}</label><span class="mono">{{ fmt(v) }}</span></div>
      <div class="field-row"><label>Espèces attendues</label><b class="mono">{{ fmt(session.especes_attendues) }}</b><span class="sub-note" style="margin-left:6px">fond compris</span></div>
      <div class="field-row" style="border-bottom:none"><label for="cpt">Espèces comptées</label><input id="cpt" v-model="comptees" type="number" min="0" step="0.5" required style="width:130px">
        <span v-if="comptees !== ''" class="sub-note" style="margin-left:8px">écart {{ fmt(Number(comptees) - session.especes_attendues) }}</span></div>
    </Modal>
    <Modal v-if="factureModal" title="Facture du ticket" :on-submit="facturer" submit-label="Éditer la facture" @close="factureModal = false">
      <p class="sub-note">La facture reprend le ticket, déjà payé : pas de seconde sortie de stock.</p>
      <div class="field-row" style="border-bottom:none"><label for="fc">Client facturé</label><select id="fc" v-model="factClient"><option v-for="c in clients" :key="c.id" :value="c.id">{{ c.nom }}</option></select></div>
    </Modal>
  </div>
</template>
