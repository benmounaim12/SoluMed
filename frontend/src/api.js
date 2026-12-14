import { state } from './store.js';

async function call(method, url, body) {
  let res;
  try {
    res = await fetch('/api' + url, {
      method, credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error('Connexion au serveur impossible. Vérifie ta connexion internet.');
  }
  let data = null;
  try { data = await res.json(); } catch { /* corps vide */ }
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/auth/login')) { if (state.me) state.sessionMsg = 'Ta session a expiré. Reconnecte-toi pour continuer.'; state.me = null; }
    const err = new Error((data && data.error) || 'Une erreur est survenue.');
    err.status = res.status;
    throw err;
  }
  return data;
}

export const api = {
  get: (u) => call('GET', u),
  post: (u, b) => call('POST', u, b ?? {}),
  put: (u, b) => call('PUT', u, b ?? {}),
  del: (u) => call('DELETE', u),
};


export const qs = (o) => {
  const p = Object.entries(o).filter(([, v]) => v !== '' && v != null && v !== false);
  return p.length ? '?' + p.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&') : '';
};
