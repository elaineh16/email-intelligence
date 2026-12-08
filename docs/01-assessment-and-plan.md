# Email Intelligence — Phase 1: Infrastructure Assessment, Architecture and Plan

Status: **DRAFT for approval. No code, infrastructure, Mailgun or DNS changes have been made.**
Date: 2026-12-08

## 1. Evidence gathered so far

Sources: internal knowledgebase (`server_info.md`, security/mail audits, GV retention assessment, CS-AI runbook, casino-api email docs) and local tooling. No production system was touched.

### Servers (from `server_info.md`)

| Server | Role | Relevance |
|---|---|---|
| Mail server `162.35.22.28` | Poste.io container hosting all mailboxes | **Do not deploy here** (brief rule; also had a security incident 2026-11-28) |
| Primary production `69.164.253.126` | Portal + backend (casino API) | **Do not deploy here** |
| Wallet / game engine, game client | Production game stack | No |
| Staging `163.245.222.59` | Staging for casino-api, BIhub, CS | Dev/staging use only; shared, not a home for production data |
| Malaysia `189.31.42.208` | Hosts migrated PHP sites + MySQL since 2026-12-03, runs CS hub via systemd/nginx | Likely home of the PHP click listener and its DB (**unconfirmed**) |
| India VPN `168.144.20.128` | 1 vCPU / 512 MB / 10 GB | Too small |
| newmama / NLS `69.169.111.107` / Dallas | Retiring / retired | No |

**Not verified:** Malaysia server resources, MySQL version, free capacity and backup setup. SSH from this machine timed out (port 22 is IP-allowlisted). Needs either an allowlist entry for this machine or someone running the read-only survey script in section 9.

### Mailgun usage today
- casino-api (`src/utils/mailgun.ts`) and CS-AI send through Mailgun's **EU API** (`https://api.eu.mailgun.net`), using `MAILGUN_API_KEY` and a single `MAILGUN_DOMAIN` env pair.
- Marketing sends carry tags such as `player_marketing` and `no_deposit_followup_v1`; useful as campaign identifiers.
- Poste previously relayed through a Mailgun SMTP credential on `mg.grandvegas.eu` (credential revoked after the 2026-11 incident). Historic logs from that period are a reason to import early.
- Local backend DB has **no contact ledger or consent store** (GV retention assessment F-D11). This project does not replace that; it only collects Mailgun-side evidence.

### Not found / unknown
- The **PHP click listener**: no code, schema or docs in the knowledgebase. Its server, DB and tables must be located before Phase 5. Phase 1 therefore cannot yet say which tables to reuse.
- Mailgun: API key permissions, plan retention window, the five sending domains, existing webhooks. None inspected yet (needs a read-only key; see section 8).
- Existing MySQL backup arrangements per server.

### Local dev tooling available
PHP 8.4, Node (LTS), MySQL 8.0.42 client/server binaries, Go. No Composer.

## 2. Recommendations

### Language: Node.js (TypeScript)
- The org's own services (casino-api, CS-AI) are Node, already operated under systemd/PM2 and already use the official `mailgun.js` library and EU endpoint. The team maintains that stack.
- The workload is I/O bound (HTTP paging, webhook intake, a queue-like worker), a good fit for Node.
- No Composer on the dev machine; PHP would add a toolchain without benefit.
- PHP is retained only for the **existing listener**, which this project reads and does not modify.

Stack: Node 22 LTS, Fastify (webhook + private admin API), `mysql2`, a plain SQL migration runner (no ORM), `pino` logs, systemd units. No Redis or message broker: MySQL status columns are the queue (volume does not justify more).

