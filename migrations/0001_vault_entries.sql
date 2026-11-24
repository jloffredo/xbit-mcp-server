CREATE TABLE vault_entries (
  id              BIGINT UNSIGNED  NOT NULL AUTO_INCREMENT PRIMARY KEY,
  dcm_user_id     INT UNSIGNED     NOT NULL,
  token_hash      BINARY(32)       NOT NULL,
  key_ciphertext  VARBINARY(2048)  NOT NULL,
  key_iv          BINARY(12)       NOT NULL,
  key_tag         BINARY(16)       NOT NULL,
  master_key_id   SMALLINT UNSIGNED NOT NULL,
  created_at      DATETIME(3)      NOT NULL,
  key_updated_at  DATETIME(3)      NOT NULL,
  token_issued_at DATETIME(3)      NOT NULL,
  last_used_at    DATETIME(3)      NULL,
  UNIQUE KEY uq_vault_dcm_user (dcm_user_id),
  UNIQUE KEY uq_vault_token_hash (token_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
