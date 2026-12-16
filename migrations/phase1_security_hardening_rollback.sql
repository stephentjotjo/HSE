-- ============================================================================
-- THOR_ISO SA — PHASE 1 SECURITY HARDENING ROLLBACK SCRIPT
-- ============================================================================
-- Use ONLY if an operator needs to revert phase1_security_hardening.sql cleanly
-- after a verified backup/snapshot. Preserves all customer & billing records.
-- ============================================================================

BEGIN;

-- 1. Restore pre-Phase-1 role memberships if needed
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ai_studio_app_user') THEN
    GRANT pg_read_all_data TO ai_studio_app_user;
    GRANT pg_write_all_data TO ai_studio_app_user;
    ALTER ROLE ai_studio_app_user NOBYPASSRLS;
  END IF;
END
$$;

-- 2. Remove global delete guards added in Phase 1
DROP TRIGGER IF EXISTS trg_webhook_events_no_delete ON webhook_events;
DROP TRIGGER IF EXISTS trg_schema_migrations_log_no_delete ON schema_migrations_log;
DROP FUNCTION IF EXISTS thor_prevent_global_audit_delete();

-- 3. Remove FORCE ROW LEVEL SECURITY (retaining ENABLE ROW LEVEL SECURITY)
ALTER TABLE activities NO FORCE ROW LEVEL SECURITY;
ALTER TABLE announcements NO FORCE ROW LEVEL SECURITY;
ALTER TABLE capas NO FORCE ROW LEVEL SECURITY;
ALTER TABLE companies NO FORCE ROW LEVEL SECURITY;
ALTER TABLE customers NO FORCE ROW LEVEL SECURITY;
ALTER TABLE incidents NO FORCE ROW LEVEL SECURITY;
ALTER TABLE invoices NO FORCE ROW LEVEL SECURITY;
ALTER TABLE ledger_entries NO FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_attempts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_transactions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE payout_transfers NO FORCE ROW LEVEL SECURITY;
ALTER TABLE pending_checkouts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE projects NO FORCE ROW LEVEL SECURITY;
ALTER TABLE she_allocations NO FORCE ROW LEVEL SECURITY;
ALTER TABLE she_records NO FORCE ROW LEVEL SECURITY;
ALTER TABLE stored_files NO FORCE ROW LEVEL SECURITY;
ALTER TABLE subscription_history NO FORCE ROW LEVEL SECURITY;
ALTER TABLE subscriptions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tasks NO FORCE ROW LEVEL SECURITY;
ALTER TABLE training_stats NO FORCE ROW LEVEL SECURITY;
ALTER TABLE users NO FORCE ROW LEVEL SECURITY;
ALTER TABLE work_hours_logs NO FORCE ROW LEVEL SECURITY;

-- 4. Drop Phase 1 auth state tables & additive customer metadata columns
DROP TABLE IF EXISTS ephemeral_auth_tokens;
DROP TABLE IF EXISTS auth_rate_limits;
DROP TABLE IF EXISTS revoked_tokens;

ALTER TABLE customers DROP COLUMN IF EXISTS bank_reverification_required;
ALTER TABLE customers DROP COLUMN IF EXISTS encryption_key_version;

COMMIT;
