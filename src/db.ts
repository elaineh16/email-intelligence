import mysql from 'mysql2/promise';

// Accepts DATABASE_URL (mysql://user:pass@host:port/db) or DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME.
export function dbConfig() {
  let host: string, port: number, user: string, password: string, database: string;
  if (process.env.DATABASE_URL) {
    const u = new URL(process.env.DATABASE_URL);
    host = u.hostname; port = Number(u.port || 3306);
    user = decodeURIComponent(u.username); password = decodeURIComponent(u.password);
    database = u.pathname.slice(1);
  } else {
    ({ DB_HOST: host = '127.0.0.1', DB_USER: user = '', DB_PASSWORD: password = '', DB_NAME: database = '' } = process.env as any);
    port = Number(process.env.DB_PORT ?? 3306);
  }
  if (!user || !database) throw new Error('Set DATABASE_URL (or DB_USER and DB_NAME) in .env');
  return {
    host, port, user, password, database,
    timezone: 'Z', // all values are UTC
    charset: 'utf8mb4',
    // caching_sha2 over a non-TLS loopback connection needs this; only allowed for loopback hosts.
    allowPublicKeyRetrieval: ['localhost', '127.0.0.1', '::1'].includes(host),
  };
}

export function createPool() {
  const pool = mysql.createPool({
    ...dbConfig(),
    connectionLimit: 4,
    // Without FOUND_ROWS, ON DUPLICATE KEY UPDATE id=id reports 0 affected rows for
    // duplicates, so affectedRows is exactly the number of newly inserted rows.
    flags: ['-FOUND_ROWS'],
  });
  // Keep DEFAULT CURRENT_TIMESTAMP and NOW() in UTC regardless of the server's time zone.
  pool.on('connection', (c: any) => c.query("SET time_zone = '+00:00'"));
  return pool;
}