### Hosting: new small dedicated VPS (recommended)
- Reason: the only server with PHP/MySQL plausibly hosting the listener (Malaysia) also runs production sites; this system is write-heavy and holds personal data, and the brief demands isolation. Existing servers are either production, retiring, or too small.
- Size: **2 vCPU / 4 GB RAM / 80 GB SSD**, Ubuntu LTS, local MySQL 8 (not shared). Estimated data: tens to low hundreds of GB-months is not expected; assume about 2 KB/event normalized + 2 to 4 KB raw JSON. At 10M events about 40 to 60 GB incl. indexes. Disk can grow, so start at 80 GB with an alert at 70%.
- Fallback if a new VPS is rejected: a separate MySQL schema and system user on the Malaysia server, after the survey shows headroom. Not preferred.
- Public: only `mail-events.<domain>` on 443 (nginx, Let's Encrypt), path-restricted to `POST /webhooks/mailgun` and `GET /healthz`. Admin UI binds to 127.0.0.1 and is reached via SSH tunnel or the existing OpenVPN.
- Access from the VPS to the listener DB: read-only MySQL user over the private link or via a nightly export; decided in Phase 5.

## 3. Architecture

```
Mailgun EU ──webhook (HTTPS, signed)──► nginx :443 ─► receiver (Fastify)
                                                         │ verify HMAC, timestamp window, token dedupe
                                                         ▼
                                            mailgun_webhook_receipts (raw JSON, status=received)
                                                         │
Mailgun Logs API ──► importer / reconciler ──────────────┤
                                                         ▼
                                     worker: normalise ─► mailgun_events / mailgun_messages
                                                         │
PHP listener DB (read-only, Phase 5) ─► correlation ─► email_click_events / email_visits
                                                         ▼
                                     admin API + UI (127.0.0.1 only) + CSV export
```

Processes (systemd): `receiver` (public, tiny, always fast 2xx after durable insert), `worker` (processes receipts, retries failures), `sync` (timer: reconciliation every 15 min, backfill CLI on demand), `admin` (private, Phase 6).

Key behaviours:
- **Webhook**: HMAC-SHA256 over `timestamp + token` with the *webhook signing key* (separate env var from the API key), constant-time compare, reject if timestamp older than 5 minutes, record tokens to reject replays, store raw body, return 200 only after the receipt row is committed. Processing is async.
- **Idempotency**: `UNIQUE(event_key)`, where `event_key` is Mailgun's event id when present, else SHA-256 over (message-id, event, recipient, timestamp, and for clicks the URL). `INSERT ... ON DUPLICATE KEY UPDATE id=id`; counts of inserted vs duplicate are recorded.
- **Importer**: Mailgun Logs API with the cursor/token pagination the current docs define (to be confirmed against the live docs and a real call in Phase 2, not assumed). Cursor and window saved in `mailgun_sync_state` after each committed page; streaming page-by-page; exponential backoff with jitter on 429/5xx/timeouts.
- **Reconciliation**: every run re-reads from `last_checkpoint - 2h` (overlap), dedupes on `event_key`, alerts after N consecutive failures (email through the existing Mailgun account or a webhook to chat; channel to be chosen).
- **Secrets**: `.env` / systemd `EnvironmentFile` mode 0600, never committed, never logged; logs redact recipient addresses unless debugging is explicitly on.

## 4. Database schema (MySQL 8, utf8mb4, UTC)

Logical tables from the brief, with concrete choices. Final DDL lives in `migrations/` from Phase 2.

| Table | Key columns | Notes |
|---|---|---|
| `mailgun_messages` | `id` PK, `message_id` UNIQUE, `recipient`, `recipient_domain`, `sender`, `subject`, `sending_domain`, `campaign_id` NULL, `tags` JSON, `first_seen_at` | Subject stored (marketing analysis); body never stored |
| `mailgun_events` | `id` PK, `event_key` UNIQUE, `message_id`, `event_type`, `event_subtype`, `recipient`, `recipient_domain`, `sending_domain`, `event_at` DATETIME(3), `severity`, `delivery_status`, `smtp_code`, `smtp_message`, `is_bot` / `bot_reason`, `client_ip`, `provider_mx`, `url` (clicks), `tags` JSON, `payload` JSON, `source` ENUM(import, webhook, reconcile), `ingested_at` | Indexes: (recipient, event_at), (message_id), (sending_domain, event_type, event_at), (event_type, event_at), (campaign via tags generated column) |
| `mailgun_webhook_receipts` | `id`, `received_at`, `signature_valid`, `status` ENUM(received, processed, failed, rejected), `attempts`, `last_error`, `event_key`, `raw_payload` JSON, `token` UNIQUE | Replay protection; retained 90 days after processing, then purged since raw copy is in `mailgun_events.payload` |
| `mailgun_sync_state` | `job_name`, `domain`, `window_start`, `window_end`, `cursor`, `last_checkpoint_at`, `fetched`, `inserted`, `duplicates`, `failed`, `status`, `last_error`, `consecutive_failures` | One row per job and domain |
| `email_campaigns` | `id`, `code` UNIQUE, `name`, `sending_domain`, `tags` JSON, `meta` JSON | Seeded from Mailgun tags first |
| `email_click_events` | listener click fields + `message_id`/`campaign_id` match columns | **Phase 5: decide reuse vs mirror after inspecting the listener DB**; if it exists in usable form, reference it rather than copying |
| `email_visits` | as above | Same rule |
| `email_daily_stats` | (stat_date, sending_domain, recipient_domain_group, campaign_id, event_type) counts | Rebuildable from raw; never source of truth |

Principles: raw payload kept forever; aggregates are derived and disposable; engagement events flagged but never deleted; `delivered` is labelled as "accepted by recipient MTA", never inbox placement.

Partitioning: not at start. Revisit if `mailgun_events` passes about 50M rows.

## 5. Estimated resources

| Item | Estimate |
|---|---|
| VPS | 2 vCPU / 4 GB / 80 GB, about USD 15 to 25 per month |
| MySQL buffer pool | 1.5 GB |
| Events volume | Unknown until Mailgun stats are pulled (`/v3/<domain>/stats/total`); sizing re-confirmed in Phase 2 |
| Mailgun API cost | None beyond plan; Logs API has plan-based retention, so older history may be unavailable. Phase 2 reports the actual earliest date |
| Build effort | Phase 2: 2 to 3 days; Phase 3: 2 days; Phase 4: 1.5 days; Phase 5: 3 to 4 days (depends on listener); Phase 6: 4 to 6 days |

## 6. Security summary
Public surface is one HTTPS endpoint behind nginx rate limiting (`limit_req`), body size cap, and signature check before any DB write beyond the receipt. API key and signing key are separate secrets. Admin bound to loopback. DB user for the app has no DDL in runtime; migrations run with a separate user. Read-only listener credentials. UFW allows 443 and SSH from the allowlist only. Daily `mysqldump --single-transaction` plus binary logs to off-box storage, with a restore drill in Phase 4.

## 7. Implementation phases and gates
1. **Phase 1 (this doc)**: approval of host, language, schema direction.
2. **Phase 2**: importer, tested on one day for one domain; verify counts against Mailgun's stats; verify >1,000 records paginate; kill and resume; double-run for duplicates; then full import.
3. **Phase 3**: receiver and worker locally; signature, replay, duplicate tests; then (with approval) create the EU account webhook.
4. **Phase 4**: reconciler, missed-event drill, backup/restore drill.
5. **Phase 5**: locate and read the PHP listener DB, correlate where identifiers allow.
6. **Phase 6**: private dashboard, search, CSV (and Excel if cheap).

Each phase ends with a short test-evidence note in `docs/`.

## 8. Decisions and access needed (blockers marked)
1. **Blocker for provisioning:** approve a new small VPS (recommended) vs a separate schema on Malaysia. Which provider, and which domain for `mail-events.`? DNS record will be proposed, not made.
2. **Blocker for Phase 2:** a Mailgun **read-only** key (or the existing key, used for GET only) for the EU account, supplied through a local `.env`, and the list of the five domains.
3. **Blocker for Phase 3:** the Webhook Signing Key (separate from the API key) and approval to list existing account webhooks first. Nothing will be changed or removed without a written proposal.
4. **Blocker for Phase 5:** where the PHP listener runs and read-only access to its DB.
5. Non-blocking: alert channel for sync/webhook failures; whether recipient addresses should be hashed in logs only (default) or also pseudonymised in the DB.

## 9. Read-only survey to finish Phase 1 (to run on the Malaysia server)
CPU/RAM/disk, `mysql --version`, running services, listening ports, list of `/var/www` sites, `find` for the listener, current cron backups. No secrets are printed. Either allowlist this machine's IP or run it and paste the result.

## 10. Risks
- Mailgun log retention may be short on the current plan: history older than the window is unrecoverable. Importing first matters.
- Webhooks only exist from activation onward; reconciliation covers gaps.
- Listener and Mailgun click counts will differ (bots, link scanners); both are stored separately.
- Personal data: the DB holds recipient emails; encrypt backups, restrict access, set a retention policy with Legal. Not yet decided.
