-- Restricted beta only. No raw invite, device token, memo, holdings or plaintext
-- report is stored. Apply explicitly before enabling reports on the Worker.
CREATE TABLE IF NOT EXISTS report_beta_invites (
  invite_hash TEXT PRIMARY KEY,
  token_hash TEXT UNIQUE,
  expires_at TEXT NOT NULL,
  redeemed_at TEXT,
  revoked_at TEXT
);
CREATE TABLE IF NOT EXISTS report_auth_attempts (
  day TEXT NOT NULL,
  identity TEXT NOT NULL,
  attempts INTEGER NOT NULL CHECK (attempts > 0),
  PRIMARY KEY (day, identity)
);
CREATE TABLE IF NOT EXISTS report_requests (
  subject_hash TEXT NOT NULL,
  request_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  month TEXT NOT NULL,
  day TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('running', 'done', 'failed', 'unknown')),
  generated INTEGER NOT NULL DEFAULT 0 CHECK (generated IN (0, 1)),
  cost_microusd INTEGER NOT NULL CHECK (cost_microusd >= 0),
  response_cipher TEXT,
  cache_expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (subject_hash, request_id)
);
CREATE INDEX IF NOT EXISTS report_requests_month ON report_requests (month);
CREATE INDEX IF NOT EXISTS report_requests_subject_month ON report_requests (subject_hash, month);
CREATE INDEX IF NOT EXISTS report_requests_subject_day ON report_requests (subject_hash, day);
CREATE INDEX IF NOT EXISTS report_requests_expiry ON report_requests (cache_expires_at);
