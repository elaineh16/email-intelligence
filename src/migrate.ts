// Applies migrations/*.sql in filename order, once each, tracked in schema_migrations.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';

const dir = fileURLToPath(new URL('../migrations/', import.meta.url));
import { dbConfig } from './db.ts';

const conn = await mysql.createConnection({ ...dbConfig(), multipleStatements: true });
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
