-- Optional scheduled preparation only. One slot per operator-selected ticker.
-- Never store reports, user requests, model output or provider credentials here.
CREATE TABLE IF NOT EXISTS report_public_evidence (
  stock_key TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL CHECK(length(fingerprint) = 64),
  collected_ms INTEGER NOT NULL,
  evidence TEXT NOT NULL CHECK(length(CAST(evidence AS BLOB)) <= 512000)
);
