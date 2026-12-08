// Maps one Mailgun Logs API item to our mailgun_events / mailgun_messages columns.
// Field names follow the documented response schema; everything is optional-safe
// because event types differ in which fields they carry.

export interface EventRow {
  event_key: string;
  message_id: string | null;
  event_type: string;
  recipient: string;
  recipient_domain: string | null;
  recipient_provider: string | null;
  sending_domain: string;
  event_at: string; // 'YYYY-MM-DD HH:MM:SS.mmm' UTC
  severity: string | null;
  smtp_code: number | null;
  bounce_type: string | null;
  smtp_message: string | null;
  mx_host: string | null;
  is_bot: number | null;
  client_ip: string | null;
  url: string | null;
  tags: string | null;
  payload: string;
}

export interface MessageRow {
  message_id: string;
  recipient: string;
  sender: string | null;
  subject: string | null;
  sending_domain: string;
  tags: string | null;
  first_seen_at: string;
}

export function toMysqlUtc(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new Error(`bad timestamp: ${iso}`);
  return d.toISOString().replace('T', ' ').replace('Z', '');
}

const str = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.length ? v.slice(0, max) : null;

export function normalize(item: any): { event: EventRow; message: MessageRow | null } {
  if (!item?.id || !item?.event || !item?.['@timestamp']) throw new Error('item missing id/event/@timestamp');
  const headers = item.message?.headers ?? {};
  const ds = item['delivery-status'] ?? {};
  const msgId = str(headers['message-id'], 255)?.replace(/^<|>$/g, '') ?? null;
  const domain = str(item.domain?.name, 255);
  if (!domain) throw new Error('item missing domain.name');
  const recipient = String(item.recipient ?? '').toLowerCase().slice(0, 320);
  const at = toMysqlUtc(item['@timestamp']);
  const bot = item['client-info']?.bot;
  const tags = Array.isArray(item.tags) && item.tags.length ? JSON.stringify(item.tags) : null;
  const code = Number.isInteger(ds.code) ? ds.code : null;

  const event: EventRow = {
    event_key: String(item.id).slice(0, 128),
    message_id: msgId,
    event_type: String(item.event).slice(0, 40),
    recipient,
    recipient_domain: str(item['recipient-domain'], 255),
    recipient_provider: str(item['recipient-provider'], 64),
    sending_domain: domain,
    event_at: at,
    severity: str(item.severity, 16),
    smtp_code: code,
    bounce_type: str(ds['bounce-type'], 32),
    smtp_message: str(ds.message ?? ds.description, 4000),
    mx_host: str(ds['mx-host'], 255),
    is_bot: typeof bot === 'boolean' ? (bot ? 1 : 0) : null,
    client_ip: str(item.ip ?? item['client-info']?.ip, 64),
    url: str(item.url, 4000),
    tags,
    payload: JSON.stringify(item),
  };

  const message: MessageRow | null = msgId
    ? {
        message_id: msgId,
        recipient,
        sender: str(headers.from, 320),
        subject: str(headers.subject, 998),
        sending_domain: domain,
        tags,
        first_seen_at: at,
      }
    : null;

  return { event, message };
}
