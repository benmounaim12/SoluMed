import pg from 'pg';

// NUMERIC -> nombre ; DATE -> chaîne 'AAAA-MM-JJ' (pas de décalage de fuseau)
pg.types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));
pg.types.setTypeParser(20, (v) => (v === null ? null : parseInt(v, 10)));
pg.types.setTypeParser(1082, (v) => v);

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL || 'postgres://gestion:gestion@localhost:5432/gestion',
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 20000,   // laisse le temps à une base gratuite de se réveiller
});
// Une base qui se met en veille coupe les connexions inactives : on ne doit pas planter pour autant.
pool.on('error', (e) => console.error('Connexion inactive perdue :', e.message));

export const q = (text, params) => pool.query(text, params);

export async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const res = await fn(client);
    await client.query('COMMIT');
    return res;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
