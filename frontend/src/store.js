import { reactive } from 'vue';

export const state = reactive({
  ready: false,
  me: null,                       // { user, role, perms, societe }
  period: { preset: 'all', from: '', to: '' },
  dialog: null,                   // { message, label, info, resolve }
  sessionMsg: '',
  version: 0,                     // incrémenté après chaque modification pour recharger les pages
});

export const can = (module, action) => !!(state.me && state.me.perms[module] && state.me.perms[module].includes(action));
export const canAny = (pairs) => pairs.some(([m, a]) => can(m, a));
export const refresh = () => { state.version++; };

export function confirmDialog(message, label = 'Confirmer') {
  return new Promise((resolve) => { state.dialog = { message, label, info: false, resolve }; });
}
export function notify(message) {
  return new Promise((resolve) => { state.dialog = { message, label: 'OK', info: true, resolve }; });
}
