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
| Alerting | Watchdog runs every 10 min. Telegram delivery needs a bot token and chat id in the staging `.env` (not yet configured) |
| Link to click-tracking data (Phase 5) | Deferred |
| Private dashboard and reports (Phase 6) | Deferred |

### Deferred work and known gaps
- phpList blacklist sync of hard bounces, required **before** the second send to the existing list.
- Tag messages as campaign vs staff mail before building reports.
- Telegram alert channel configuration; off-server backups depend on the operator's PC being on.
- A full server reboot has not been tested; PM2 is enabled to resurrect the apps at boot.

## Privacy and security

- The database holds recipient addresses and subjects (never message bodies). Treat it as personal data; keep access restricted.
- Webhooks are accepted only with a valid signature inside a 6-hour timestamp window; replayed tokens are ignored.
- The admin/reporting surface, when built, must stay private. No live Mailgun settings or DNS are changed by this code.
