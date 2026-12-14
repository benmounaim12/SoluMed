import { ref, watch, computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { state } from './store.js';

// Charge des données et les recharge quand le périmètre, la période ou une donnée change.
export function useData(fetcher, { usePeriod = false } = {}) {
  const data = ref(null), loading = ref(true), error = ref('');
  let n = 0;
  async function load() {
    const mine = ++n;
    error.value = '';
    try { const d = await fetcher(); if (mine === n) data.value = d; }
    catch (e) { if (mine === n) error.value = e.message; }
    finally { if (mine === n) loading.value = false; }
  }
  const sources = [() => state.version];
  if (usePeriod) sources.push(() => state.period.from, () => state.period.to);
  watch(sources, load, { immediate: true });
  return { data, loading, error, load };
}

// Paramètre d'adresse (ex. ?projet=ID) lu et modifié comme une variable : permet les liens entre pages et le bouton « retour » du navigateur.
export function useQueryParam(name) {
  const route = useRoute(), router = useRouter();
  return computed({
    get: () => (route.query[name] ? String(route.query[name]) : null),
    set: (v) => { const query = { ...route.query }; if (v) query[name] = v; else delete query[name]; router.push({ query }); },
  });
}
