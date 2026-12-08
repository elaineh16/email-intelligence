# Phase 2 evidence: historical importer

Date: 2026-12-08. Target DB: `email_intelligence` on the staging MySQL (own database, own user `email_intel`, grants limited to that database), reached from the dev machine through an SSH tunnel.

## Findings that change the plan
- **Log retention on this account is 5 days.** The API rejects any start earlier than the retention cutoff (2026-12-02 22:00 UTC on 2026-12-08); the cutoff advances daily. There is no older history to import. Anything not captured within 5 days is lost, so webhooks (Phase 3) are time-critical.
- **Six sending domains**, not five: mg.grandvegas.eu, mg.jashnwin.com, mg.oddsoff.com, mg.nlsolutions.net, mg.slotsmamma.com, mg.gamblinggala.com.
- No account-level or domain-level webhooks exist today, so nothing to conflict with.
- Logs API facts confirmed live on the EU base `https://api.eu.mailgun.net`: `POST /v1/analytics/logs`, page size max 100, token cursor in `pagination.next`, timestamp key is `@timestamp`, message id is at `message.headers.message-id`.

## Tests
| Test | Result |
|---|---|
| Pagination beyond 1,000 | 1,247 events over 13 pages (limit 100) and 416 pages (limit 3); both returned the same 1,247 unique ids, equal to the API total, 0 duplicates (dry run) |
| One-domain, one-day PoC (mg.gamblinggala.com, 2026-12-07) | API total 94, inserted 94, unique ids 94, failed 0 |
| Re-run of same job (`--force`) | 0 new rows, 94 duplicates detected |
| Interruption and resume (full window, stopped after 4 pages) | Resumed from stored cursor at page 4; finished at 13 pages; fetched 1,253 = API total; inserted 1,159 + 94 already present |
| Full re-run (`--force`) | 0 new rows; 1,253 duplicates detected; table still 1,253 rows / 1,253 unique event keys |

## Loaded data (window 2026-12-02 22:00Z to 2026-12-08 07:23Z)
1,253 events, 616 messages, all payloads stored as valid JSON.
By domain: grandvegas.eu 1,113; gamblinggala 102; jashnwin 32; nlsolutions 2; oddsoff 2; slotsmamma 2.
By type: accepted 616, delivered 336, failed 301.

## Notes and open items
- 3 events carry no message id (kept; excluded from `mailgun_messages`).
- `recipient_provider` is only present on delivery-stage events; provider reporting should derive from `recipient_domain`.
- 301 `failed` events (24%) need classification (hard vs soft bounce) in reporting.
- Not yet verified: whether webhook event ids equal Logs API `id` (matters for cross-source dedupe, Phase 3).
- The importer has no retry-exhaustion alerting yet (Phase 4).
