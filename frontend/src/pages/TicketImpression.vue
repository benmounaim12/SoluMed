<script setup>
// Ticket 80 mm, ouvert dans une petite fenêtre et imprimé aussitôt (imprimante thermique réglée en 80 mm, marges nulles).
import { ref, onMounted, nextTick } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../api.js';
import { fmt, MODES } from '../utils.js';
const route = useRoute();
const t = ref(null), soc = ref(null), erreur = ref('');
onMounted(async () => {
  try { [t.value, soc.value] = await Promise.all([api.get('/ventes/' + route.params.id), api.get('/parametres')]); await nextTick(); setTimeout(() => window.print(), 300); }
  catch (e) { erreur.value = e.message; }
});
const date = (ts) => new Date(ts).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const especes = () => t.value.reglements.filter((r) => r.mode === 'especes').reduce((s, r) => s + Number(r.montant), 0);
</script>
<template>
  <div v-if="erreur" style="padding:20px">{{ erreur }}</div>
  <div v-else-if="t && soc" class="ticket">
    <div class="c"><b style="font-size:15px">{{ soc.raison_sociale.toUpperCase() }}</b><div>{{ [soc.adresse, soc.ville].filter(Boolean).join(' · ') }}</div>
      <div v-if="soc.telephone">Tél. {{ soc.telephone }}</div><div v-if="soc.ice">ICE {{ soc.ice }}</div></div>
    <div class="sep row"><span>{{ t.numero }}</span><span>{{ date(t.valide_le) }}</span></div>
    <div>Caisse : {{ t.cree_par_tri || '' }} · {{ t.client_nom }}</div>
    <div class="sep">
      <div v-for="l in t.lignes" :key="l.id" style="margin-bottom:4px"><div>{{ l.designation }} {{ l.reference ? '· ' + l.reference : '' }}</div>
        <div class="row"><span>&nbsp;&nbsp;{{ l.quantite }} x {{ fmt(l.prix_unitaire_ht * (1 + l.taux_tva / 100)) }}{{ Number(l.remise_pct) ? ' -' + l.remise_pct + '%' : '' }}</span>
          <span>{{ fmt(l.total_ht * (1 + l.taux_tva / 100)) }}</span></div></div>
    </div>
    <div class="sep">
      <div class="row"><span>Total HT</span><span>{{ fmt(t.total_ht) }}</span></div>
      <div v-for="x in t.tva" :key="x.taux" class="row"><span>TVA {{ x.taux }} %</span><span>{{ fmt(x.tva) }}</span></div>
      <div class="row" style="font-size:16px;font-weight:700;margin-top:4px"><span>TOTAL TTC</span><span>{{ fmt(t.total_ttc) }}</span></div>
    </div>
    <div class="sep">
      <div v-for="r in t.reglements" :key="r.id" class="row"><span>{{ MODES[r.mode] }}</span><span>{{ fmt(r.montant) }}</span></div>
      <template v-if="t.montant_recu != null"><div class="row"><span>Reçu espèces</span><span>{{ fmt(t.montant_recu) }}</span></div>
        <div class="row"><span>Rendu</span><span>{{ fmt(t.montant_recu - especes()) }}</span></div></template>
    </div>
    <div class="sep c"><div>Merci de votre visite</div><div>{{ soc.pied_document || 'Échange sous 8 jours avec ce ticket' }}</div><div>Facture sur demande</div></div>
  </div>
</template>
<style scoped>
.ticket{width:72mm;margin:0 auto;padding:4mm 0;font-family:'JetBrains Mono',monospace;font-size:12px;color:#000;line-height:1.4;background:#fff}
.c{text-align:center}.row{display:flex;justify-content:space-between;gap:8px}
.sep{border-top:1px dashed #000;margin-top:8px;padding-top:6px}
</style>
<style>
@media print { @page { size: 80mm auto; margin: 0 } body { background: #fff !important } }
</style>
