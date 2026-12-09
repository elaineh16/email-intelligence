#!/usr/bin/env python3
"""Collect delivery failures for list.91dou.com mail into one cumulative CSV (second-round list filtering).

Sources (both read-only):
  1. Postfix log: lines from the listsmtp / listslow transports with status=bounced (failures seen at send time).
  2. The bounce mailbox Maildir: delivery-status notifications (DSNs) that remote servers send back later
     (Yahoo/AOL accept first and reject afterwards, so these never appear in the log).
Output: /var/lib/list91dou/failures.csv (append-only, one row per recipient+status+source key) and
        /var/lib/list91dou/hard-bounces.txt (unique addresses to blacklist/exclude, one per line).
Classification: hard = the address is dead (5.1.x, 5.2.1, 5.4.4, 5.5.0 user unknown / unavailable);
  blocked = 5.7.x or text about spam/policy/reputation (the IP or content, NOT the address: do not blacklist);
  full = 5.2.2 mailbox full; soft = other 4.x.x or 5.x.x that is not clearly dead.
"""
import csv, email, glob, gzip, os, re, sys
from email import policy

OUT_DIR = os.environ.get("L91_OUT", "/var/lib/list91dou")
LOGS = sorted(glob.glob("/var/log/mail.log*"))
MAILDIR = os.environ.get("L91_MAILDIR", "/var/vmail/list.91dou.com/bounce/Maildir")
LOG_RE = re.compile(r"^(\S+) \S+ postfix/(?:listsmtp|listslow)/smtp\[\d+\]: (\w+): to=<([^>]+)>.*?dsn=(\d\.\d+\.\d+), status=bounced \((.*)\)\s*$")
HARD_DSN = {"5.1.0", "5.1.1", "5.1.2", "5.1.3", "5.1.6", "5.2.1", "5.4.4", "5.5.0"}
BLOCK_RE = re.compile(r"spam|blocked|block list|blacklist|blocklist|reputation|policy|denied|rejected due|not accepted|dnsbl|rbl|550 5\.7|S3150|S3140|bl\.spamcop|spamhaus|UCEPROTECT|too many|rate limit|throttl", re.I)
DEAD_RE = re.compile(r"user unknown|unknown user|no such user|does not exist|doesn't exist|mailbox unavailable|invalid mailbox|account (?:has been )?disabled|disabled|not found|recipient rejected|no mailbox|undeliverable|unrouteable|(?:doesn.t|does not) have a|mailbox (?:is )?disabled|inactive|invalid recipient|bad destination mailbox|recipient not found|address rejected|no longer", re.I)

def classify(dsn: str, text: str) -> str:
    if dsn.startswith("5.7") or BLOCK_RE.search(text) and not re.search(r"user unknown|does not exist|mailbox unavailable|no such user", text, re.I):
        return "blocked"
    if dsn == "5.2.2" or re.search(r"mailbox (?:is )?full|over quota|quota exceeded", text, re.I):
        return "full"
    if dsn in HARD_DSN or (dsn.startswith("5.") and DEAD_RE.search(text)):
        return "hard"
    return "soft"

def open_log(p):
    return gzip.open(p, "rt", errors="replace") if p.endswith(".gz") else open(p, errors="replace")

def from_logs():
    for p in LOGS:
        with open_log(p) as f:
            for line in f:
                m = LOG_RE.match(line)
                if m:
                    ts, qid, rcpt, dsn, reason = m.groups()
                    yield ts[:19].replace("T", " "), rcpt.lower(), dsn, reason[:300], "log", qid

def from_maildir():
    for p in glob.glob(MAILDIR + "/new/*") + glob.glob(MAILDIR + "/cur/*"):
        try:
            msg = email.message_from_binary_file(open(p, "rb"), policy=policy.default)
        except Exception:
            continue
        seen = (msg.get("Date") and email.utils.parsedate_to_datetime(msg["Date"]).strftime("%Y-%m-%d %H:%M:%S")) or ""
        for part in msg.walk():
            if part.get_content_type() != "message/delivery-status":
                continue
            for grp in part.get_payload():
                h = {k.lower(): str(v) for k, v in grp.items()}
                rcpt = re.sub(r"^rfc822;\s*", "", h.get("final-recipient", "")).strip().lower()
                if h.get("action", "").lower() != "failed" or "@" not in rcpt:
                    continue
                dsn = (h.get("status") or "5.0.0").strip()
                yield seen, rcpt, dsn, re.sub(r"\s+", " ", h.get("diagnostic-code", ""))[:300], "dsn", os.path.basename(p)[:40]

def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    csv_path = os.path.join(OUT_DIR, "failures.csv")
    have = set()
    if os.path.exists(csv_path):
        with open(csv_path, newline="") as f:
            for r in csv.DictReader(f):
                have.add((r["source"], r["ref"], r["recipient"]))
    new = []
    for ts, rcpt, dsn, reason, src, ref in list(from_logs()) + list(from_maildir()):
        if rcpt.endswith(".invalid") or (src, ref, rcpt) in have:  # .invalid = our own test addresses
            continue
        have.add((src, ref, rcpt))
        new.append([ts, rcpt, dsn, classify(dsn, reason), src, ref, reason])
    write_header = not os.path.exists(csv_path)
    with open(csv_path, "a", newline="") as f:
        w = csv.writer(f)
        if write_header:
            w.writerow(["seen_at", "recipient", "dsn", "class", "source", "ref", "reason"])
        # neutralise spreadsheet formula injection in free text
        for r in new:
            r[6] = ("'" + r[6]) if r[6][:1] in "=+-@" else r[6]
            w.writerow(r)
    hard = set()
    with open(csv_path, newline="") as f:
        for r in csv.DictReader(f):
            if r["class"] == "hard":
                hard.add(r["recipient"])
    with open(os.path.join(OUT_DIR, "hard-bounces.txt"), "w") as f:
        f.write("".join(a + "\n" for a in sorted(hard)))
    os.chmod(csv_path, 0o640)
    print(f"new={len(new)} hard_unique={len(hard)}")

if __name__ == "__main__":
    sys.exit(main())
