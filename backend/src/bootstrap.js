// Premier démarrage : crée le compte gérant (ADMIN_EMAIL / ADMIN_PASSWORD)
// ou charge des données de démonstration (SEED_DEMO=true). Ne fait rien si des utilisateurs existent déjà.
import { q } from './db.js';

export async function bootstrap(log = console.log) {
  const n = (await q('SELECT count(*)::int AS n FROM utilisateurs')).rows[0].n;
  if (n > 0) return;
  if (process.env.SEED_DEMO === 'true') {
    const { seedDemo } = await import('../scripts/seed-demo.js');
    await seedDemo({ historique: process.env.DEMO_HISTORIQUE !== 'false', catalogue: process.env.DEMO_CATALOGUE || 'solumed' });
    log('Données de démonstration chargées.');
    return;
  }
  const { ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NOM } = process.env;
  if (ADMIN_EMAIL && ADMIN_PASSWORD) {
    const { createAdmin } = await import('../scripts/create-admin.js');
    await createAdmin({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD, nom: ADMIN_NOM || 'Gérant' });
    log('Compte gérant créé :', ADMIN_EMAIL);
  } else {
    log('Aucun utilisateur : définis ADMIN_EMAIL et ADMIN_PASSWORD, puis redémarre.');
  }
}
