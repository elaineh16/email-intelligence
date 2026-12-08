# Failed / hard-bounce address list

There is **no web UI yet** (the private dashboard is Phase 6). Today it is a database view plus a CSV export.

## Where it is
- Database `email_intelligence` (staging MySQL), view **`v_hard_bounces`**: one row per recipient + sending domain with first/last failure time, count, last SMTP code and reason. Definition: `migrations/003_hard_bounce_view.sql`.
- Reach the DB from a dev machine through the SSH tunnel: `ssh -N -L 3307:127.0.0.1:3306 claudeops@163.245.222.59`, then connect to `127.0.0.1:3307` with the `email_intel` user (credentials in the local `.env`, never committed).
- CSV export: `node --env-file=.env src/export-bounces.ts [--domain mg.grandvegas.eu] [--out file.csv]`, written to the git-ignored `exports/` folder. It contains personal data.

## Ad hoc queries
```sql
-- addresses to suppress (hard bounces), newest first
SELECT recipient, sending_domain, last_failed_at, last_smtp_code, last_reason
FROM v_hard_bounces ORDER BY last_failed_at DESC;

-- every failure for one address, including soft/temporary
SELECT event_at, event_type, severity, bounce_type, smtp_code, smtp_message, sending_domain
FROM mailgun_events WHERE recipient = 'someone@example.com' ORDER BY event_at;

-- failures by provider for one day
SELECT recipient_domain, severity, bounce_type, COUNT(*) n FROM mailgun_events
WHERE event_type = 'failed' AND event_at >= '2026-12-07' AND event_at < '2026-12-08'
GROUP BY 1,2,3 ORDER BY n DESC;
```

## Definitions and caveats
- Hard bounce = Mailgun `severity = permanent` and `bounce_type = hard` (mailbox does not exist or is disabled). Temporary (4xx) and soft failures are excluded.
- Permanent failures with no bounce type (for example 550 "mailbox unavailable") are not in the view; review them by hand before suppressing.
- Mailgun also keeps its own suppression list per domain (`/v3/<domain>/bounces`) and drops sends to those addresses. Our list is for the sending tool (phpList), which does not learn about Mailgun bounces by itself.
