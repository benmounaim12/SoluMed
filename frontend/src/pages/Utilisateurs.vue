<script setup>
import { reactive, ref, computed, watch } from 'vue';
import Modal from '../components/Modal.vue';
import { api } from '../api.js';
import { state, can, confirmDialog, notify, refresh } from '../store.js';
import { useData } from '../composables.js';
import { MODULES, ACTIONS, actionPossible, setCatalogue } from '../utils.js';

const showUsers = computed(() => can('utilisateurs', 'voir')), showRoles = computed(() => can('roles', 'voir'));
const tab = ref(showUsers.value ? 'users' : 'roles'), modal = ref(null);
const { data: users, error: e1 } = useData(() => (showUsers.value ? api.get('/utilisateurs') : Promise.resolve([])));
const { data: rdata, error: e2 } = useData(() => api.get('/roles'));
const roles = computed(() => (rdata.value ? rdata.value.roles : []));
watch(rdata, (d) => { if (d) setCatalogue(d.catalogue); }, { immediate: true });
const roleSel = ref(null);
watch(roles, (l) => { if (l.length && !l.some((r) => r.id === roleSel.value)) roleSel.value = l[0].id; }, { immediate: true });
const role = computed(() => roles.value.find((r) => r.id === roleSel.value));
const locked = computed(() => !role.value || role.value.code === 'gerant' || !can('roles', 'modifier'));
const has = (m, a) => !!(role.value && role.value.perms[m] && role.value.perms[m].includes(a));
// Droits que l'utilisateur connecté ne possède pas lui-même : non attribuables
const mine = (m, a) => can(m, a);

// Édition locale de la matrice puis enregistrement du rôle
const draft = reactive({});
watch(role, (r) => { if (r) { Object.keys(draft).forEach((k) => delete draft[k]); for (const [m] of MODULES) draft[m] = [...(r.perms[m] || [])]; } }, { immediate: true });
const dirty = computed(() => role.value && MODULES.some(([m]) => JSON.stringify([...(draft[m] || [])].sort()) !== JSON.stringify([...(role.value.perms[m] || [])].sort())));
function toggle(m, a, on) {
  const set = new Set(draft[m]);
  if (on) { set.add(a); if (a !== 'voir' && m !== 'derogations') set.add('voir'); } else { set.delete(a); if (a === 'voir') set.clear(); }
  draft[m] = ACTIONS.map((x) => x[0]).filter((x) => set.has(x));
}
const setAll = (m, on) => { draft[m] = on ? ACTIONS.map((a) => a[0]).filter((a) => mine(m, a) && actionPossible(m, a)) : []; };
async function saveRole() {
  try { await api.put('/roles/' + role.value.id, { libelle: role.value.libelle, description: role.value.description, perms: draft }); refresh(); notify('Droits enregistrés.'); }
  catch (e) { notify(e.message); }
}
async function delRole(r) {
  if (!(await confirmDialog(`Supprimer le rôle « ${r.libelle} » ?`, 'Supprimer'))) return;
  try { await api.del('/roles/' + r.id); refresh(); } catch (e) { notify(e.message); }
}
async function toggleUser(u) {
  try { await api.put('/utilisateurs/' + u.id, { nom: u.nom, email: u.email, role_id: u.role_id, actif: !u.actif }); refresh(); } catch (e) { notify(e.message); }
}
async function delUser(u) {
  if (!(await confirmDialog(`Supprimer l'utilisateur « ${u.nom} » ? Cette action est définitive.`, 'Supprimer'))) return;
  try { await api.del('/utilisateurs/' + u.id); refresh(); } catch (e) { notify(e.message); }
}

