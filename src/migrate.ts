// Applies migrations/*.sql in filename order, once each, tracked in schema_migrations.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';

const dir = fileURLToPath(new URL('../migrations/', import.meta.url));
const { DB_HOST = '127.0.0.1', DB_PORT = '3306', DB_USER, DB_PASSWORD = '', DB_NAME } = process.env;
if (!DB_USER || !DB_NAME) throw new Error('DB_USER and DB_NAME must be set in .env');

const conn = await mysql.createConnection({
  host: DB_HOST, port: Number(DB_PORT), user: DB_USER, password: DB_PASSWORD, database: DB_NAME,
  multipleStatements: true, timezone: 'Z',
});
await conn.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
  name VARCHAR(190) PRIMARY KEY, applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3))`);
const [rows]: any = await conn.query('SELECT name FROM schema_migrations');
const done = new Set(rows.map((r: any) => r.name));
for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
  if (done.has(f)) { console.log('skip   ', f); continue; }
  await conn.query(readFileSync(dir + f, 'utf8')); // DDL auto-commits; one file = one unit
  await conn.query('INSERT INTO schema_migrations (name) VALUES (?)', [f]);
  console.log('applied', f);
}
await conn.end();
