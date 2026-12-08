// Export addresses to suppress as CSV.
//   node --env-file=.env src/export-bounces.ts [--out exports/hard-bounces.csv] [--domain mg.grandvegas.eu]
// Default is hard bounces only (permanent + hard). Output contains personal data: keep it out of git and chat.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { createPool } from './db.ts';

const { values: a } = parseArgs({ options: { out: { type: 'string' }, domain: { type: 'string' } } });
const out = a.out ?? `exports/hard-bounces-${new Date().toISOString().slice(0, 10)}.csv`;
const pool = createPool();
const [rows]: any = await pool.query(
  `SELECT recipient, sending_domain, first_failed_at, last_failed_at, fail_events, last_smtp_code, last_reason
   FROM v_hard_bounces ${a.domain ? 'WHERE sending_domain = ?' : ''} ORDER BY last_failed_at DESC`,
  a.domain ? [a.domain] : []);
await pool.end();

const esc = (v: unknown) => {
  let s = v instanceof Date ? v.toISOString() : String(v ?? '');
  if (/^[=+\-@]/.test(s)) s = "'" + s; // neutralise spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const cols = ['recipient', 'sending_domain', 'first_failed_at', 'last_failed_at', 'fail_events', 'last_smtp_code', 'last_reason'];
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, [cols.join(','), ...rows.map((r: any) => cols.map((c) => esc(r[c])).join(','))].join('\n') + '\n');
console.log(`wrote ${rows.length} addresses to ${out}`);
