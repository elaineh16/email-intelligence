// Mailgun webhook helpers: signature verification, replay window, payload adapter.
import { createHmac, timingSafeEqual } from 'node:crypto';

// Mailgun's docs advise a loose tolerance because retried deliveries can be late. The real replay
// defence is the UNIQUE token in mailgun_webhook_receipts; this window only bounds how old a delivery may be.
export const MAX_SKEW_SECONDS = 6 * 3600;

// Mailgun signs HMAC-SHA256(signingKey, timestamp + token) and sends it hex-encoded.
// The signing key is the *webhook signing key*, never the API key.
export function verifySignature(signingKey: string, timestamp: string, token: string, signature: string): boolean {
  if (!signingKey || !timestamp || !token || !signature) return false;
  const expected = createHmac('sha256', signingKey).update(timestamp + token).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signature), 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

// Replay protection part 1: reject deliveries whose signed timestamp is too far from now.
// (Part 2 is the UNIQUE token in mailgun_webhook_receipts.)
export function isFresh(timestamp: string, nowMs = Date.now(), maxSkewSeconds = MAX_SKEW_SECONDS): boolean {
  const t = Number(timestamp);
  return Number.isFinite(t) && Math.abs(nowMs / 1000 - t) <= maxSkewSeconds;
}

export interface WebhookBody {
  signature?: { timestamp?: unknown; token?: unknown; signature?: unknown };
  'event-data'?: any;
}

// Turns webhook `event-data` into the same shape the Logs API returns, so normalize() handles both sources.
export function toLogItem(eventData: any): any {
  if (!eventData || typeof eventData !== 'object') throw new Error('missing event-data');
  const ts = Number(eventData.timestamp);
  if (!Number.isFinite(ts)) throw new Error('event-data.timestamp invalid');

  let domain: string | undefined =
    typeof eventData.domain === 'string' ? eventData.domain : eventData.domain?.name;
  if (!domain) {
    // Mailgun-generated message ids end in @<sending domain>.
    const mid = String(eventData.message?.headers?.['message-id'] ?? '');
    const at = mid.lastIndexOf('@');
    if (at > -1) domain = mid.slice(at + 1).replace(/>$/, '');
  }
  if (!domain) {
    const sender = String(eventData.envelope?.sender ?? '');
    const at = sender.lastIndexOf('@');
    if (at > -1) domain = sender.slice(at + 1);
  }
  if (!domain) throw new Error('cannot determine sending domain');

  return {
    ...eventData,
    '@timestamp': new Date(ts * 1000).toISOString(),
    domain: { name: domain },
  };
}
