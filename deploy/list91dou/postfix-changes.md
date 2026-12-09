# Postfix changes on 74.50.49.212 (applied 2026-12-09)

`main.cf` (via `postconf -e`):
```
inet_interfaces = all                       # was localhost
smtpd_tls_cert_file = /etc/letsencrypt/live/list.91dou.com/fullchain.pem
smtpd_tls_key_file  = /etc/letsencrypt/live/list.91dou.com/privkey.pem
virtual_mailbox_domains = list.91dou.com
virtual_mailbox_maps = hash:/etc/postfix/vmailbox          # bounce@, postmaster@, phplist@
virtual_alias_maps   = hash:/etc/postfix/virtual_aliases   # abuse@, news@ -> postmaster@
virtual_transport = lmtp:unix:private/dovecot-lmtp
smtpd_recipient_restrictions = permit_mynetworks, check_recipient_access regexp:/etc/postfix/inbound_domains, reject
transport_maps = hash:/etc/postfix/transport_list91dou_slow   # yahoo/aol/comcast/outlook-family -> listslow
listsmtp_destination_concurrency_limit = 2
listsmtp_destination_rate_delay = 2s        # about 1,800/h per receiving domain
listslow_destination_concurrency_limit = 1
listslow_destination_rate_delay = 8s        # about 450/h per receiving domain
maximal_queue_lifetime = 2d
bounce_queue_lifetime = 2d
```
`inbound_domains`: `/@list\.91dou\.com$/ OK` (port 25 accepts mail only for list.91dou.com).
`sender_logins`: `/^[^@]+@list\.91dou\.com$/ phplist@list.91dou.com`; `submission_senders`: `/@list\.91dou\.com$/ OK`.

`master.cf` additions:
```
listslow unix  -       -       y       -       -       smtp
  -o syslog_name=postfix/listslow
  -o smtp_header_checks=regexp:/etc/postfix/list91dou_smtp_header_checks
submission inet n       -       y       -       -       smtpd
  -o syslog_name=postfix/submission
  -o smtpd_tls_security_level=encrypt
  -o smtpd_tls_auth_only=yes
  -o smtpd_sasl_auth_enable=yes
  -o smtpd_sasl_type=dovecot
  -o smtpd_sasl_path=private/auth
  -o smtpd_client_restrictions=permit_sasl_authenticated,reject
  -o smtpd_relay_restrictions=permit_sasl_authenticated,reject
  -o smtpd_recipient_restrictions=permit_sasl_authenticated,reject
  -o smtpd_sender_login_maps=regexp:/etc/postfix/sender_logins
  -o { smtpd_sender_restrictions = check_sender_access regexp:/etc/postfix/submission_senders, reject }
  -o milter_macro_daemon_name=ORIGINATING
```
Firewall (persisted with netfilter-persistent): 587, 993, 995 accepted only from 162.35.22.28; 143 never opened.
Dovecot: `dovecot-99-list91dou.conf` (passwd-file users in `/etc/dovecot/users`, root:dovecot 640, not in this repo).
Cert renewal hook: `/etc/letsencrypt/renewal-hooks/deploy/list91dou-reload-mail.sh` reloads Postfix and Dovecot.
Backups of the original config: `/root/list91dou-backup-20261209-130137/` on the server.
Rollback: restore `/etc/postfix` and `/etc/dovecot` from that folder, `systemctl restart postfix dovecot`, remove the three `list91dou` iptables rules, `netfilter-persistent save`.
