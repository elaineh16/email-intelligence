// Scheduled incremental reconciliation against the Mailgun Logs API (run hourly by PM2 cron_restart).
// Each run reads [last_checkpoint - OVERLAP, now - LAG], inserts only events we do not already have, and
// records a checkpoint. Events found here that are old enough for the webhook to have delivered them are
// reported as "missed by webhook". Safe to re-run at any time: inserts are idempotent.
import { createPool } from './db.ts';
import { log } from './log.ts';
import { fetchLogsPage } from './mailgun.ts';
import { normalize, toMysqlUtc, type EventRow, type MessageRow } from './normalize.ts';

const JOB = 'reconcile|hourly';
const OVERLAP_MS = 2 * 3600e3;          // re-read the last 2 h each run to catch delayed events
const LAG_MS = 2 * 60e3;                // Mailgun logs lag slightly; do not read right up to "now"
const MAX_LOOKBACK_MS = 4.5 * 86400e3;  // account retention is 5 days
const WEBHOOK_GRACE_MS = 20 * 60e3;     // a new event older than this should already have arrived by webhook
const ALERT_AFTER = 3;                  // consecutive failures before an ALERT line

const EV = ['event_key','message_id','event_type','recipient','recipient_domain','recipient_provider','sending_domain',
  'event_at','severity','smtp_code','bounce_type','smtp_message','mx_host','is_bot','client_ip','url','tags','payload'] as const;
const MSG = ['message_id','recipient','sender','subject','sending_domain','tags','first_seen_at'] as const;

const pool = createPool();
const now = Date.now();
const end = new Date(now - LAG_MS);
let exit = 0;

try {
  const [st]: any = await pool.query('SELECT * FROM mailgun_sync_state WHERE job_key = ?', [JOB]);
  let start: Date;
  if (st.length) {
    const we = st[0].window_end;
    const prevEnd = we instanceof Date ? we : new Date(we + 'Z');
    start = new Date(Math.max(prevEnd.getTime() - OVERLAP_MS, now - MAX_LOOKBACK_MS));
  } else {
    start = new Date(now - MAX_LOOKBACK_MS);
    await pool.query(
      `INSERT INTO mailgun_sync_state (job_key, job_type, window_start, window_end, status) VALUES (?, 'reconcile', ?, ?, 'running')`,
      [JOB, toMysqlUtc(start.toISOString()), toMysqlUtc(start.toISOString())]);
  }

  let fetched = 0, inserted = 0, missedByWebhook = 0, failed = 0, pages = 0;
  let token: string | null = null;
  for (;;) {
    const page = await fetchLogsPage({ start, end, token, limit: 100 });
    if (!page.items.length) break;
    pages++;
    const evs: EventRow[] = [], msgs: MessageRow[] = [];
    for (const item of page.items) {
      try { const { event, message } = normalize(item); evs.push(event); if (message) msgs.push(message); }
      catch (e) { failed++; log('warn', 'normalize failed', { id: String(item?.id).slice(0, 40), error: (e as Error).message }); }
    }
    fetched += page.items.length;

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      if (evs.length) {
        const [have]: any = await conn.query('SELECT event_key FROM mailgun_events WHERE event_key IN (?)', [evs.map((e) => e.event_key)]);
        const known = new Set(have.map((r: any) => r.event_key));
        const fresh = evs.filter((e) => !known.has(e.event_key));
        if (fresh.length) {
          const [r]: any = await conn.query(
            `INSERT INTO mailgun_events (${EV.join(',')}, source) VALUES ? ON DUPLICATE KEY UPDATE id = id`,
            [fresh.map((e) => [...EV.map((c) => (e as any)[c]), 'reconcile'])]);
          inserted += r.affectedRows;
          missedByWebhook += fresh.filter((e) => new Date(e.event_at + 'Z').getTime() < now - WEBHOOK_GRACE_MS).length;
        }
      }
      if (msgs.length) {
        await conn.query(
          `INSERT INTO mailgun_messages (${MSG.join(',')}) VALUES ? ON DUPLICATE KEY UPDATE
             first_seen_at = LEAST(first_seen_at, VALUES(first_seen_at)),
             sender = COALESCE(sender, VALUES(sender)), subject = COALESCE(subject, VALUES(subject))`,
          [msgs.map((m) => MSG.map((c) => (m as any)[c]))]);
      }
      await conn.commit();
    } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }

    token = page.next;
    if (!token) break;
  }

  // Webhook pipeline health, reported alongside the sync result.
  const [[wh]]: any = await pool.query(
    `SELECT SUM(status='failed' AND attempts >= 8) dead, SUM(status IN ('received','failed') AND attempts < 8 AND received_at < NOW(3) - INTERVAL 10 MINUTE) backlog
     FROM mailgun_webhook_receipts`);

  await pool.query(
    `UPDATE mailgun_sync_state SET window_start=?, window_end=?, status='completed', fetched=fetched+?, inserted=inserted+?,
       failed=failed+?, pages=pages+?, consecutive_failures=0, last_error=NULL, last_event_at=NOW(3) WHERE job_key=?`,
    [toMysqlUtc(start.toISOString()), toMysqlUtc(end.toISOString()), fetched, inserted, failed, pages, JOB]);

  log(missedByWebhook > 0 || Number(wh.dead) > 0 || Number(wh.backlog) > 0 ? 'warn' : 'info', 'reconcile completed', {
    from: start.toISOString(), to: end.toISOString(), pages, fetched, inserted, failed,
    missed_by_webhook: missedByWebhook, dead_receipts: Number(wh.dead ?? 0), worker_backlog: Number(wh.backlog ?? 0) });
} catch (e) {
  exit = 1;
  const msg = String((e as Error).message).slice(0, 500);
  const [r]: any = await pool.query(
    `UPDATE mailgun_sync_state SET status='failed', last_error=?, consecutive_failures=consecutive_failures+1 WHERE job_key=?`, [msg, JOB]);
  const [[row]]: any = await pool.query('SELECT consecutive_failures n FROM mailgun_sync_state WHERE job_key=?', [JOB]);
  log('error', row?.n >= ALERT_AFTER ? 'ALERT reconcile failing repeatedly' : 'reconcile failed', { consecutive_failures: row?.n, error: msg });
} finally {
  await pool.end();
  process.exitCode = exit;
}
