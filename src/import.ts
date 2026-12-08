// Historical importer.
//   node --env-file=.env src/import.ts --start 2026-12-03T00:00:00Z --end 2026-12-04T00:00:00Z \
//        [--domain mg.example.com] [--events delivered,failed] [--dry-run] [--max-pages N] [--force]
// --dry-run: pages through the API and counts, with no database. --max-pages simulates an interruption.
import { parseArgs } from 'node:util';
import { fetchLogsPage, MailgunError } from './mailgun.ts';
import { normalize, toMysqlUtc, type EventRow, type MessageRow } from './normalize.ts';

const { values: a } = parseArgs({
  options: {
    start: { type: 'string' }, end: { type: 'string' }, domain: { type: 'string' },
    events: { type: 'string' }, 'dry-run': { type: 'boolean' }, 'max-pages': { type: 'string' },
    force: { type: 'boolean' }, limit: { type: 'string' },
  },
});
if (!a.start || !a.end) throw new Error('--start and --end (ISO, UTC) are required');
const start = new Date(a.start), end = new Date(a.end);
if (!(start < end)) throw new Error('--start must be before --end');
const events = a.events?.split(',').map((s) => s.trim()).filter(Boolean);
const limit = a.limit ? Number(a.limit) : 100;
const maxPages = a['max-pages'] ? Number(a['max-pages']) : Infinity;

const jobKey = ['import', a.domain ?? '*', events?.join('+') ?? '*', start.toISOString(), end.toISOString()].join('|');
const counters = { pages: 0, fetched: 0, inserted: 0, duplicates: 0, failed: 0 };

const EV_COLS = ['event_key','message_id','event_type','recipient','recipient_domain','recipient_provider','sending_domain',
  'event_at','severity','smtp_code','bounce_type','smtp_message','mx_host','is_bot','client_ip','url','tags','payload'] as const;
const MSG_COLS = ['message_id','recipient','sender','subject','sending_domain','tags','first_seen_at'] as const;

let pool: any = null;
let state: any = { cursor_token: null, last_event_at: null, status: 'running' };

if (!a['dry-run']) {
  const { createPool } = await import('./db.ts');
  pool = createPool();
  const [rows]: any = await pool.query('SELECT * FROM mailgun_sync_state WHERE job_key = ?', [jobKey]);
  if (rows.length) {
    state = rows[0];
    if (state.status === 'completed' && !a.force) {
      console.log(`job already completed (fetched ${state.fetched}, inserted ${state.inserted}); use --force to re-run`);
      await pool.end(); process.exit(0);
    }
    Object.assign(counters, { pages: state.pages, fetched: Number(state.fetched), inserted: Number(state.inserted),
      duplicates: Number(state.duplicates), failed: Number(state.failed) });
    console.log(`resuming job at page ${state.pages}`);
  } else {
    await pool.query(
      `INSERT INTO mailgun_sync_state (job_key, job_type, domain, event_filter, window_start, window_end)
       VALUES (?, 'import', ?, ?, ?, ?)`,
      [jobKey, a.domain ?? null, events?.join(',') ?? null, toMysqlUtc(start.toISOString()), toMysqlUtc(end.toISOString())]);
  }
}

const seen = new Set<string>(); // dry-run only: proves no duplicate ids come back across pages
let dupWithinRun = 0;
let token: string | null = state.cursor_token ?? null;
let winStart = start;
let total: number | null = null;

async function savePage(evs: EventRow[], msgs: MessageRow[], next: string | null, lastAt: string | null, failed: number) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    let inserted = 0;
    if (evs.length) {
      const [r]: any = await conn.query(
        `INSERT INTO mailgun_events (${EV_COLS.join(',')}, source) VALUES ? ON DUPLICATE KEY UPDATE id = id`,
        [evs.map((e) => [...EV_COLS.map((c) => e[c]), 'import'])]);
      inserted = r.affectedRows;
    }
    if (msgs.length) {
      await conn.query(
        `INSERT INTO mailgun_messages (${MSG_COLS.join(',')}) VALUES ? ON DUPLICATE KEY UPDATE
           first_seen_at = LEAST(first_seen_at, VALUES(first_seen_at)),
           sender = COALESCE(sender, VALUES(sender)), subject = COALESCE(subject, VALUES(subject))`,
        [msgs.map((m) => MSG_COLS.map((c) => m[c]))]);
    }
    counters.pages++; counters.fetched += evs.length + failed; counters.inserted += inserted;
    counters.duplicates += evs.length - inserted; counters.failed += failed;
    await conn.query(
      `UPDATE mailgun_sync_state SET cursor_token=?, last_event_at=COALESCE(?, last_event_at), pages=?, fetched=?,
         inserted=?, duplicates=?, failed=?, consecutive_failures=0, last_error=NULL, status='running' WHERE job_key=?`,
      [next, lastAt, counters.pages, counters.fetched, counters.inserted, counters.duplicates, counters.failed, jobKey]);
    await conn.commit();
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
}

try {
  for (let n = 0; n < maxPages; n++) {
    let page;
    try {
      page = await fetchLogsPage({ start: winStart, end, events, domain: a.domain, token, limit });
    } catch (e) {
      // A stale/invalid cursor: restart the window from the last stored event time. Dedupe makes the overlap safe.
      if (token && e instanceof MailgunError && e.status === 400 && state.last_event_at) {
        console.warn('cursor rejected; restarting from last checkpoint');
        winStart = new Date(new Date(state.last_event_at + 'Z').getTime());
        token = null;
        continue;
      }
      throw e;
    }
    if (total === null) { total = page.total; if (total !== null) console.log(`API reports total ${total} for this window`); }
    if (!page.items.length) { token = null; break; }

    const evs: EventRow[] = [], msgs: MessageRow[] = [];
    let failed = 0, lastAt: string | null = null;
    for (const item of page.items) {
      try {
        const { event, message } = normalize(item);
        if (a['dry-run']) { if (seen.has(event.event_key)) dupWithinRun++; seen.add(event.event_key); }
        evs.push(event); if (message) msgs.push(message); lastAt = event.event_at;
      } catch (e) { failed++; console.error('normalize failed for', item?.id, (e as Error).message); }
    }
    if (a['dry-run']) {
      counters.pages++; counters.fetched += page.items.length; counters.failed += failed;
    } else {
      await savePage(evs, msgs, page.next, lastAt, failed);
      state.last_event_at = lastAt ?? state.last_event_at;
    }
    token = page.next;
    if (counters.pages % 10 === 0) console.log(JSON.stringify(counters));
    if (!token) break;
  }
  const finished = token === null;
  if (pool) {
    await pool.query(`UPDATE mailgun_sync_state SET status=? WHERE job_key=?`, [finished ? 'completed' : 'running', jobKey]);
  }
  console.log(finished ? 'DONE' : 'STOPPED (max-pages reached; resumable)', JSON.stringify(counters),
    a['dry-run'] ? `unique=${seen.size} dupWithinRun=${dupWithinRun}` : '');
} catch (e) {
  if (pool) {
    await pool.query(
      `UPDATE mailgun_sync_state SET status='failed', last_error=?, consecutive_failures=consecutive_failures+1 WHERE job_key=?`,
      [String((e as Error).message).slice(0, 1000), jobKey]);
  }
  console.error('FAILED', (e as Error).message, JSON.stringify(counters));
  process.exitCode = 1;
} finally {
  await pool?.end();
}
