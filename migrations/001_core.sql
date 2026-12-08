-- Core tables for the Mailgun import. All timestamps are UTC.

CREATE TABLE mailgun_messages (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  message_id      VARCHAR(255) NOT NULL,
  recipient       VARCHAR(320) NOT NULL,
  sender          VARCHAR(320) NULL,
  subject         VARCHAR(998) NULL,
  sending_domain  VARCHAR(255) NOT NULL,
  tags            JSON NULL,
  first_seen_at   DATETIME(3) NOT NULL,
  UNIQUE KEY uq_message (message_id, recipient),
  KEY ix_msg_domain_seen (sending_domain, first_seen_at),
  KEY ix_msg_recipient (recipient)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE mailgun_events (
  id                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  event_key           VARCHAR(128) NOT NULL,
  message_id          VARCHAR(255) NULL,
  event_type          VARCHAR(40) NOT NULL,
  recipient           VARCHAR(320) NOT NULL,
  recipient_domain    VARCHAR(255) NULL,
  recipient_provider  VARCHAR(64) NULL,
  sending_domain      VARCHAR(255) NOT NULL,
  event_at            DATETIME(3) NOT NULL,
  severity            VARCHAR(16) NULL,
  smtp_code           SMALLINT NULL,
  bounce_type         VARCHAR(32) NULL,
  smtp_message        TEXT NULL,
  mx_host             VARCHAR(255) NULL,
  is_bot              TINYINT(1) NULL,
  client_ip           VARCHAR(64) NULL,
  url                 TEXT NULL,
  tags                JSON NULL,
  payload             JSON NOT NULL,
  source              ENUM('import','webhook','reconcile') NOT NULL,
  ingested_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_event_key (event_key),
  KEY ix_ev_recipient_at (recipient, event_at),
  KEY ix_ev_message (message_id),
  KEY ix_ev_domain_type_at (sending_domain, event_type, event_at),
  KEY ix_ev_type_at (event_type, event_at),
  KEY ix_ev_at (event_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE mailgun_sync_state (
  id                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  job_key             VARCHAR(190) NOT NULL,
  job_type            VARCHAR(32) NOT NULL,
  domain              VARCHAR(255) NULL,
  event_filter        VARCHAR(255) NULL,
  window_start        DATETIME(3) NOT NULL,
  window_end          DATETIME(3) NOT NULL,
  cursor_token        TEXT NULL,
  last_event_at       DATETIME(3) NULL,
  status              ENUM('running','completed','failed') NOT NULL DEFAULT 'running',
  pages               INT NOT NULL DEFAULT 0,
  fetched             BIGINT NOT NULL DEFAULT 0,
  inserted            BIGINT NOT NULL DEFAULT 0,
  duplicates          BIGINT NOT NULL DEFAULT 0,
  failed              BIGINT NOT NULL DEFAULT 0,
  consecutive_failures INT NOT NULL DEFAULT 0,
  last_error          TEXT NULL,
  started_at          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_job (job_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
