# Operations runbook (staging)

Server: staging VPS, `/var/www/mail-api.gamblinggala.com`, PM2 under user `casino`. Config: `deploy/staging/ecosystem.config.js`.

## Processes
| PM2 app | Type | Schedule | Purpose |
|---|---|---|---|
| `mail-api-receiver` | always on | - | Webhook endpoint (127.0.0.1:3020 behind nginx) |
| `mail-api-worker` | always on | - | Processes stored webhook receipts into events |
| `mail-api-reconcile` | one-shot | minute 17 hourly | Incremental Mailgun Logs pull (last checkpoint minus 2 h) |
| `mail-api-backup` | one-shot | 02:40 daily | Encrypted dump to `/var/backups/email-intelligence` (14 days kept) |
| `mail-api-watchdog` | one-shot | every 10 min | Health checks and Telegram alerts |

One-shot apps sit in PM2 state `stopped` between runs; that is normal.

## Alerts (watchdog)
Sent when the set of problems changes, as a reminder every 6 h while unresolved, and as "all clear" when fixed.

| Code | Meaning |
|---|---|
| `sync_stale` / `sync_missing` | Hourly sync has not completed for 150 min / never ran |
| `sync_failing` | 3 or more consecutive reconcile failures |
| `worker_backlog` | Webhook receipts unprocessed for over 10 min (worker down or stuck) |
| `dead_receipts` | Receipts that failed 8 times and were given up on |
| `receiver_down` / `receiver_unhealthy` | Receiver not answering `/healthz` locally |
| `pm2_mail-api-receiver` / `pm2_mail-api-worker` | PM2 process not online |
| `backup_stale` | No new backup for 30 h, or backup failed |
| `offsite_stale` | No successful off-server copy for 72 h (backup PC off or task failing) |
| `db_unavailable` | Database check failed |

Configure delivery in the staging `.env` (`api/.env`, mode 600): `ALERT_TELEGRAM_BOT_TOKEN` and `ALERT_TELEGRAM_CHAT_ID`
(a bot created for this project). Without them the watchdog only writes `ALERT not delivered` lines to `logs/watchdog.out.log`.
Note: the watchdog runs under the same PM2 and server it monitors, so a whole-server outage is not reported by it.

## Backups
- `src/backup.ts`: `mysqldump --single-transaction` -> gzip -> GPG public-key encrypted. The private key is **not** on the server.
  Files: `email_intelligence-<UTC>.sql.gz.gpg`, `.sha256`, `.meta.json` (row counts at dump time).
- Off-server copy: scheduled task `email-intelligence-backup-pull` on the operator's Windows PC (daily 09:00, runs when the PC is next on)
  runs `deploy/workstation/pull-backups.ps1`: copies to `C:\Backups\email-intelligence`, verifies SHA-256, then touches
  `.last_pull` on the server (the watchdog reads this). Local copies are pruned after 60 days.
- **Keep the GPG private key safe** (`gpg --export-secret-keys 1B62245194BC59438CCC0BD825727EEA3E457FE1`, store it in the password manager).
  Without it the backups cannot be decrypted. Fingerprint is public; the key has no passphrase and sits in the PC's `~/.gnupg`.

### Restore drill (does not touch staging)
```bash
deploy/workstation/restore-test.sh            # newest backup; or pass a specific .sql.gz.gpg
```
Verifies checksum, decrypts, restores into a throwaway local MySQL on port 3399, checks row counts against the backup metadata,
checks there are no duplicate event keys and that `v_hard_bounces` works, then deletes everything.

### Real restore (disaster)
1. `gpg --decrypt <file>.sql.gz.gpg | gunzip | sed -E 's/DEFINER=`[^`]+`@`[^`]+`//g' > restore.sql`
2. Create an empty `email_intelligence` database (and the `email_intel` user), then `mysql email_intelligence < restore.sql`.
3. `npm run migrate` (a no-op if the dump is current), restart the PM2 apps, then run `src/reconcile.ts` once: it refills anything
   from the last ~4.5 days that the backup lacks (Mailgun keeps only 5 days, so older gaps cannot be recovered).

## Reboot behaviour
`pm2-casino.service` is enabled and runs `pm2 resurrect` from `~casino/.pm2/dump.pm2`, which contains all five apps. After adding or
changing apps run `pm2 save`. A full server reboot has **not** been performed (shared staging server); the resurrect behaviour of
cron-driven one-shot apps was verified on an isolated PM2 instance.

## Deferred work
- phpList blacklist sync of the hard bounces: must be done before the second send to the existing list (no writes to phpList without approval).
- Tag messages as campaign vs staff mail before building reports (the Mailgun domain also carries staff mail).
- Phase 5 (link to PHP click-tracking data) and Phase 6 (private dashboard).
- Account for 11 permanent failures with no bounce type (code 550): left for manual review, not in the hard-bounce view.
- `docs/01-assessment-and-plan.md` still lists five domains and an older retention figure (six domains, 5-day retention).
