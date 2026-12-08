// Minimal Mailgun Logs API client: POST /v1/analytics/logs with token pagination.
// Retries 429 / 5xx / network errors with exponential backoff + jitter.

export interface LogsQuery {
  start: Date;
  end: Date;
  events?: string[];
  domain?: string;
  token?: string | null;
  limit?: number;
}

export interface LogsPage {
  items: any[];
  next: string | null;
  total: number | null;
}

export class MailgunError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function rfc2822(d: Date): string {
  return d.toUTCString().replace('GMT', '+0000'); // "Tue, 08 Dec 2026 00:00:00 +0000"
}

export async function fetchLogsPage(q: LogsQuery, opts = { maxRetries: 6 }): Promise<LogsPage> {
  const base = process.env.MAILGUN_API_BASE ?? 'https://api.eu.mailgun.net';
  const key = process.env.MAILGUN_API_KEY;
  if (!key) throw new Error('MAILGUN_API_KEY is not set');

  const body: any = {
    start: rfc2822(q.start),
    end: rfc2822(q.end),
    include_totals: true,
    pagination: { sort: 'timestamp:asc', limit: q.limit ?? 100 },
  };
  if (q.token) body.pagination.token = q.token;
  if (q.events?.length) body.events = q.events;
  if (q.domain) {
    body.filter = {
      AND: [{ attribute: 'domain', comparator: '=', values: [{ label: q.domain, value: q.domain }] }],
    };
  }

  let attempt = 0;
  for (;;) {
    try {
      const res = await fetch(`${base}/v1/analytics/logs`, {
        method: 'POST',
        headers: {
          Authorization: 'Basic ' + Buffer.from(`api:${key}`).toString('base64'),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(90_000),
      });
      if (res.ok) {
        const d: any = await res.json();
        return { items: d.items ?? [], next: nextToken(d), total: d.pagination?.total ?? null };
      }
      const text = (await res.text()).slice(0, 300);
      const retryable = res.status === 429 || res.status >= 500;
      if (!retryable || attempt >= opts.maxRetries) throw new MailgunError(`HTTP ${res.status}: ${text}`, res.status);
      const ra = Number(res.headers.get('retry-after'));
      await sleep(ra > 0 ? ra * 1000 : backoff(attempt));
    } catch (e) {
      if (e instanceof MailgunError) throw e;
      if (attempt >= opts.maxRetries) throw e; // network / timeout, retries exhausted
      await sleep(backoff(attempt));
    }
    attempt++;
  }
}

function backoff(attempt: number): number {
  return Math.min(60_000, 1000 * 2 ** attempt) * (0.5 + Math.random() * 0.5);
}

// Mailgun returns a `next` token even on the last page in some APIs, so the caller
// stops when a page comes back empty or short. Here we just surface the token.
function nextToken(d: any): string | null {
  const n = d.pagination?.next;
  return typeof n === 'string' && n.length > 0 ? n : null;
}
