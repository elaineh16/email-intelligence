// Actionable notifications. Telegram via ALERT_TELEGRAM_BOT_TOKEN + ALERT_TELEGRAM_CHAT_ID (a bot made for this project).
// Messages must not contain recipient addresses, payloads, keys or tokens.
import { log } from './log.ts';

export async function sendAlert(text: string): Promise<boolean> {
  const token = process.env.ALERT_TELEGRAM_BOT_TOKEN, chat = process.env.ALERT_TELEGRAM_CHAT_ID;
  if (!token || !chat) { log('error', 'ALERT not delivered: no alert channel configured', { text }); return false; }
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text: text.slice(0, 3500), disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) { log('error', 'ALERT delivery failed', { status: res.status }); return false; }
    return true;
  } catch (e) { log('error', 'ALERT delivery failed', { error: (e as Error).name }); return false; }
}

export const REMIND_MS = 6 * 3600e3;

// Alert when the set of problems changes, remind every 6 h while unchanged, and say when all clear.
export function decide(prev: string[], current: string[], lastSentAt: number, now: number): 'none' | 'changed' | 'remind' {
  const same = prev.length === current.length && prev.every((c) => current.includes(c));
  if (!same) return 'changed';
  if (current.length && now - lastSentAt >= REMIND_MS) return 'remind';
  return 'none';
}
