import pg from 'pg';

const { Pool } = pg;

export interface PostgresConfigStatus {
  configured: boolean;
  hostSet: boolean;
  userSet: boolean;
  passwordSet: boolean;
  database: string;
  port: number;
  sslEnabled: boolean;
}

export function getPostgresConfigStatus(): PostgresConfigStatus {
  const host = (process.env.PGHOST || '').trim();
  const user = (process.env.PGUSER || '').trim();
  const password = process.env.PGPASSWORD || '';
  const database = (process.env.PGDATABASE || 'lifesync').trim();
  const port = Number(process.env.PGPORT || 5432);
  const sslMode = (process.env.PGSSLMODE || '').trim().toLowerCase();
  const sslEnabled = sslMode === 'require' || sslMode === 'verify-full' || sslMode === 'verify-ca';

  return {
    configured: Boolean(host && user && password && database),
    hostSet: Boolean(host),
    userSet: Boolean(user),
    passwordSet: Boolean(password),
    database,
    port: Number.isFinite(port) && port > 0 ? port : 5432,
    sslEnabled,
  };
}

let cachedPool: pg.Pool | null = null;

/**
 * Returns a lazy singleton pg.Pool configured exclusively via discrete env vars.
 * Never logs or exposes credentials, and does not run startup connect probes.
 */
export function getPostgresPool(): pg.Pool {
  if (cachedPool) return cachedPool;

  const status = getPostgresConfigStatus();
  if (!status.configured) {
    throw new Error(
      'PostgreSQL is not configured. Set PGHOST, PGPORT, PGDATABASE=lifesync, PGUSER, and PGPASSWORD in the server environment.',
    );
  }

  cachedPool = new Pool({
    host: process.env.PGHOST!.trim(),
    port: status.port,
    database: status.database,
    user: process.env.PGUSER!.trim(),
    password: process.env.PGPASSWORD!,
    ssl: status.sslEnabled ? { rejectUnauthorized: true } : false,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 8_000,
  });

  cachedPool.on('error', (err) => {
    console.error('[PostgreSQL Pool Error]', err.message);
  });

  return cachedPool;
}

/**
 * Runs a callback inside a PostgreSQL transaction (BEGIN ... COMMIT / ROLLBACK).
 */
export async function withPgTransaction<T>(
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const pool = getPostgresPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function closePostgresPool(): Promise<void> {
  if (cachedPool) {
    const p = cachedPool;
    cachedPool = null;
    await p.end();
  }
}
