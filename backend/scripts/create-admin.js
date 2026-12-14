// Crée (ou réinitialise) le compte gérant.
// Usage : ADMIN_EMAIL=... ADMIN_PASSWORD=... ADMIN_NOM="..." npm run create-admin
import { fileURLToPath } from 'node:url';
import { pool } from '../src/db.js';
import { hash, checkPassword } from '../src/auth.js';
import { migrate } from './migrate.js';

export async function createAdmin({ email, password, nom }) {
  const err = checkPassword(password); if (err) throw new Error(err);
  const role = (await pool.query(`SELECT id FROM roles WHERE code = 'gerant'`)).rows[0];
  const u = (await pool.query(
    `INSERT INTO utilisateurs (nom, email, mot_de_passe, role_id) VALUES ($1,$2,$3,$4)
     ON CONFLICT (email) DO UPDATE SET mot_de_passe = EXCLUDED.mot_de_passe, role_id = EXCLUDED.role_id, actif = TRUE RETURNING id`,
    [nom, email.toLowerCase(), await hash(password), role.id])).rows[0];
  return u.id;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NOM } = process.env;
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD) { console.error('Définis ADMIN_EMAIL et ADMIN_PASSWORD.'); process.exit(1); }
  migrate(() => {}).then(() => createAdmin({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD, nom: ADMIN_NOM || 'Gérant' }))
    .then(() => { console.log('Compte gérant prêt :', ADMIN_EMAIL); return pool.end(); })
    .catch((e) => { console.error(e.message); process.exit(1); });
}
