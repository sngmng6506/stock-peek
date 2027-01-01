-- Apply after 0002 and 0003. Only the authenticated Pro route sets pro:<user UUID>.
-- D1 executes the credit movement and the report write in the same statement.
-- The credit ledger contains no report body, device token, or memo.
CREATE TRIGGER IF NOT EXISTS pro_report_reserve
AFTER INSERT ON report_requests
WHEN NEW.subject_hash LIKE 'pro:%' AND NEW.state = 'running'
BEGIN
  SELECT CASE WHEN COALESCE((SELECT SUM(amount) FROM credit_ledger
    WHERE user_id = substr(NEW.subject_hash, 5)), 0) < 1
    THEN RAISE(ABORT, 'ERR_CREDITS_INSUFFICIENT') END;
  INSERT INTO credit_ledger (id,user_id,kind,amount,ref,created_at)
  VALUES (lower(hex(randomblob(16))),substr(NEW.subject_hash,5),'reserve',-1,
    NEW.subject_hash || ':' || NEW.request_id,NEW.created_at);
END;

-- Includes stale running -> unknown. A late completion cannot settle a released job.
CREATE TRIGGER IF NOT EXISTS pro_report_finish
AFTER UPDATE OF state ON report_requests
WHEN OLD.subject_hash LIKE 'pro:%' AND OLD.state = 'running' AND NEW.state <> 'running'
BEGIN
  INSERT INTO credit_ledger (id,user_id,kind,amount,ref,created_at)
  VALUES (lower(hex(randomblob(16))),substr(OLD.subject_hash,5),
    CASE WHEN NEW.state='done' AND NEW.generated=1 THEN 'use' ELSE 'release' END,
    CASE WHEN NEW.state='done' AND NEW.generated=1 THEN 0 ELSE 1 END,
    OLD.subject_hash || ':' || OLD.request_id,NEW.updated_at);
END;
