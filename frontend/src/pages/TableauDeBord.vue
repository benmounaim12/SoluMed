<script setup>
import { reactive, computed, watch } from 'vue';
import { api, qs } from '../api.js';
import { can, refresh } from '../store.js';
import { useData } from '../composables.js';
import { fmt, qte, fdate, MODES } from '../utils.js';
const iso = (d) => d.toISOString().slice(0, 10);
const now = new Date();
const PRESETS = { jour: () => [iso(now), iso(now)], mois: () => [iso(now).slice(0, 8) + '01', iso(now)], annee: () => [iso(now).slice(0, 4) + '-01-01', iso(now)] };
const p = reactive({ preset: 'mois', du: PRESETS.mois()[0], au: PRESETS.mois()[1] });
const choisir = (k) => { p.preset = k; [p.du, p.au] = PRESETS[k](); };
const { data: tb, error } = useData(() => api.get('/tableau-de-bord' + qs({ du: p.du, au: p.au })));
watch(() => [p.du, p.au], refresh);
const MOIS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const barres = computed(() => { const m = tb.value?.mensuel || []; const max = Math.max(1, ...m.map((x) => Number(x.ca_ht)));
  return m.map((x, i) => ({ ...x, h: Math.round((Number(x.ca_ht) / max) * 160), l: MOIS[Number(x.mois.slice(5)) - 1], dernier: i === m.length - 1 })); });
