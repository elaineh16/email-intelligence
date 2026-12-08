// Daily encrypted logical backup: mysqldump -> gzip -> gpg (public key; the private key is NOT on this server).
// Output: BACKUP_DIR/email_intelligence-<UTC stamp>.sql.gz.gpg + .sha256 + .meta.json. Keeps 14 days on the server.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { createGzip } from 'node:zlib';
import { createPool, dbConfig } from './db.ts';
import { sendAlert } from './alert.ts';
import { log } from './log.ts';

const DIR = process.env.BACKUP_DIR ?? '/var/backups/email-intelligence';
const RECIPIENT = process.env.BACKUP_GPG_RECIPIENT ?? '';
const KEEP_DAYS = 14;
const TABLES = ['mailgun_events', 'mailgun_messages', 'mailgun_webhook_receipts'];

async function counts() {
  const pool = createPool();
  try {
    const out: Record<string, number> = {};
    for (const t of TABLES) { const [[r]]: any = await pool.query(`SELECT COUNT(*) n FROM ${t}`); out[t] = Number(r.n); }
    return out;
  } finally { await pool.end(); }
}

async function run() {
  if (!RECIPIENT) throw new Error('BACKUP_GPG_RECIPIENT is not set');
  const c = dbConfig();
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
  const base = `${DIR}/email_intelligence-${stamp}`;
  const partial = `${base}.sql.gz.gpg.partial`;
  const before = await counts();

  const dump = spawn('mysqldump', ['--no-defaults', `-h${c.host}`, `-P${c.port}`, `-u${c.user}`, '--single-transaction',
    '--routines', '--triggers', '--no-tablespaces', '--set-gtid-purged=OFF', '--default-character-set=utf8mb4', c.database],
    { env: { ...process.env, MYSQL_PWD: c.password }, stdio: ['ignore', 'pipe', 'pipe'] });
  const gpg = spawn('gpg', ['--batch', '--yes', '--trust-model', 'always', '--recipient', RECIPIENT, '--encrypt'],
    { stdio: ['pipe', 'pipe', 'pipe'] });
  let dumpErr = '', gpgErr = '';
  dump.stderr.on('data', (d) => (dumpErr += d)); gpg.stderr.on('data', (d) => (gpgErr += d));
  const file = createWriteStream(partial, { mode: 0o640 });
  dump.stdout.pipe(createGzip()).pipe(gpg.stdin);
  gpg.stdout.pipe(file);
  const [[dumpCode], [gpgCode]] = await Promise.all([once(dump, 'close'), once(gpg, 'close'), once(file, 'close')]);
  if (dumpCode !== 0) throw new Error(`mysqldump exited ${dumpCode}: ${dumpErr.slice(0, 200)}`);
  if (gpgCode !== 0) throw new Error(`gpg exited ${gpgCode}: ${gpgErr.slice(0, 200)}`);
  const size = statSync(partial).size;
  if (size < 1024) throw new Error(`backup suspiciously small (${size} bytes)`);

  const after = await counts();
  const final = `${base}.sql.gz.gpg`;
  renameSync(partial, final);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(final)) hash.update(chunk);
  const sha = hash.digest('hex');
  writeFileSync(`${final}.sha256`, `${sha}  ${final.split('/').pop()}\n`, { mode: 0o640 });
  writeFileSync(`${base}.meta.json`, JSON.stringify({ created: new Date().toISOString(), bytes: size, sha256: sha, rows_before: before, rows_after: after }), { mode: 0o640 });

  let pruned = 0;
  for (const f of readdirSync(DIR)) {
    if (!f.startsWith('email_intelligence-')) continue;
    if (Date.now() - statSync(`${DIR}/${f}`).mtimeMs > KEEP_DAYS * 86400e3) { unlinkSync(`${DIR}/${f}`); pruned++; }
  }
  log('info', 'backup completed', { file: final.split('/').pop(), bytes: size, rows: after, pruned });
}

try { await run(); }
catch (e) {
  for (const f of readdirSync(DIR)) if (f.endsWith('.partial')) { try { unlinkSync(`${DIR}/${f}`); } catch { /* ignore */ } }
  log('error', 'backup failed', { error: String((e as Error).message).slice(0, 300) });
  await sendAlert(`email-intelligence (staging): database backup FAILED: ${String((e as Error).message).slice(0, 200)}`);
  process.exitCode = 1;
}
