#!/bin/bash
# Switch phpList's SMTP relay between Mailgun and the list.91dou.com server. Run ON the mail server (162.35.22.28) as root.
#   phplist-cutover.sh dry-run   show what would change (passwords hidden), change nothing
#   phplist-cutover.sh apply     back up smtp.php, point phpList at list.91dou.com:587, restart the web container
#   phplist-cutover.sh rollback  restore the newest smtp.php backup made by this script
# Credentials are read from /root/list91dou/relay.credentials (root-only) and are never printed.
# Not covered here (set per campaign / in phpList Configure, see docs/06): From, Reply-To, envelope sender, bounce mailbox.
set -euo pipefail
D=/srv/phplist; CRED=/root/list91dou/relay.credentials
mode=${1:-dry-run}
new=$(mktemp); trap 'rm -f "$new"' EXIT
. "$CRED"
cat > "$new" <<PHP
<?php
define('PHPMAILERHOST', '${SMTP_HOST}');
define('PHPMAILERPORT', ${SMTP_PORT});
\$phpmailer_smtpuser = '${SMTP_USER}';
\$phpmailer_smtppassword = '${SMTP_PASS}';
PHP
case "$mode" in
  dry-run)
    echo "current:"; sed -E 's/(smtppassword *= *).*/\1<hidden>;/' $D/smtp.php
    echo "would become:"; sed -E 's/(smtppassword *= *).*/\1<hidden>;/' "$new" ;;
  apply)
    b=$D/backups/pre-list91dou-$(date +%Y%m%dT%H%M%SZ); mkdir -p "$b"; cp -a $D/smtp.php "$b/smtp.php"
    install -m 640 -o root -g www-data "$new" $D/smtp.php
    (cd $D && docker compose restart web >/dev/null 2>&1 || docker restart phplist-web-1 >/dev/null)
    echo "applied; backup in $b" ;;
  rollback)
    b=$(ls -d $D/backups/pre-list91dou-* | tail -1); install -m 640 -o root -g www-data "$b/smtp.php" $D/smtp.php
    (cd $D && docker compose restart web >/dev/null 2>&1 || docker restart phplist-web-1 >/dev/null)
    echo "rolled back from $b" ;;
  *) echo "usage: $0 dry-run|apply|rollback"; exit 2 ;;
esac
