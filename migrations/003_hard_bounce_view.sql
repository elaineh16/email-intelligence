-- Addresses Mailgun reports as permanently undeliverable (hard bounce). One row per recipient + sending domain.
-- Intended as the source for suppressing addresses in the sending tool (e.g. phpList). It reads raw events only.
CREATE OR REPLACE VIEW v_hard_bounces AS
SELECT
  recipient,
  recipient_domain,
  sending_domain,
  MIN(event_at)                         AS first_failed_at,
  MAX(event_at)                         AS last_failed_at,
  COUNT(*)                              AS fail_events,
  SUBSTRING_INDEX(GROUP_CONCAT(smtp_code    ORDER BY event_at DESC SEPARATOR '|'), '|', 1) AS last_smtp_code,
  SUBSTRING_INDEX(GROUP_CONCAT(LEFT(smtp_message, 120) ORDER BY event_at DESC SEPARATOR '|'), '|', 1) AS last_reason
FROM mailgun_events
WHERE event_type = 'failed' AND severity = 'permanent' AND bounce_type = 'hard'
GROUP BY recipient, recipient_domain, sending_domain;
