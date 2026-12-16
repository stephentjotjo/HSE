-- ============================================================================
-- THOR_ISO SA — PHASE 1 COMMERCIAL SECURITY HARDENING MIGRATION
-- ============================================================================
-- DO NOT EXECUTE AGAINST PRODUCTION WITHOUT SEPARATE WRITTEN APPROVAL AND A
-- VERIFIED CLOUD SQL BACKUP / POINT-IN-TIME RECOVERY (PITR) SNAPSHOT.
--
-- Prerequisites:
--   1. Execute as PostgreSQL schema owner / DBA role (NOT ai_studio_app_user).
--   2. Verify automated backups + PITR are enabled before execution.
--   3. Test first against an isolated staging PostgreSQL database.
--
-- Target tables preserved intact (zero row deletions, zero key rotations).
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- PART A: Persistent Multi-Instance Authentication State Tables
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS revoked_tokens (
  jti text PRIMARY KEY,
  user_id text,
  revoked_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_revoked_tokens_expires
  ON revoked_tokens (expires_at);

CREATE TABLE IF NOT EXISTS auth_rate_limits (
  limit_key text PRIMARY KEY,
  failure_count integer NOT NULL DEFAULT 0,
  last_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz
);

CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_locked_until
  ON auth_rate_limits (locked_until);

CREATE TABLE IF NOT EXISTS ephemeral_auth_tokens (
  token_id text PRIMARY KEY,
  purpose text NOT NULL,
  user_id text NOT NULL,
  token_version integer NOT NULL DEFAULT 1,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ephemeral_auth_tokens_expires
  ON ephemeral_auth_tokens (expires_at);

-- ----------------------------------------------------------------------------
-- PART B: Additive Non-Destructive Customer Key Metadata Columns
-- Keeps existing encrypted_bank_account ciphertexts untouched (zero data loss).
-- ----------------------------------------------------------------------------

ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS encryption_key_version text;

ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS bank_reverification_required boolean NOT NULL DEFAULT false;

-- ----------------------------------------------------------------------------
-- PART C: FORCE ROW LEVEL SECURITY Across All 22 Tenant-Scoped Tables
-- Ensures table owners or future role changes still enforce RLS policies.
-- ----------------------------------------------------------------------------

ALTER TABLE activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE activities FORCE ROW LEVEL SECURITY;

ALTER TABLE announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE announcements FORCE ROW LEVEL SECURITY;

ALTER TABLE capas ENABLE ROW LEVEL SECURITY;
ALTER TABLE capas FORCE ROW LEVEL SECURITY;

ALTER TABLE companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE companies FORCE ROW LEVEL SECURITY;

ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers FORCE ROW LEVEL SECURITY;

ALTER TABLE incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE incidents FORCE ROW LEVEL SECURITY;

ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices FORCE ROW LEVEL SECURITY;

ALTER TABLE ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_entries FORCE ROW LEVEL SECURITY;

ALTER TABLE payment_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_attempts FORCE ROW LEVEL SECURITY;

ALTER TABLE payment_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_transactions FORCE ROW LEVEL SECURITY;

ALTER TABLE payout_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE payout_transfers FORCE ROW LEVEL SECURITY;

ALTER TABLE pending_checkouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE pending_checkouts FORCE ROW LEVEL SECURITY;

ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects FORCE ROW LEVEL SECURITY;

ALTER TABLE she_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE she_allocations FORCE ROW LEVEL SECURITY;

ALTER TABLE she_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE she_records FORCE ROW LEVEL SECURITY;

ALTER TABLE stored_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE stored_files FORCE ROW LEVEL SECURITY;

ALTER TABLE subscription_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_history FORCE ROW LEVEL SECURITY;

ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions FORCE ROW LEVEL SECURITY;

ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE tasks FORCE ROW LEVEL SECURITY;

ALTER TABLE training_stats ENABLE ROW LEVEL SECURITY;
ALTER TABLE training_stats FORCE ROW LEVEL SECURITY;

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;

ALTER TABLE work_hours_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE work_hours_logs FORCE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- PART D: Hardened Financial Immutability Triggers & Audit Table Guards
-- Locks all core financial, VAT, payout, and audit trail columns after finality.
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION thor_prevent_append_only_mutation()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Append-only financial/audit record in % cannot be modified or deleted', TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION thor_prevent_global_audit_delete()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Audit/idempotency record in % cannot be deleted', TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION thor_prevent_finalized_payment_mutation()
RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Financial payment record % cannot be deleted', OLD.id
      USING ERRCODE = '42501';
  END IF;

  IF OLD.status IN ('PAID', 'FAILED', 'REFUNDED') THEN
    IF NEW.id IS DISTINCT FROM OLD.id
      OR NEW.invoice_id IS DISTINCT FROM OLD.invoice_id
      OR NEW.invoice_number IS DISTINCT FROM OLD.invoice_number
      OR NEW.company_id IS DISTINCT FROM OLD.company_id
      OR NEW.company_name IS DISTINCT FROM OLD.company_name
      OR NEW.subscription_id IS DISTINCT FROM OLD.subscription_id
      OR NEW.plan_id IS DISTINCT FROM OLD.plan_id
      OR NEW.plan_name IS DISTINCT FROM OLD.plan_name
      OR NEW.billing_interval IS DISTINCT FROM OLD.billing_interval
      OR NEW.purpose IS DISTINCT FROM OLD.purpose
      OR NEW.amount_cents IS DISTINCT FROM OLD.amount_cents
      OR NEW.currency IS DISTINCT FROM OLD.currency
      OR NEW.billing_date IS DISTINCT FROM OLD.billing_date
      OR NEW.period_label IS DISTINCT FROM OLD.period_label
      OR NEW.status IS DISTINCT FROM OLD.status
      OR NEW.payment_method_summary IS DISTINCT FROM OLD.payment_method_summary
      OR NEW.payment_reference IS DISTINCT FROM OLD.payment_reference
      OR NEW.gateway_provider IS DISTINCT FROM OLD.gateway_provider
      OR NEW.gateway_transaction_id IS DISTINCT FROM OLD.gateway_transaction_id
      OR NEW.eft_proof_reference IS DISTINCT FROM OLD.eft_proof_reference
      OR NEW.verified_by_master_at IS DISTINCT FROM OLD.verified_by_master_at
      OR NEW.created_at IS DISTINCT FROM OLD.created_at
      OR (
        OLD.payout_transfer_id IS NOT NULL
        AND NEW.payout_transfer_id IS DISTINCT FROM OLD.payout_transfer_id
      ) THEN
      RAISE EXCEPTION 'Finalized payment transaction % (%) financial/audit fields are immutable',
        OLD.id, OLD.status
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION thor_prevent_finalized_invoice_mutation()
RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Invoice % cannot be deleted', OLD.invoice_number
      USING ERRCODE = '42501';
  END IF;

  IF OLD.status IN ('PAID', 'VOID') THEN
    IF NEW.id IS DISTINCT FROM OLD.id
      OR NEW.invoice_number IS DISTINCT FROM OLD.invoice_number
      OR NEW.company_id IS DISTINCT FROM OLD.company_id
      OR NEW.subscription_id IS DISTINCT FROM OLD.subscription_id
      OR NEW.plan_id IS DISTINCT FROM OLD.plan_id
      OR NEW.plan_name IS DISTINCT FROM OLD.plan_name
      OR NEW.billing_interval IS DISTINCT FROM OLD.billing_interval
      OR NEW.period_start IS DISTINCT FROM OLD.period_start
      OR NEW.period_end IS DISTINCT FROM OLD.period_end
      OR NEW.period_label IS DISTINCT FROM OLD.period_label
      OR NEW.subtotal_cents IS DISTINCT FROM OLD.subtotal_cents
      OR NEW.vat_rate_percent IS DISTINCT FROM OLD.vat_rate_percent
      OR NEW.vat_cents IS DISTINCT FROM OLD.vat_cents
      OR NEW.total_cents IS DISTINCT FROM OLD.total_cents
      OR NEW.currency IS DISTINCT FROM OLD.currency
      OR NEW.status IS DISTINCT FROM OLD.status
      OR NEW.due_date IS DISTINCT FROM OLD.due_date
      OR NEW.paid_at IS DISTINCT FROM OLD.paid_at
      OR NEW.line_items IS DISTINCT FROM OLD.line_items
      OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Finalized invoice % (%) financial/audit fields are immutable',
        OLD.invoice_number, OLD.status
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION thor_prevent_settled_payout_mutation()
RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Payout transfer % cannot be deleted', OLD.reference
      USING ERRCODE = '42501';
  END IF;

  IF OLD.status = 'TRANSFERRED' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
      OR NEW.reference IS DISTINCT FROM OLD.reference
      OR NEW.amount_cents IS DISTINCT FROM OLD.amount_cents
      OR NEW.currency IS DISTINCT FROM OLD.currency
      OR NEW.company_id IS DISTINCT FROM OLD.company_id
      OR NEW.company_name IS DISTINCT FROM OLD.company_name
      OR NEW.billing_transaction_id IS DISTINCT FROM OLD.billing_transaction_id
      OR NEW.destination_bank_name IS DISTINCT FROM OLD.destination_bank_name
      OR NEW.destination_account_masked IS DISTINCT FROM OLD.destination_account_masked
      OR NEW.status IS DISTINCT FROM OLD.status
      OR NEW.initiated_at IS DISTINCT FROM OLD.initiated_at
      OR NEW.settled_at IS DISTINCT FROM OLD.settled_at THEN
      RAISE EXCEPTION 'Settled payout transfer % financial/audit fields are immutable', OLD.reference
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_ledger_entries_immutable ON ledger_entries;
CREATE TRIGGER trg_ledger_entries_immutable
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION thor_prevent_append_only_mutation();

DROP TRIGGER IF EXISTS trg_subscription_history_immutable ON subscription_history;
CREATE TRIGGER trg_subscription_history_immutable
  BEFORE UPDATE OR DELETE ON subscription_history
  FOR EACH ROW EXECUTE FUNCTION thor_prevent_append_only_mutation();

DROP TRIGGER IF EXISTS trg_payment_transactions_immutable ON payment_transactions;
CREATE TRIGGER trg_payment_transactions_immutable
  BEFORE UPDATE OR DELETE ON payment_transactions
  FOR EACH ROW EXECUTE FUNCTION thor_prevent_finalized_payment_mutation();

DROP TRIGGER IF EXISTS trg_invoices_immutable ON invoices;
CREATE TRIGGER trg_invoices_immutable
  BEFORE UPDATE OR DELETE ON invoices
  FOR EACH ROW EXECUTE FUNCTION thor_prevent_finalized_invoice_mutation();

DROP TRIGGER IF EXISTS trg_payout_transfers_immutable ON payout_transfers;
CREATE TRIGGER trg_payout_transfers_immutable
  BEFORE UPDATE OR DELETE ON payout_transfers
  FOR EACH ROW EXECUTE FUNCTION thor_prevent_settled_payout_mutation();

DROP TRIGGER IF EXISTS trg_webhook_events_no_delete ON webhook_events;
CREATE TRIGGER trg_webhook_events_no_delete
  BEFORE DELETE ON webhook_events
  FOR EACH ROW EXECUTE FUNCTION thor_prevent_global_audit_delete();

DROP TRIGGER IF EXISTS trg_schema_migrations_log_no_delete ON schema_migrations_log;
CREATE TRIGGER trg_schema_migrations_log_no_delete
  BEFORE DELETE ON schema_migrations_log
  FOR EACH ROW EXECUTE FUNCTION thor_prevent_global_audit_delete();

-- ----------------------------------------------------------------------------
-- PART E: Explicit Least-Privilege Database Role Grants (ai_studio_app_user)
-- Removes broad pg_read_all_data / pg_write_all_data memberships and assigns
-- granular per-table privileges while preserving NOBYPASSRLS.
-- ----------------------------------------------------------------------------

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ai_studio_app_user') THEN
    REVOKE pg_read_all_data FROM ai_studio_app_user;
    REVOKE pg_write_all_data FROM ai_studio_app_user;
    ALTER ROLE ai_studio_app_user NOBYPASSRLS;

    GRANT USAGE ON SCHEMA public TO ai_studio_app_user;

    -- Append-only ledger & audit tables: SELECT + INSERT only (never UPDATE or DELETE)
    REVOKE ALL ON TABLE ledger_entries, subscription_history FROM ai_studio_app_user;
    GRANT SELECT, INSERT ON TABLE ledger_entries, subscription_history TO ai_studio_app_user;

    -- Financial state tables & immutable audit logs: SELECT + INSERT + UPDATE only (never DELETE)
    REVOKE ALL ON TABLE invoices, payment_transactions, payout_transfers, webhook_events, schema_migrations_log
      FROM ai_studio_app_user;
    GRANT SELECT, INSERT, UPDATE ON TABLE invoices, payment_transactions, payout_transfers, webhook_events, schema_migrations_log
      TO ai_studio_app_user;

    -- Operational tenant-scoped tables (protected by FORCE ROW LEVEL SECURITY)
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      activities,
      announcements,
      capas,
      companies,
      customers,
      incidents,
      payment_attempts,
      pending_checkouts,
      projects,
      she_allocations,
      she_records,
      stored_files,
      subscriptions,
      tasks,
      training_stats,
      users,
      work_hours_logs
      TO ai_studio_app_user;

    -- Persistent authentication state tables (Phase 1)
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      revoked_tokens,
      auth_rate_limits,
      ephemeral_auth_tokens
      TO ai_studio_app_user;

    -- Global configuration & template tables
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      deleted_audit_ids,
      owner_bank_accounts,
      she_templates,
      subscription_plans,
      system_settings
      TO ai_studio_app_user;
  END IF;
END
$$;

INSERT INTO schema_migrations_log (id, migration_name, checksum)
VALUES (
  'mig-phase1-security-hardening-v1',
  'phase1_security_hardening_v1',
  'phase1-force-rls-triggers-auth-store-grants'
)
ON CONFLICT (migration_name) DO NOTHING;

COMMIT;
