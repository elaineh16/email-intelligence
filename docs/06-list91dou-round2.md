# Round 2 sending: list.91dou.com on 74.50.49.212

Purpose: send the verified list through our own server and capture every delivery failure so the second-round filter
(addresses that look valid but still bounce) can be fed back to phpList. Applied and tested 2026-12-09.
Server-side changes are listed in [deploy/list91dou/postfix-changes.md](../deploy/list91dou/postfix-changes.md).

## Path
```
phpList (162.35.22.28) --587 STARTTLS + login--> Postfix (74.50.49.212) --DKIM d=list.91dou.com--> recipient server
                                                          |  failures: log line (sync) or DSN email (async)
recipient server --DSN to bounce@list.91dou.com (port 25)--> Dovecot mailbox --> list91dou-harvest-bounces (hourly)
                                                          --> /var/lib/list91dou/failures.csv + hard-bounces.txt
```
- Envelope sender for campaign mail must be `bounce@list.91dou.com`; From should be on `list.91dou.com`.
- Ports 587, 993 and 995 accept connections only from 162.35.22.28 (firewall) and need the login; port 25 accepts mail only for `@list.91dou.com`.
- Mailboxes: `bounce@` (phpList / harvester), `postmaster@` (`abuse@` and `news@` forward to it; use for complaint feedback loops).

## What was tested (2026-12-09)
| Check | Result |
|---|---|
| Submission from the phpList host: wrong password / no login / forged sender (`@gmail.com`) | Rejected (535 / relay denied / sender rejected) |
| Real send through the relay to an approved test address | Delivered, DKIM signed (`s=mail; d=list.91dou.com`), header identity rewritten to `list.91dou.com` |
| Inbound port 25 from the phpList host: `bounce@`, `postmaster@`, `news@` | Accepted; unknown user, other domains and `oddsoff.com` rejected |
| Failed delivery (unresolvable domain) | Postfix log `status=bounced`, then a DSN landed in the bounce mailbox, and the harvester recorded both as one hard bounce |
| Bounce mailbox read from the phpList host | IMAPS (993) and POP3S (995) logins work |
| Classifier (`harvest_bounces.py`) on real Outlook, Yahoo and block texts | Dead mailbox = hard; 5.7.x / spam / blocklist = blocked (not blacklisted); mailbox full = full |
Test artefacts (`.invalid` addresses) were removed from the harvest output.

## Throttling
Per receiving domain: default 2 connections, one message per 2 s (about 1,800/h). Yahoo, AOL, Comcast and the Outlook family go through
`listslow`: 1 connection, one message per 8 s (about 450/h). Unsent mail expires after 2 days (a bounce is generated), so the failure shows up quickly.
phpList's own limits still apply (`MAILQUEUE_BATCH_SIZE` 50 per `MAILQUEUE_BATCH_PERIOD` 900 s = 200/h today).

## Second-round filtering workflow
1. MillionVerifier on the 10K; keep "good" only.
2. Import into a new phpList list. Send a small first batch (a few hundred, most recent or engaged first), Yahoo/AOL last.
3. After each batch, on the server: `sudo /usr/local/bin/list91dou-harvest-bounces` (also runs hourly) then read
   `/var/lib/list91dou/failures.csv` (columns: time, recipient, dsn, class, source, reason). Hard-bounce address list: `/var/lib/list91dou/hard-bounces.txt`.
4. Blacklist `hard` addresses in phpList (reviewed SQL after a fresh dump; needs explicit approval, like the Mailgun list). Never blacklist `blocked`, `full` or `soft`.
5. Stop and investigate if a batch shows more than about 2% hard bounces, any `blocked` class, or complaints.

## phpList is switched to this relay (done 2026-12-09 13:30 UTC)
Done with `deploy/list91dou/phplist-cutover.sh apply`; roll back with `rollback` (restores the newest `smtp.php` backup) and restart the web container. It changes only `smtp.php` (login from the root-only
file `/root/list91dou/relay.credentials`) and restarts the phpList web container. It is global: every campaign then uses this relay until rolled back.
In phpList Configure also set: envelope/bounce address `bounce@list.91dou.com`; From and Reply-To for the 91dou brand; optionally the bounce mailbox
(`list.91dou.com`, POP3 over SSL, port 995, user `bounce@list.91dou.com`, password in the credentials file). Native phpList bounce processing was not
run; the harvester is the tested path. Do a seed test to several providers after switching.

## Gaps still open
- Complaint feedback loops are not registered (Google Postmaster Tools for `list.91dou.com`; Microsoft SNDS/JMRP and Yahoo CFL for the IP). Needs your accounts.
- No explicit MX record for `list.91dou.com`; mail falls back to the A record, which works. Adding `MX 10 list.91dou.com` needs the Rimu DNS key.
- DMARC is `p=none` with no reporting address. SPF ends `~all`.
- Rimu's policy on bulk mail has not been confirmed.
- The `Received` header of delivered mail shows the phpList host name (`mail.grandvegas.eu`); say if that should be hidden.
- Tracked links still go through `news.91dou.com`; check the one-click unsubscribe header on a real campaign.
- Harvest data lives only on the server; mail logs rotate after about 4 weeks, so keep `failures.csv` (it is cumulative).

## Cutover record (2026-12-09)
- Campaign 24 (about 10,000 recipients, 900 sent via Mailgun) was suspended first so the unverified remainder does not go out through the new IP. Resume or re-create it only after MillionVerifier filtering.
- `smtp.php` now points at `list.91dou.com:587` (login `phplist@list.91dou.com`). phpList defaults changed: `message_envelope` and `bounce_address` = `bounce@list.91dou.com`; `message_from_address` = `news@list.91dou.com`; `campaignfrom_default` = `news@list.91dou.com Gambling Gala`.
- Backups on the mail server: `/srv/phplist/backups/pre-relay-switch-20261209T133015Z/` (full phpList DB dump, `smtp.php`, `config.php`) and `pre-list91dou-20261209T133048Z/` (`smtp.php`).
- Test: PHPMailer inside the phpList container sent a mail through the relay (client = phpList host, login accepted, DKIM `d=list.91dou.com`, delivered to the approved test address).
- Existing draft/sent campaigns keep their own From; any campaign whose From is not on `list.91dou.com` will fail DMARC alignment through this relay. Check From on every new campaign.
- Rollback to Mailgun: `phplist-cutover.sh` cannot restore the DB defaults; restore `smtp.php` from the backup folder and set From/envelope back (old values: From `news@news.91dou.com`, no envelope or bounce address row).
