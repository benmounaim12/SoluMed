<script setup>
import { ref } from 'vue';
import { api } from '../api.js';
import { state } from '../store.js';
import { brand } from '../brand.js';
import BrandMark from './BrandMark.vue';
import Icone from './Icone.vue';
const email = ref(''), pw = ref(''), error = ref(''), busy = ref(false);
async function submit() {
  error.value = ''; busy.value = true;
  try { const me = await api.post('/auth/login', { email: email.value, mot_de_passe: pw.value }); state.sessionMsg = ''; state.me = me; }
  catch (e) { error.value = e.message; } finally { busy.value = false; }
}
</script>
<template>
  <div class="cx">
    <section class="cx-gauche">
      <div class="cx-marque"><BrandMark :height="56" /><span>{{ brand.nom.toUpperCase() }}<small>{{ brand.sous }}</small></span></div>
      <h1>Engins BTP<br>et tout-venant</h1>
      <ul>
        <li><span class="cx-ic"><Icone nom="voyages" :taille="18" /></span>Voyages de tout-venant : bons de livraison et facture du mois</li>
        <li><span class="cx-ic"><Icone nom="locations" :taille="18" /></span>Parc d'engins, contrats de location et cautions</li>
        <li><span class="cx-ic"><Icone nom="banque" :taille="18" /></span>Encaissements, banque et marges à jour</li>
      </ul>
    </section>
    <section class="cx-droite">
      <form class="cx-form" @submit.prevent="submit">
        <h2>Connexion</h2>
        <p>{{ brand.accroche }}</p>
        <label for="em">Email</label><input id="em" v-model="email" type="email" autocomplete="username" required autofocus>
        <label for="pw">Mot de passe</label><input id="pw" v-model="pw" type="password" autocomplete="current-password" required>
        <div v-if="state.sessionMsg && !error" class="info-box warn" style="margin:10px 0">{{ state.sessionMsg }}</div>
        <div class="login-error" role="alert">{{ error }}</div>
        <button class="btn amber" :disabled="busy">{{ busy ? 'Connexion…' : 'Se connecter' }}</button>
      </form>
    </section>
  </div>
</template>
<style scoped>
.cx{min-height:100vh;display:flex;flex-wrap:wrap;background:#F4F3EF;}
.cx-gauche{border-right:10px solid transparent;border-image:repeating-linear-gradient(-45deg,#FFC20E 0 14px,#111 14px 28px) 10;}
.cx-gauche{flex:1 1 420px;display:flex;flex-direction:column;justify-content:center;gap:28px;padding:56px 7vw;color:#fff;
  background:radial-gradient(700px 380px at 90% 0%,rgba(255,194,14,.28),transparent 60%),
    linear-gradient(rgba(255,255,255,.04) 1px,transparent 1px) 0 0/28px 28px,linear-gradient(90deg,rgba(255,255,255,.04) 1px,transparent 1px) 0 0/28px 28px,
    linear-gradient(135deg,#1C1C1C,#0B0B0B);}
.cx-marque{display:flex;align-items:center;gap:14px;font-family:'Barlow Condensed',sans-serif;font-weight:800;font-size:32px;letter-spacing:.03em;line-height:.95;}
.cx-marque small{display:block;font-family:'Barlow',sans-serif;font-size:11.5px;font-weight:600;letter-spacing:.18em;color:#FFC20E;margin-top:5px;text-transform:uppercase;}
.cx h1{margin:0;font-family:'Barlow Condensed',sans-serif;font-weight:800;font-size:clamp(40px,5vw,64px);line-height:.95;text-transform:uppercase;color:#fff;}
.cx ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:12px;font-size:16px;color:#DDE3EA;}
.cx li{display:flex;align-items:center;gap:12px;}
.cx-ic{width:36px;height:36px;border-radius:10px;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.14);display:inline-flex;align-items:center;justify-content:center;color:#FFC20E;}
.cx-droite{flex:1 1 380px;display:flex;align-items:center;justify-content:center;padding:40px 24px;}
.cx-form{width:100%;max-width:400px;background:#fff;border:2px solid #DCE1E8;border-radius:18px;padding:32px;box-shadow:0 4px 0 #DCE1E8;}
.cx-form h2{margin:0 0 6px;font-family:'Barlow Condensed',sans-serif;font-size:30px;font-weight:800;text-transform:uppercase;}
.cx-form p{margin:0 0 18px;color:#566070;font-size:14px;}
.cx-form label{display:block;font-size:13px;font-weight:600;color:#3B4452;margin:12px 0 6px;}
.cx-form input{width:100%;box-sizing:border-box;padding:13px 14px;font-size:16px;border:2px solid #DCE1E8;border-radius:10px;background:#F7F8FA;font-family:inherit;}
.cx-form input:focus{outline:none;border-color:#161B22;background:#fff;}
.cx-form .btn{width:100%;justify-content:center;margin-top:16px;padding:14px;font-size:16px;}
.login-error{color:#B42318;font-size:13px;min-height:18px;margin-top:8px;}
</style>
