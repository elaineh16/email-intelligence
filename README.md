# email-intelligence

Standalone Mailgun email event collection, retention and analytics service, backed by its own MySQL database.
It is separate from the casino API and the mail server: it only reads from Mailgun and writes to its own database.

Mailgun keeps logs for about 5 days on this account. This service stores every event permanently so that delivery,
bounce, open and click history can be searched, reported on and used to keep bad addresses out of future sends.

## How it works

```
Mailgun ──webhook──▶ nginx ──▶ receiver ──▶ mailgun_webhook_receipts ──▶ worker ──▶ mailgun_events
Mailgun Logs API ──▶ import (one-off backfill)  ─────────────────────────────────▶ mailgun_events
Mailgun Logs API ──▶ reconcile (hourly, incremental safety net) ─────────────────▶ mailgun_events
```

| Component | File | Purpose |
|---|---|---|
| Receiver | `src/receiver.ts` | Public `POST /webhooks/mailgun`. Verifies the HMAC signature with the webhook signing key, stores the raw receipt, replies 200 fast. Also `GET /healthz`, and a loopback-only `GET /healthz/sync`. |
| Worker | `src/worker.ts` | Turns stored receipts into events, with retry and exponential backoff (gives up after 8 attempts). |
| Importer | `src/import.ts` | Backfills history from the Mailgun Logs API. Resumable, idempotent. |
| Reconcile | `src/reconcile.ts` | Hourly incremental pull. Reads from the last checkpoint minus a 2 h overlap, inserts only events not already stored, and logs any the webhook missed. |
| Bounce export | `src/export-bounces.ts` | Writes the hard-bounce list to a CSV. |
| Migrations | `src/migrate.ts`, `migrations/` | Ordered SQL migrations, tracked in `schema_migrations`. |

**No duplicates:** every event has a unique `event_key` (the Mailgun event id, identical in webhooks and the Logs API),
and inserts are idempotent, so webhook, import and reconcile can all overlap safely. Raw events are never deleted.

## Failed-address list

The hard-bounce list is the database view `v_hard_bounces` (one row per recipient and sending domain).
There is no web UI yet. See [docs/04-bounce-list.md](docs/04-bounce-list.md) for queries and the CSV export.

```sql
SELECT recipient, sending_domain, last_failed_at, last_smtp_code, last_reason
FROM v_hard_bounces ORDER BY last_failed_at DESC;
```

## Requirements

- Node.js 22.18 or newer (TypeScript files run directly, no build step)
- MySQL 8
- A Mailgun EU API key (read access to logs is enough) and the Mailgun webhook signing key

## Configuration

Copy `.env.example` to `.env` (git-ignored) and fill in:

| Variable | Meaning |
|---|---|
| `MAILGUN_API_BASE` | `https://api.eu.mailgun.net` |
| `MAILGUN_API_KEY` | Mailgun API key (Logs API reads). Never used to verify webhooks. |
| `MAILGUN_WEBHOOK_SIGNING_KEY` | HTTP webhook signing key, used to verify webhook signatures |
| `DATABASE_URL` | `mysql://user:password@host:3306/email_intelligence` (or `DB_HOST`, `DB_USER`, ... individually) |
| `HOST`, `PORT` | Receiver bind address (default `127.0.0.1:3020`) |

Secrets are never committed.

## Usage

```bash
npm install
npm run migrate                      # create/upgrade tables
npm test                             # unit tests

node --env-file=.env src/import.ts --start "2026-12-02" --end "2026-12-08"   # backfill (add --dry-run to preview)
node --env-file=.env src/receiver.ts                                          # webhook receiver
node --env-file=.env src/worker.ts                                            # receipt processor
node --env-file=.env src/reconcile.ts                                         # one incremental pull (schedule hourly)
node --env-file=.env src/export-bounces.ts --domain mg.grandvegas.eu          # CSV to exports/
```

## Deployment (staging)

Runs under PM2 at `/var/www/mail-api.gamblinggala.com/api` behind nginx and TLS, following the layout of the other sites
on the staging server. `deploy/staging/ecosystem.config.js` defines three apps: `mail-api-receiver`, `mail-api-worker` and
`mail-api-reconcile` (cron at minute 17 of every hour). Only `/webhooks/mailgun` and `/healthz` are exposed publicly.
See [docs/03-phase3-webhooks.md](docs/03-phase3-webhooks.md).

## Status

Development is paused. The collector is in operation on staging; the runbook is [docs/05-operations.md](docs/05-operations.md).

| Area | State |
|---|---|
| Historical import | Done ([docs/02](docs/02-phase2-evidence.md)) |
| Webhook receiver and worker | Live on staging ([docs/03](docs/03-phase3-webhooks.md)) |
| Hourly reconciliation | Live, runs unattended at minute 17 |
| Backups | Daily encrypted dump on the server; copied daily to the operator's PC; restore drill passes |
| Alerting | Watchdog runs every 10 min. Telegram delivery configured and tested |
| Link to click-tracking data (Phase 5) | Deferred |
| Private dashboard and reports (Phase 6) | Deferred |

### Operational snapshot (2026-12-08)
| Item | Value |
|---|---|
| Last successful sync | 11:17 UTC, checkpoint 11:15 (hourly at minute 17, unattended) |
| Events stored | 1,265 (accepted 622, delivered 342, failed 301); 1,253 imported, 10 by webhook, 2 recovered by reconcile |
| Messages / hard-bounce addresses | 622 / 276 |
| Verification | Logs API and database matched exactly for 2026-12-04 onward (1,261 = 1,261); all 10 webhook events found in the Logs API; 0 duplicate event keys |
| Latest backup | 2026-12-08 11:34 UTC, 222 KB, encrypted; restore drill passed (1,265 events, 276 view rows) |
| Alerting | Watchdog drilled for sync failure, receiver down and stale backup; Telegram alerts to `@email_intelligence_bot` configured and delivery tested (a drill alert and an all-clear) |
| Reboot | PM2 resurrect enabled and verified on an isolated instance; a real server reboot has not been done |

### Deferred work and known risks
- phpList blacklist sync of the 276 hard bounces, required **before** the second send to the existing list (no phpList writes without approval).
- Tag messages as campaign vs staff mail before building reports (the Mailgun domain also carries staff mail).
- Copy the GPG private key (fingerprint `1B62245194BC59438CCC0BD825727EEA3E457FE1`) to a password manager; without it backups cannot be decrypted.
- Off-server backups need the operator's PC to be on (the watchdog flags more than 72 h without a copy).
- The watchdog runs on the server it monitors, so a whole-server outage is not reported.
- Mailgun keeps 5 days of logs, so events lost for longer than that cannot be recovered.
- `opened`, `clicked`, `unsubscribed` and `complained` events have not yet been seen live.
- phpList now sends through the `list.91dou.com` relay (switched 2026-12-09, campaign 24 suspended): [docs/06](docs/06-list91dou-round2.md).
- Phase 5 (PHP click-tracking link) and Phase 6 (private dashboard) are not started.

## Privacy and security

- The database holds recipient addresses and subjects (never message bodies). Treat it as personal data; keep access restricted.
- Webhooks are accepted only with a valid signature inside a 6-hour timestamp window; replayed tokens are ignored.
- The admin/reporting surface, when built, must stay private. No live Mailgun settings or DNS are changed by this code.
