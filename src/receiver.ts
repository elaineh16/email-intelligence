// Public webhook receiver. Verify -> durably store -> reply fast. All processing happens in worker.ts.
//   POST /webhooks/mailgun   Mailgun webhook (JSON body with signature + event-data)
//   GET  /healthz            liveness + DB check
// Binds to loopback; nginx terminates TLS, rate-limits and caps body size in front of it.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createPool } from './db.ts';
import { log } from './log.ts';
import { isFresh, verifySignature, type WebhookBody } from './webhook.ts';

const PORT = Number(process.env.PORT ?? 3020);
const HOST = process.env.HOST ?? '127.0.0.1';
const SIGNING_KEY = process.env.MAILGUN_WEBHOOK_SIGNING_KEY ?? '';
const MAX_BODY = 1024 * 1024;
if (!SIGNING_KEY) throw new Error('MAILGUN_WEBHOOK_SIGNING_KEY is not set');

const pool = createPool();

function send(res: ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) });
  res.end(payload);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handleWebhook(req: IncomingMessage, res: ServerResponse) {
  const started = Date.now();
  let raw: string;
  try { raw = await readBody(req); } catch (e: any) { return send(res, e.status ?? 400, { error: 'bad request' }); }

  let body: WebhookBody;
  try { body = JSON.parse(raw); } catch { log('warn', 'webhook rejected', { reason: 'invalid_json' }); return send(res, 406, { error: 'invalid json' }); }

  const sig = body.signature;
  const timestamp = String(sig?.timestamp ?? ''), token = String(sig?.token ?? ''), signature = String(sig?.signature ?? '');
  if (!verifySignature(SIGNING_KEY, timestamp, token, signature)) {
    log('warn', 'webhook rejected', { reason: 'bad_signature' });
    return send(res, 406, { error: 'invalid signature' }); // 406: Mailgun does not retry
  }
  if (!isFresh(timestamp)) {
    log('warn', 'webhook rejected', { reason: 'stale_timestamp' });
    return send(res, 406, { error: 'stale' });
  }
  if (!body['event-data'] || typeof body['event-data'] !== 'object') {
    log('warn', 'webhook rejected', { reason: 'no_event_data' });
    return send(res, 406, { error: 'no event-data' });
  }

  try {
    const eventId = typeof body['event-data'].id === 'string' ? body['event-data'].id.slice(0, 128) : null;
    const [r]: any = await pool.query(
      `INSERT INTO mailgun_webhook_receipts (token, sig_timestamp, event_key, raw_payload)
       VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE id = id`,
      [token.slice(0, 128), Number(timestamp), eventId, raw]);
    const duplicate = r.affectedRows === 0;
    log('info', duplicate ? 'webhook duplicate' : 'webhook stored', {
      event: String(body['event-data'].event ?? '').slice(0, 40), ms: Date.now() - started });
    return send(res, 200, { ok: true });
  } catch (e) {
    // 5xx makes Mailgun retry later; the Logs API reconciliation is the second safety net.
    log('error', 'webhook store failed', { error: String((e as Error).message).slice(0, 200) });
    return send(res, 503, { error: 'unavailable' });
  }
}

const server = createServer(async (req, res) => {
  const path = (req.url ?? '').split('?')[0];
  try {
    if (req.method === 'POST' && path === '/webhooks/mailgun') return await handleWebhook(req, res);
    if (req.method === 'GET' && path === '/healthz') {
      try { await pool.query('SELECT 1'); return send(res, 200, { status: 'ok' }); }
      catch { return send(res, 503, { status: 'db_unavailable' }); }
    }
    // Loopback-only (not proxied by nginx): 503 if the hourly reconcile has not succeeded for 3 h, for monitors.
    if (req.method === 'GET' && path === '/healthz/sync') {
      try {
        const [rows]: any = await pool.query(
          `SELECT status, consecutive_failures, TIMESTAMPDIFF(MINUTE, updated_at, UTC_TIMESTAMP(3)) age_min
           FROM mailgun_sync_state WHERE job_key = 'reconcile|hourly'`);
        const r = rows[0];
        const stale = !r || r.age_min > 180 || r.consecutive_failures >= 3;
        return send(res, stale ? 503 : 200, { status: stale ? 'stale' : 'ok', last_status: r?.status ?? null, age_minutes: r?.age_min ?? null,
          consecutive_failures: r?.consecutive_failures ?? null });
      } catch { return send(res, 503, { status: 'db_unavailable' }); }
    }
    return send(res, 404, { error: 'not found' });
  } catch (e) {
    log('error', 'unhandled', { error: String((e as Error).message).slice(0, 200) });
    if (!res.headersSent) send(res, 500, { error: 'internal' });
  }
});
server.requestTimeout = 15_000;
server.headersTimeout = 10_000;

server.listen(PORT, HOST, () => log('info', 'receiver listening', { host: HOST, port: PORT }));

// Graceful restart: stop accepting, let in-flight requests finish, then close the pool.
for (const sigName of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sigName, () => {
    log('info', 'shutting down', { signal: sigName });
    server.close(async () => { await pool.end(); process.exit(0); });
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
