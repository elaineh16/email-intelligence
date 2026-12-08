-- Durable record of every verified webhook delivery. The receiver only inserts here and returns 200;
-- the worker turns receipts into mailgun_events rows and retries failures.
CREATE TABLE mailgun_webhook_receipts (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  received_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  token            VARCHAR(128) NOT NULL,          -- Mailgun signature token: unique, so replays/duplicates are rejected
  sig_timestamp    BIGINT NOT NULL,                -- Mailgun signature timestamp (unix seconds)
  signature_valid  TINYINT(1) NOT NULL DEFAULT 1,  -- only verified deliveries are stored
  status           ENUM('received','processed','failed') NOT NULL DEFAULT 'received',
  attempts         INT NOT NULL DEFAULT 0,
  next_attempt_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_error       VARCHAR(500) NULL,
  event_key        VARCHAR(128) NULL,
  raw_payload      JSON NOT NULL,
  processed_at     DATETIME(3) NULL,
  UNIQUE KEY uq_receipt_token (token),
  KEY ix_receipt_work (status, next_attempt_at),
  KEY ix_receipt_received (received_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
