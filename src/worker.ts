// Turns stored webhook receipts into mailgun_events / mailgun_messages rows. Retries failures with backoff.
import { createPool } from './db.ts';
import { log } from './log.ts';
import { normalize } from './normalize.ts';
import { toLogItem } from './webhook.ts';

const BATCH = 50;
const MAX_ATTEMPTS = 8;
const POLL_MS = 2000;
const pool = createPool();
let stopping = false;

const EV = ['event_key','message_id','event_type','recipient','recipient_domain','recipient_provider','sending_domain',
  'event_at','severity','smtp_code','bounce_type','smtp_message','mx_host','is_bot','client_ip','url','tags','payload'] as const;
const MSG = ['message_id','recipient','sender','subject','sending_domain','tags','first_seen_at'] as const;

async function processBatch(): Promise<number> {
  const conn = await pool.getConnection();
  let done = 0;
  try {
    await conn.beginTransaction();
    const [rows]: any = await conn.query(
      `SELECT id, attempts, raw_payload FROM mailgun_webhook_receipts
       WHERE status IN ('received','failed') AND attempts < ? AND next_attempt_at <= NOW(3)
       ORDER BY id LIMIT ? FOR UPDATE SKIP LOCKED`, [MAX_ATTEMPTS, BATCH]);
    for (const r of rows) {
      try {
        const body = typeof r.raw_payload === 'string' ? JSON.parse(r.raw_payload) : r.raw_payload;
        const { event, message } = normalize(toLogItem(body['event-data']));
        await conn.query(
          `INSERT INTO mailgun_events (${EV.join(',')}, source) VALUES (?) ON DUPLICATE KEY UPDATE id = id`,
          [[...EV.map((c) => (event as any)[c]), 'webhook']]);
        if (message) {
          await conn.query(
            `INSERT INTO mailgun_messages (${MSG.join(',')}) VALUES (?) ON DUPLICATE KEY UPDATE
               first_seen_at = LEAST(first_seen_at, VALUES(first_seen_at)),
               sender = COALESCE(sender, VALUES(sender)), subject = COALESCE(subject, VALUES(subject))`,
            [MSG.map((c) => (message as any)[c])]);
        }
        await conn.query(
          `UPDATE mailgun_webhook_receipts SET status='processed', processed_at=NOW(3), event_key=?, last_error=NULL,
             attempts=attempts+1 WHERE id=?`, [event.event_key, r.id]);
        done++;
      } catch (e) {
        const attempts = r.attempts + 1;
        const delaySec = Math.min(3600, 30 * 2 ** r.attempts);
        await conn.query(
          `UPDATE mailgun_webhook_receipts SET status='failed', attempts=?, last_error=?,
             next_attempt_at = DATE_ADD(NOW(3), INTERVAL ? SECOND) WHERE id=?`,
          [attempts, String((e as Error).message).slice(0, 500), delaySec, r.id]);
        log(attempts >= MAX_ATTEMPTS ? 'error' : 'warn', 'receipt processing failed', { receipt: r.id, attempts,
          error: String((e as Error).message).slice(0, 200) });
      }
    }
    await conn.commit();
    return rows.length;
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

for (const s of ['SIGINT', 'SIGTERM'] as const) {
  process.on(s, () => { log('info', 'worker stopping', { signal: s }); stopping = true; setTimeout(async () => { await pool.end(); process.exit(0); }, 3000); });
}

log('info', 'worker started');
while (!stopping) {
  try {
    const n = await processBatch();
    if (n > 0) log('info', 'batch processed', { receipts: n });
    if (n >= BATCH) continue; // more waiting, no sleep
  } catch (e) {
    log('error', 'worker loop error', { error: String((e as Error).message).slice(0, 200) });
  }
  await new Promise((r) => setTimeout(r, POLL_MS));
}
