#!/bin/bash
# Restore drill: decrypts the newest off-server backup, restores it into a throwaway local MySQL (port 3399, temp
# datadir), and checks row counts against the backup's own metadata. Nothing on staging is touched.
# Usage (Git Bash): deploy/workstation/restore-test.sh [backup.sql.gz.gpg]
set -euo pipefail
BK=${1:-$(ls -t /c/Backups/email-intelligence/*.sql.gz.gpg | head -1)}
MYSQL_BIN="/c/Program Files/mysql-8.0.42-winx64/bin"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/ei-restore.XXXXXX")
PORT=3399
cleanup() { "$MYSQL_BIN/mysqladmin" -uroot -h127.0.0.1 -P$PORT shutdown 2>/dev/null || true; sleep 2; rm -rf "$WORK"; }
trap cleanup EXIT

echo "backup: $(basename "$BK")"
( cd "$(dirname "$BK")" && sha256sum -c "$(basename "$BK").sha256" )
# Strip DEFINER=`user`@`host` so the view is owned by whoever restores it (the original definer may not exist there).
gpg --batch --decrypt "$BK" 2>/dev/null | gunzip | sed -E 's/DEFINER=`[^`]+`@`[^`]+`//g' > "$WORK/dump.sql"
echo "decrypted dump: $(wc -c < "$WORK/dump.sql") bytes"

DATADIR=$(cygpath -m "$WORK/data")
"$MYSQL_BIN/mysqld" --no-defaults --initialize-insecure --datadir="$DATADIR" --console >/dev/null 2>&1
"$MYSQL_BIN/mysqld" --no-defaults --datadir="$DATADIR" --port=$PORT --bind-address=127.0.0.1 --mysqlx=OFF --console >"$WORK/mysqld.log" 2>&1 &
for i in $(seq 1 60); do "$MYSQL_BIN/mysqladmin" -uroot -h127.0.0.1 -P$PORT ping >/dev/null 2>&1 && break; sleep 1; done
M=("$MYSQL_BIN/mysql" -uroot -h127.0.0.1 -P$PORT -N -B)
"${M[@]}" -e "CREATE DATABASE email_intelligence DEFAULT CHARACTER SET utf8mb4"
"${M[@]}" email_intelligence < "$WORK/dump.sql"

META="${BK%.sql.gz.gpg}.meta.json"
q() { "${M[@]}" email_intelligence -e "$1"; }
ev=$(q "SELECT COUNT(*) FROM mailgun_events"); ms=$(q "SELECT COUNT(*) FROM mailgun_messages"); rc=$(q "SELECT COUNT(*) FROM mailgun_webhook_receipts")
dup=$(q "SELECT COUNT(*)-COUNT(DISTINCT event_key) FROM mailgun_events"); hb=$(q "SELECT COUNT(*) FROM v_hard_bounces")
echo "restored: events=$ev messages=$ms receipts=$rc duplicate_event_keys=$dup hard_bounce_view_rows=$hb"
node -e '
const m=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); const [ev,ms,rc,dup]=process.argv.slice(2,6).map(Number);
const ok=(t,v)=>v>=m.rows_before[t]&&v<=m.rows_after[t];
const res={events:ok("mailgun_events",ev),messages:ok("mailgun_messages",ms),receipts:ok("mailgun_webhook_receipts",rc),no_duplicates:dup===0};
console.log("expected (from backup metadata):",JSON.stringify(m.rows_before),"..",JSON.stringify(m.rows_after)); console.log("checks:",JSON.stringify(res));
process.exit(Object.values(res).every(Boolean)?0:1)' "$META" "$ev" "$ms" "$rc" "$dup"
echo "RESTORE TEST PASSED"
