-- Run once on the staging MySQL as root (127.0.0.1:3306). Creates the project's own database and user.
-- Replace <STRONG_PASSWORD> (24+ random chars). Use a password that is NOT the root password.
-- Nothing here touches `operators`, `aggregator` or any other database.

CREATE DATABASE IF NOT EXISTS email_intelligence
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

CREATE USER IF NOT EXISTS 'email_intel'@'localhost'  IDENTIFIED BY '<STRONG_PASSWORD>';
CREATE USER IF NOT EXISTS 'email_intel'@'127.0.0.1'  IDENTIFIED BY '<STRONG_PASSWORD>';
-- If the user already exists with an unknown password, reset it instead:
-- ALTER USER 'email_intel'@'localhost' IDENTIFIED BY '<STRONG_PASSWORD>';
-- ALTER USER 'email_intel'@'127.0.0.1' IDENTIFIED BY '<STRONG_PASSWORD>';

GRANT ALL PRIVILEGES ON email_intelligence.* TO 'email_intel'@'localhost';
GRANT ALL PRIVILEGES ON email_intelligence.* TO 'email_intel'@'127.0.0.1';

-- Check:
-- SHOW GRANTS FOR 'email_intel'@'localhost';
