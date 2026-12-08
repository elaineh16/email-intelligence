# Phase 3: real-time webhooks

Date: 2026-12-08. Endpoint: `https://mail-api.gamblinggala.com/webhooks/mailgun` (staging server 163.245.222.59).
**Mailgun webhook created 2026-12-08 07:49 UTC with approval** (account-level, EU, id `6b17b6970980d5aded9e57ee`, the 8 event types below). It may take up to 10 minutes to take effect. The section "Proposal for approval" below is what was approved and applied.

## What is deployed on staging
- Site folder `/var/www/mail-api.gamblinggala.com/` (owner `casino`), same layout as `operator.oddsoff.com`: `ecosystem.config.js` + `api/` (`src/`, `migrations/`, `node_modules/`, `logs/`, `.env` mode 600).
- PM2 (user `casino`, persisted with `pm2 save`, resurrected by `pm2-casino.service`): `mail-api-receiver` (127.0.0.1:3020) and `mail-api-worker`.
- nginx: own file `/etc/nginx/conf.d/mail-api.gamblinggala.com.conf` (pre-SSL copy kept as `.pre-ssl-20261208`). Only `POST /webhooks/mailgun` and `GET /healthz` are proxied; everything else is 404. Body cap 1 MB, rate limit 50 r/s per IP (burst 200).
- TLS: Let's Encrypt cert `mail-api.gamblinggala.com`, webroot `/var/lib/letsencrypt`, expires 2027-03-08, auto-renewed by the server's certbot timer.
- DB: own database `email_intelligence`, own user `email_intel` (grants only on that database).
- Nothing else on the server was changed (existing nginx files, PM2 apps, databases untouched).

## Behaviour
- Verifies Mailgun's HMAC-SHA256 over `timestamp + token` with the **webhook signing key** (never the API key), constant-time compare. Invalid or stale (> 6 h) deliveries get 406 and are not stored.
- Replay protection: signed-timestamp window plus a UNIQUE token per receipt; a repeated delivery returns 200 and is not stored twice.
- Valid deliveries are stored raw in `mailgun_webhook_receipts` first, then 200. The worker (polls every 2 s) writes `mailgun_events` / `mailgun_messages` with `source='webhook'`, retries failures with backoff (30 s doubling, max 8 attempts) and keeps the error on the receipt.
- Duplicate events (Mailgun retry with a new token) collapse on `event_key` (the event id).
- DB outage: receiver returns 503 so Mailgun retries. Logs contain no recipients, payloads, tokens or keys.

## Test evidence
| Test | Result |
|---|---|
| Unit tests (signature, tampering, empty values, replay window, adapter) | 5/5 |
| End-to-end locally against the staging DB, throwaway key | 16/16: valid 200; duplicate token 200; bad signature 406; stale 406; late retry (1 h) 200; invalid JSON 406; no event-data 406; oversize rejected; GET 404; same event via two tokens = 1 row; opened, clicked, failed, complained, unsubscribed captured; unprocessable event kept as `failed` with error; rejected deliveries not stored; logs clean |
| Public HTTPS from outside | healthz 200 with a trusted cert (Let's Encrypt); `/`, `/admin`, `/api`, `/.env`, `/metrics` 404; GET webhook 403; bad signature 406; 2 MB body 413; HTTP redirects 301 to HTTPS |
| Live path with the real signing key through the public URL | 200; replay 200; one `delivered` event stored with `source=webhook`; test rows deleted; 1,253 real events unchanged |

## Proposal for approval: create the Mailgun EU account webhook
`POST https://api.eu.mailgun.net/v1/webhooks` (multipart form), once:
- `url` = `https://mail-api.gamblinggala.com/webhooks/mailgun`
- `event_types` (repeated) = `accepted`, `delivered`, `permanent_fail`, `temporary_fail`, `opened`, `clicked`, `unsubscribed`, `complained`
- `description` = `email-intelligence collector`
- `exclude_subaccounts` left unset.

Notes from the docs:
- There is no separate `rejected` event type in the account-webhook list; rejected sends should arrive under `permanent_fail`/`temporary_fail`, or be recovered by the Logs API reconciliation (Phase 4).
- Changes can take up to 10 minutes to apply. Max 3 URLs per event type. Current state: no account-level or domain-level webhooks exist, so nothing is changed or removed.
- Not documented on the pages read: payload field list, retry schedule, which status codes Mailgun retries (our 406 is an assumption), and a test trigger.

## After approval (verification plan)
1. Create the webhook; wait for real events.
2. Compare the first real webhook events with the Logs API: is `event-data.id` equal to the Logs API `id` (cross-source dedupe), is a sending domain present or derived correctly from the message id, and do all six domains map correctly.
3. Confirm all 8 event types are captured as they occur; delete the webhook (one call) if anything is wrong.

## Rollback
- Mailgun: `DELETE /v1/webhooks/{id}`.
- Server: `sudo -u casino pm2 delete mail-api-receiver mail-api-worker && pm2 save`; remove `/etc/nginx/conf.d/mail-api.gamblinggala.com.conf`, `nginx -t`, reload. Data in `email_intelligence` is kept.
