import pg from 'pg';

const connectionString = String(process.env.PGRST_DB_URI || '').trim();

export const isDbConfigured = Boolean(connectionString);

function createPool() {
  if (!isDbConfigured) return null;

  const pool = new pg.Pool({
    connectionString,
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
  });

  // Idle clients can emit errors (for example when PostgreSQL restarts).
  // Without a listener Node treats it as an uncaught exception.
  pool.on('error', (err) => {
    console.error('Database pool error:', err && err.message ? err.message : err);
  });

  return pool;
}

export const db = createPool();
