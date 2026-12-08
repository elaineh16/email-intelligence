// Runs every 10 min (PM2 cron). Checks the pipeline and sends a Telegram alert when something needs a human.
// Problems are keyed by code; an alert is sent when the set changes (including "all clear"), and a reminder every 6 h.
import { execFile } from 'node:child_process';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createPool } from './db.ts';
import { decide, sendAlert } from './alert.ts';
import { log } from './log.ts';

const STATE_FILE = process.env.WATCHDOG_STATE_FILE ?? 'logs/watchdog-state.json';
const BACKUP_DIR = process.env.BACKUP_DIR ?? '/var/backups/email-intelligence';
const PORT = Number(process.env.PORT ?? 3020);
const SYNC_STALE_MIN = 150, BACKUP_STALE_H = 30, OFFSITE_STALE_H = 72, BACKLOG_MIN = 10;

const problems = new Map<string, string>();
const now = Date.now();

// 1. Database-backed checks: hourly sync, webhook receipts (a stuck or dead worker shows up here).
const pool = createPool();
try {
  const [rows]: any = await pool.query(
    `SELECT status, consecutive_failures, TIMESTAMPDIFF(MINUTE, updated_at, UTC_TIMESTAMP(3)) age_min, LEFT(last_error, 120) err
     FROM mailgun_sync_state WHERE job_key = 'reconcile|hourly'`);
  const s = rows[0];
  if (!s) problems.set('sync_missing', 'Hourly Mailgun sync has never run.');
  else {
    if (s.age_min > SYNC_STALE_MIN) problems.set('sync_stale', `Hourly Mailgun sync last ran ${s.age_min} min ago (expected hourly).`);
    if (s.consecutive_failures >= 3) problems.set('sync_failing', `Hourly Mailgun sync failed ${s.consecutive_failures} times in a row. Last error: ${s.err ?? 'n/a'}`);
  }
  const [[w]]: any = await pool.query(
    `SELECT SUM(status='failed' AND attempts >= 8) dead,
            SUM(status IN ('received','failed') AND attempts < 8 AND received_at < UTC_TIMESTAMP(3) - INTERVAL ${BACKLOG_MIN} MINUTE) backlog
     FROM mailgun_webhook_receipts`);
  if (Number(w.dead) > 0) problems.set('dead_receipts', `${w.dead} webhook receipt(s) failed processing 8 times and were given up on.`);
  if (Number(w.backlog) > 0) problems.set('worker_backlog', `${w.backlog} webhook receipt(s) unprocessed for over ${BACKLOG_MIN} min (worker down or stuck).`);
} catch (e) {
  problems.set('db_unavailable', `Database check failed: ${String((e as Error).message).slice(0, 100)}`);
} finally { await pool.end(); }

// 2. Receiver answering locally.
try {
  const r = await fetch(`http://127.0.0.1:${PORT}/healthz`, { signal: AbortSignal.timeout(5000) });
  if (!r.ok) problems.set('receiver_unhealthy', `Webhook receiver health check returned ${r.status}.`);
} catch { problems.set('receiver_down', 'Webhook receiver is not answering on its local port.'); }

// 3. PM2 process state for the long-running apps.
await new Promise<void>((resolve) => {
  execFile('pm2', ['jlist'], { timeout: 15_000, maxBuffer: 20 * 1024 * 1024 }, (err, out) => {
    try {
      if (err) throw err;
      const list = JSON.parse(out.slice(out.indexOf('[')));
      for (const name of ['mail-api-receiver', 'mail-api-worker']) {
        const p = list.find((x: any) => x.name === name);
        if (!p || p.pm2_env?.status !== 'online') problems.set(`pm2_${name}`, `PM2 process ${name} is ${p?.pm2_env?.status ?? 'missing'}.`);
      }
    } catch { log('warn', 'pm2 status check skipped'); }
    resolve();
  });
});

// 4. Backups: a fresh encrypted dump on the server, and a recent off-server pull.
try {
  const files = readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.sql.gz.gpg'));
  const newest = Math.max(0, ...files.map((f) => statSync(`${BACKUP_DIR}/${f}`).mtimeMs));
  if (!files.length || now - newest > BACKUP_STALE_H * 3600e3)
    problems.set('backup_stale', `No new database backup in the last ${BACKUP_STALE_H} h.`);
  let lastPull = 0;
  try { lastPull = statSync(`${BACKUP_DIR}/.last_pull`).mtimeMs; } catch { /* never pulled */ }
  if (files.length && now - lastPull > OFFSITE_STALE_H * 3600e3)
    problems.set('offsite_stale', `Backups have not been copied off the server for over ${OFFSITE_STALE_H} h (is the backup PC on?).`);
} catch { problems.set('backup_stale', 'Backup directory is unreadable.'); }

// 5. Decide and notify.
let state = { codes: [] as string[], sentAt: 0 };
try { state = JSON.parse(readFileSync(STATE_FILE, 'utf8')); } catch { /* first run */ }
const current = [...problems.keys()];
const action = decide(state.codes, current, state.sentAt, now);
if (action !== 'none') {
  const resolved = state.codes.filter((c) => !current.includes(c));
  const lines = current.length
    ? [`email-intelligence (staging): ${current.length} problem(s)`, ...[...problems.values()].map((m) => `- ${m}`)]
    : ['email-intelligence (staging): all clear'];
  if (resolved.length && current.length) lines.push(`Resolved: ${resolved.join(', ')}`);
  if (action === 'remind') lines.push('(reminder, still unresolved)');
  const delivered = await sendAlert(lines.join('\n'));
  if (delivered) writeFileSync(STATE_FILE, JSON.stringify({ codes: current, sentAt: now }));
  log(current.length ? 'warn' : 'info', delivered ? 'watchdog notified' : 'watchdog alert NOT delivered', { action, problems: current });
} else log('info', 'watchdog ok', { problems: current });
