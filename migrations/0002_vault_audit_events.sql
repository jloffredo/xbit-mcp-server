CREATE TABLE vault_audit_events (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  dcm_user_id INT UNSIGNED    NOT NULL,
  event       ENUM('created','key_replaced','token_reissued','revoked','expired') NOT NULL,
  occurred_at DATETIME(3)     NOT NULL,
  KEY ix_vault_audit_user (dcm_user_id, occurred_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