const k = (n) => (Math.abs(n) >= 1000 ? Math.round(n / 1000) + ' k' : Math.round(n));
</script>
<template>
  <div class="page active">
    <div class="page-head">
      <div><h1>Tableau de bord</h1><div class="sub">Du {{ fdate(p.du) }} au {{ fdate(p.au) }} · chiffres HT, avoirs déduits.</div></div>
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
        <button v-for="(l, key) in { jour: 'Aujourd\'hui', mois: 'Ce mois', annee: 'Cette année' }" :key="key" class="btn small" :class="p.preset === key ? 'amber' : 'ghost'" @click="choisir(key)">{{ l }}</button>
        <input v-model="p.du" type="date" aria-label="Du" @change="p.preset = ''"><input v-model="p.au" type="date" aria-label="Au" @change="p.preset = ''">
      </div>
    </div>
    <div v-if="error" class="inline-error">{{ error }}</div>
    <template v-if="tb">
      <div class="kpi-row">
        <div class="kpi"><div class="label">Chiffre d'affaires HT</div><div class="value">{{ fmt(tb.ca_ht) }}</div><div class="sub-note">{{ tb.factures }} facture(s) · {{ tb.tickets }} ticket(s)</div>
          <div v-if="tb.par_activite" class="sub-note">Tout-venant {{ fmt(tb.par_activite.voyage) }} · Location {{ fmt(tb.par_activite.location) }} · Autres {{ fmt(tb.par_activite.magasin) }}</div></div>
        <div v-if="tb.marge != null" class="kpi"><div class="label">Marge brute</div><div class="value">{{ tb.taux_marge != null ? tb.taux_marge.toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' %' : '—' }}</div><div class="sub-note">{{ fmt(tb.marge) }} Dhs</div></div>
        <div class="kpi"><div class="label">Panier moyen comptoir</div><div class="value">{{ fmt(tb.panier_moyen) }}</div><div class="sub-note">TTC par ticket</div></div>
        <div class="kpi"><div class="label">Encours clients</div><div class="value">{{ fmt(tb.encours.total) }}</div><div class="sub-note" :style="{ color: tb.encours.echu > 0 ? 'var(--red)' : '' }">dont {{ fmt(tb.encours.echu) }} échus</div></div>
        <div v-if="tb.valeur_stock != null" class="kpi"><div class="label">Valeur du stock</div><div class="value">{{ fmt(tb.valeur_stock) }}</div><div class="sub-note">au coût moyen</div></div>
      </div>
      <div style="display:flex;gap:16px;flex-wrap:wrap">
        <div class="card" style="flex:2 1 520px;padding:16px 18px">
          <h3 style="margin:0 0 4px;font-size:15px">Chiffre d'affaires HT des 12 derniers mois</h3>
          <div role="img" :aria-label="'CA mensuel : ' + barres.map((b) => b.l + ' ' + Math.round(b.ca_ht)).join(', ')" style="display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:8px;align-items:end;height:210px;margin-top:12px">
            <div v-for="b in barres" :key="b.mois" style="display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:4px;height:100%">
              <span class="mono" style="font-size:10.5px;color:var(--ink-soft)">{{ Number(b.ca_ht) ? k(b.ca_ht) : '' }}</span>
              <div :style="{ height: Math.max(b.h, Number(b.ca_ht) ? 2 : 0) + 'px', background: b.dernier ? '#111111' : '#B8C1CC' }" style="width:100%;max-width:38px;border-radius:4px 4px 0 0"></div>
              <span style="font-size:11px;color:var(--ink-soft)">{{ b.l }}</span>
            </div>
          </div>
        </div>
        <div class="card" style="flex:1 1 300px;padding:16px 18px">
          <h3 style="margin:0 0 10px;font-size:15px">À traiter</h3>
          <div v-for="a in tb.alertes" :key="a.id" style="display:flex;gap:8px;align-items:center;margin-bottom:6px">
            <span class="pill" :class="a.stock <= 0 ? 'overdue' : 'pending'">{{ a.stock <= 0 ? 'Rupture' : 'Stock bas' }}</span><span class="mono">{{ a.reference }}</span><span class="sub-note">{{ qte(a.stock) }} / min {{ qte(a.stock_min) }}</span></div>
          <router-link v-for="e in tb.echues" :key="e.id" :to="'/ventes/' + e.id" style="display:flex;gap:8px;align-items:center;margin-bottom:6px;text-decoration:none;color:inherit">
            <span class="pill overdue">Échue</span><span>{{ e.client }} · {{ e.numero }}</span><b class="mono" style="margin-left:auto">{{ fmt(e.reste) }}</b></router-link>
          <div v-for="r in tb.portefeuille" :key="r.id" style="display:flex;gap:8px;align-items:center;margin-bottom:6px">
            <span class="pill muted">{{ MODES[r.mode] }}</span><span>{{ r.client }} · {{ r.echeance ? fdate(r.echeance) : 'à remettre' }}</span><b class="mono" style="margin-left:auto">{{ fmt(r.montant) }}</b></div>
          <p v-if="!tb.alertes.length && !tb.echues.length && !tb.portefeuille.length" class="sub-note">Rien à signaler.</p>
        </div>
      </div>
      <div class="card"><div class="card-head"><h3>Meilleures ventes de la période</h3></div><div class="tablewrap"><table>
        <thead><tr><th>Référence</th><th>Désignation</th><th class="num">Qté</th><th class="num">CA HT</th><th v-if="can('prix_achat', 'voir')" class="num">Marge</th></tr></thead>
        <tbody><tr v-for="t in tb.top" :key="t.reference"><td class="mono"><b>{{ t.reference }}</b></td><td>{{ t.designation }}</td><td class="num">{{ qte(t.quantite) }}</td><td class="num mono">{{ fmt(t.ca_ht) }}</td>
          <td v-if="can('prix_achat', 'voir')" class="num">{{ Number(t.ca_ht) ? Math.round((t.marge / t.ca_ht) * 100) + ' %' : '' }}</td></tr>
          <tr v-if="!tb.top.length"><td colspan="5" class="empty-state">Aucune vente sur la période.</td></tr></tbody>
      </table></div></div>
      <div v-if="tb.dormants?.length" class="card"><div class="card-head"><h3>Stock dormant (aucun mouvement depuis 6 mois)</h3></div><div class="tablewrap"><table>
        <thead><tr><th>Référence</th><th>Désignation</th><th class="num">Stock</th><th class="num">Valeur</th></tr></thead>
        <tbody><tr v-for="d in tb.dormants" :key="d.reference"><td class="mono">{{ d.reference }}</td><td>{{ d.designation }}</td><td class="num">{{ qte(d.stock) }}</td><td class="num mono">{{ fmt(d.valeur) }}</td></tr></tbody>
      </table></div></div>
    </template>
  </div>
</template>