// Fenêtre utilisateur
const uf = reactive({ id: null, nom: '', trigramme: '', email: '', mot_de_passe: '', role_id: '', actif: true });
function openUser(u) {
  Object.assign(uf, u ? { id: u.id, nom: u.nom, trigramme: u.trigramme || '', email: u.email, mot_de_passe: '', role_id: u.role_id, actif: u.actif }
                      : { id: null, nom: '', trigramme: '', email: '', mot_de_passe: '', role_id: roles.value.find((r) => r.code === 'commercial')?.id || roles.value[0]?.id, actif: true });
  modal.value = 'user';
}
async function saveUser() {
  if (!uf.nom.trim() || !uf.email.trim()) throw new Error('Indique le nom et l\'email.');
  const body = { nom: uf.nom, trigramme: uf.trigramme, email: uf.email, role_id: uf.role_id, actif: uf.actif !== false };
  if (uf.id) { if (uf.mot_de_passe) body.mot_de_passe = uf.mot_de_passe; await api.put('/utilisateurs/' + uf.id, body); }
  else { if (!uf.mot_de_passe) throw new Error('Définis un mot de passe initial (8 caractères minimum).'); body.mot_de_passe = uf.mot_de_passe; await api.post('/utilisateurs', body); }
  refresh();
}
// Fenêtre rôle
const rf = reactive({ libelle: '', description: '', copier_de: '' });
async function saveNewRole() {
  if (!rf.libelle.trim()) throw new Error('Indique le nom du rôle.');
  const r = await api.post('/roles', { libelle: rf.libelle, description: rf.description, copier_de: rf.copier_de || null });
  roleSel.value = r.id; tab.value = 'roles'; refresh();
}
</script>
<template>
  <div class="page active">
    <div class="page-head"><div><h1>Utilisateurs et rôles</h1><div class="sub">Chaque rôle est défini librement : droits par module et par action, vérifiés par le serveur.</div></div>
      <div><button v-if="tab === 'users' && can('utilisateurs', 'creer')" class="btn amber" @click="openUser()">+ Nouvel utilisateur</button>
        <button v-if="tab === 'roles' && can('roles', 'creer')" class="btn amber" @click="Object.assign(rf, { libelle: '', description: '', copier_de: '' }); modal = 'role'">+ Nouveau rôle</button></div></div>
    <div class="tabs-inline no-print">
      <div v-if="showUsers" :class="{ active: tab === 'users' }" @click="tab = 'users'">Utilisateurs</div>
      <div v-if="showRoles" :class="{ active: tab === 'roles' }" @click="tab = 'roles'">Rôles et droits</div></div>
    <div v-if="e1 || e2" class="inline-error">{{ e1 || e2 }}</div>

    <div v-if="tab === 'users'" class="card"><div class="tablewrap"><table>
      <thead><tr><th>Nom</th><th>Trigramme</th><th>Email</th><th>Rôle</th><th>Statut</th><th></th></tr></thead>
      <tbody>
        <tr v-for="u in users || []" :key="u.id">
          <td><b>{{ u.nom }}</b><span v-if="u.id === state.me.user.id" class="chip link" style="margin-left:6px">vous</span></td><td><span class="tri">{{ u.trigramme }}</span></td><td>{{ u.email }}</td><td>{{ u.role_libelle }}</td>
          <td><span class="pill" :class="u.actif ? 'done' : 'overdue'">{{ u.actif ? 'Actif' : 'Inactif' }}</span></td>
          <td class="actions">
            <template v-if="can('utilisateurs', 'modifier')"><button class="btn ghost small" @click="openUser(u)">Modifier</button><button class="btn ghost small" @click="toggleUser(u)">{{ u.actif ? 'Désactiver' : 'Activer' }}</button></template>
            <button v-if="can('utilisateurs', 'supprimer')" class="btn danger small" @click="delUser(u)">Supprimer</button></td></tr>
      </tbody></table></div></div>

    <div v-else-if="role" class="role-layout">
      <div class="card"><div v-for="r in roles" :key="r.id" class="role-item" :class="{ current: r.id === roleSel }" @click="roleSel = r.id">{{ r.libelle }}<small>{{ r.nb_utilisateurs }} utilisateur(s)</small></div></div>
      <div class="card"><div class="card-head"><h3>Droits — {{ role.libelle }}</h3>
        <div><button v-if="!locked && dirty" class="btn amber small" @click="saveRole">Enregistrer les droits</button>
          <button v-if="can('roles', 'supprimer') && role.code !== 'gerant'" class="btn danger small" style="margin-left:6px" @click="delRole(role)">Supprimer ce rôle</button></div></div>
        <div style="padding:10px 18px 0" class="sub-note">{{ role.description }}{{ role.code === 'gerant' ? ' — Accès total, non modifiable (évite de se verrouiller hors de l\'application).' : '' }}</div>
        <div class="tablewrap"><table class="perm-table">
          <thead><tr><th>Module</th><th v-for="a in ACTIONS" :key="a[0]">{{ a[1] }}</th><th></th></tr></thead>
          <tbody>
            <tr v-for="m in MODULES" :key="m[0]"><td>{{ m[1] }}</td>
              <td v-for="a in ACTIONS" :key="a[0]"><input v-if="actionPossible(m[0], a[0])" type="checkbox" :checked="(draft[m[0]] || []).includes(a[0])" :disabled="locked || !mine(m[0], a[0])" :title="!mine(m[0], a[0]) ? 'Tu ne possèdes pas ce droit' : ''" @change="toggle(m[0], a[0], $event.target.checked)"></td>
              <td><template v-if="!locked"><button class="link-btn" @click="setAll(m[0], true)">tout</button><button class="link-btn" @click="setAll(m[0], false)">aucun</button></template></td></tr>
          </tbody></table></div></div>
    </div>

    <Modal v-if="modal === 'user'" :title="uf.id ? 'Modifier l\'utilisateur' : 'Nouvel utilisateur'" :on-submit="saveUser" :submit-label="uf.id ? 'Enregistrer' : 'Créer l\'utilisateur'" @close="modal = null">
      <div class="field-row"><label>Nom complet</label><input v-model="uf.nom" required></div>
      <div class="field-row"><label>Trigramme (3 lettres)</label><input v-model="uf.trigramme" maxlength="3" style="text-transform:uppercase;width:90px" placeholder="auto"><span class="sub-note" style="margin-left:8px">Affiché à la place du nom (saisi par, journal, rapports). Vide = proposé automatiquement.</span></div>
      <div class="field-row"><label>Email</label><input type="email" v-model="uf.email" required></div>
      <div class="field-row"><label>{{ uf.id ? 'Nouveau mot de passe' : 'Mot de passe initial' }}</label><input type="password" v-model="uf.mot_de_passe" autocomplete="new-password" :placeholder="uf.id ? 'Laisser vide pour ne pas changer' : '8 caractères minimum'"></div>
      <div class="field-row"><label>Rôle</label><select v-model="uf.role_id"><option v-for="r in roles" :key="r.id" :value="r.id">{{ r.libelle }}</option></select></div>
    </Modal>
    <Modal v-if="modal === 'role'" title="Nouveau rôle" :on-submit="saveNewRole" submit-label="Créer le rôle" @close="modal = null">
      <div class="field-row"><label>Nom du rôle</label><input v-model="rf.libelle" placeholder="Ex : Vendeur comptoir senior" required></div>
      <div class="field-row"><label>Description</label><input v-model="rf.description"></div>
      <div class="field-row" style="border-bottom:none"><label>Copier les droits de</label><select v-model="rf.copier_de"><option value="">— Aucun droit au départ —</option><option v-for="r in roles" :key="r.id" :value="r.id">{{ r.libelle }}</option></select></div>
    </Modal>
  </div>
</template>
