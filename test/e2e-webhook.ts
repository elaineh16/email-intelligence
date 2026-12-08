// Manual end-to-end test (needs a database; not part of `npm test`).
//   node --env-file=.env test/e2e-webhook.ts
// Starts receiver + worker with a THROWAWAY signing key, sends synthetic events (ids/recipients prefixed TEST-p3),
// checks behaviour, then deletes every row it created.
import { spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { createPool } from '../src/db.ts';

const KEY = randomBytes(16).toString('hex');
const PORT = 39211;
const URL_ = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, MAILGUN_WEBHOOK_SIGNING_KEY: KEY, PORT: String(PORT), HOST: '127.0.0.1' };
const pool = createPool();
const results: [string, boolean, string?][] = [];
const check = (name: string, ok: boolean, detail?: string) => { results.push([name, ok, detail]); console.log(ok ? 'PASS' : 'FAIL', name, detail ?? ''); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const receiver = spawn(process.execPath, ['src/receiver.ts'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
const worker = spawn(process.execPath, ['src/worker.ts'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '';
for (const p of [receiver, worker]) { p.stdout!.on('data', (d) => (logs += d)); p.stderr!.on('data', (d) => (logs += d)); }

function envelope(eventData: any, opts: { ts?: number; key?: string; token?: string } = {}) {
  const timestamp = String(opts.ts ?? Math.floor(Date.now() / 1000));
  const token = opts.token ?? randomBytes(25).toString('hex');
  const signature = createHmac('sha256', opts.key ?? KEY).update(timestamp + token).digest('hex');
  return { signature: { timestamp, token, signature }, 'event-data': eventData };
}
const post = (body: unknown) => fetch(`${URL_}/webhooks/mailgun`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const ev = (id: string, type = 'delivered', extra: any = {}) => ({
  id, event: type, timestamp: Date.now() / 1000, recipient: 'test-phase3@example.invalid', 'recipient-domain': 'example.invalid',
  tags: ['TEST-p3'], message: { headers: { 'message-id': `TEST-p3-${id}@mg.gamblinggala.com`, from: 'x@mg.gamblinggala.com', subject: 'TEST-p3' } },
  'delivery-status': { code: 250, message: 'OK' }, ...extra,
});

try {
  for (let i = 0; i < 30; i++) { try { if ((await fetch(`${URL_}/healthz`)).ok) break; } catch {} await sleep(300); }
  check('healthz', (await fetch(`${URL_}/healthz`)).status === 200);

  const good = envelope(ev('TEST-p3-A'));
  check('valid signature -> 200', (await post(good)).status === 200);
  check('same delivery again (duplicate token) -> 200', (await post(good)).status === 200);
  check('bad signature -> 406', (await post(envelope(ev('TEST-p3-B'), { key: 'wrong' }))).status === 406);
  check('stale timestamp (7 h old, validly signed) -> 406', (await post(envelope(ev('TEST-p3-C'), { ts: Math.floor(Date.now() / 1000) - 7 * 3600 }))).status === 406);
  check('late retry (1 h old, validly signed) -> 200', (await post(envelope(ev('TEST-p3-F'), { ts: Math.floor(Date.now() / 1000) - 3600 }))).status === 200);
  check('invalid JSON -> 406', (await post('{nope')).status === 406);
  check('missing event-data -> 406', (await post({ signature: envelope({}).signature })).status === 406);
  check('oversize body -> 413 or connection closed', await (async () => { try { return (await post('x'.repeat(1_200_000))).status === 413; } catch { return true; } })());
  check('GET /webhooks/mailgun -> 404', (await fetch(`${URL_}/webhooks/mailgun`)).status === 404);
  // Same event delivered twice with DIFFERENT tokens (Mailgun retry): must still yield one event row.
  await post(envelope(ev('TEST-p3-D'))); await post(envelope(ev('TEST-p3-D')));
  // Unprocessable event (no way to find the sending domain): receipt kept, marked failed with attempts+1.
  await post(envelope({ id: 'TEST-p3-E', event: 'delivered', timestamp: Date.now() / 1000, recipient: 'test-phase3@example.invalid', message: { headers: {} } }));
  // Other event types
  for (const t of ['opened', 'clicked', 'failed', 'complained', 'unsubscribed']) await post(envelope(ev(`TEST-p3-${t}`, t, t === 'clicked' ? { url: 'https://example.invalid/x' } : {})));

  await sleep(6000); // worker polls every 2s

  const q = async (sql: string, p: any[] = []) => (await pool.query(sql, p))[0] as any[];
  const rc = await q("SELECT status, COUNT(*) n FROM mailgun_webhook_receipts WHERE JSON_UNQUOTE(JSON_EXTRACT(raw_payload,'$.\"event-data\".id')) LIKE 'TEST-p3-%' GROUP BY status");
  console.log('receipts by status', JSON.stringify(rc));
  const events = await q("SELECT event_key, event_type, source FROM mailgun_events WHERE event_key LIKE 'TEST-p3-%' ORDER BY event_key");
  check('processed events stored with source=webhook', events.length === 8 && events.every((e) => e.source === 'webhook'), `${events.length} rows`);
  check('duplicate event id from two deliveries -> single row', events.filter((e) => e.event_key === 'TEST-p3-D').length === 1);
  check('all 5 extra event types captured', ['opened', 'clicked', 'failed', 'complained', 'unsubscribed'].every((t) => events.some((e) => e.event_type === t)));
  const bad = await q("SELECT status, attempts, last_error FROM mailgun_webhook_receipts WHERE event_key = 'TEST-p3-E'");
  check('unprocessable receipt kept as failed with attempt + error', bad.length === 1 && bad[0].status === 'failed' && bad[0].attempts === 1 && /domain/.test(bad[0].last_error), JSON.stringify(bad[0]));
  check('rejected deliveries not stored', (await q("SELECT COUNT(*) n FROM mailgun_webhook_receipts WHERE JSON_UNQUOTE(JSON_EXTRACT(raw_payload,'$.\"event-data\".id')) IN ('TEST-p3-B','TEST-p3-C')"))[0].n === 0);
  check('logs contain no recipient address or signing key', !logs.includes('example.invalid') && !logs.includes(KEY));
} finally {
  receiver.kill('SIGTERM'); worker.kill('SIGTERM');
  await sleep(500);
  await pool.query("DELETE FROM mailgun_events WHERE event_key LIKE 'TEST-p3-%'");
  await pool.query("DELETE FROM mailgun_messages WHERE message_id LIKE 'TEST-p3-%'");
  await pool.query("DELETE FROM mailgun_webhook_receipts WHERE JSON_UNQUOTE(JSON_EXTRACT(raw_payload,'$.\"event-data\".id')) LIKE 'TEST-p3-%'");
  await pool.end();
  const failed = results.filter((r) => !r[1]).length;
  console.log(`\n${results.length - failed}/${results.length} passed; test rows cleaned up`);
  process.exitCode = failed ? 1 : 0;
}
