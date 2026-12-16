import pg from 'pg';

const { Pool } = pg;

/**
 * Installs idempotent PostgreSQL triggers preventing silent updates/deletes on
 * finalized financial records and append-only ledger/audit tables, plus
 * multi-tenant Row-Level Security (RLS) when app.current_company_id is set.
 *
 * Uses SQL_ADMIN_USER / SQL_ADMIN_PASSWORD (schema owner) when available and
 * safely no-ops if only the least-privilege runtime SQL_USER is configured.
 */
export async function ensureFinancialImmutabilityAndTenantRls(): Promise<{
  applied: boolean;
  reason?: string;
}> {
  const host = process.env.SQL_HOST;
  const adminUser = process.env.SQL_ADMIN_USER;
  const adminPassword = process.env.SQL_ADMIN_PASSWORD;
  const database = process.env.SQL_DB_NAME;

  if (!host || !adminUser || !adminPassword || !database) {
    return {
      applied: false,
      reason: 'SQL_ADMIN_USER credentials not set in runtime environment; skipping DDL trigger/RLS setup.',
    };
  }

  const adminPool = new Pool({
    host,
    user: adminUser,
    password: adminPassword,
    database,
    max: 2,
    connectionTimeoutMillis: 15000,
  });

  const client = await adminPool.connect();
  try {
    await client.query(`
      CREATE OR REPLACE FUNCTION thor_prevent_append_only_mutation()
      RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'Append-only financial/audit record in % cannot be modified or deleted', TG_TABLE_NAME
          USING ERRCODE = '42501';
      END;
      $$ LANGUAGE plpgsql;
    `);

    await client.query(`
      CREATE OR REPLACE FUNCTION thor_prevent_global_audit_delete()
      RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'Audit/idempotency record in % cannot be deleted', TG_TABLE_NAME
          USING ERRCODE = '42501';
      END;
      $$ LANGUAGE plpgsql;
    `);

    await client.query(`
      CREATE OR REPLACE FUNCTION thor_prevent_finalized_payment_mutation()
      RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'Financial payment record % cannot be deleted', OLD.id USING ERRCODE = '42501';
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
            RAISE EXCEPTION 'Finalized payment transaction % (%) is immutable', OLD.id, OLD.status
              USING ERRCODE = '42501';
          END IF;
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);

    await client.query(`
      CREATE OR REPLACE FUNCTION thor_prevent_finalized_invoice_mutation()
      RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'Invoice % cannot be deleted', OLD.invoice_number USING ERRCODE = '42501';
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
            RAISE EXCEPTION 'Finalized invoice % (%) is immutable', OLD.invoice_number, OLD.status
              USING ERRCODE = '42501';
          END IF;
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);

    await client.query(`
      CREATE OR REPLACE FUNCTION thor_prevent_settled_payout_mutation()
      RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'Payout transfer % cannot be deleted', OLD.reference USING ERRCODE = '42501';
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
            RAISE EXCEPTION 'Settled payout transfer % is immutable', OLD.reference
              USING ERRCODE = '42501';
          END IF;
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);

    const appendOnlyTables = ['ledger_entries', 'subscription_history'];
    for (const tableName of appendOnlyTables) {
      await client.query(`DROP TRIGGER IF EXISTS trg_${tableName}_immutable ON ${tableName};`);
      await client.query(`
        CREATE TRIGGER trg_${tableName}_immutable
        BEFORE UPDATE OR DELETE ON ${tableName}
        FOR EACH ROW EXECUTE FUNCTION thor_prevent_append_only_mutation();
      `);
    }

    await client.query(
      `DROP TRIGGER IF EXISTS trg_payment_transactions_immutable ON payment_transactions;`
    );
    await client.query(`
      CREATE TRIGGER trg_payment_transactions_immutable
      BEFORE UPDATE OR DELETE ON payment_transactions
      FOR EACH ROW EXECUTE FUNCTION thor_prevent_finalized_payment_mutation();
    `);

    await client.query(`DROP TRIGGER IF EXISTS trg_invoices_immutable ON invoices;`);
    await client.query(`
      CREATE TRIGGER trg_invoices_immutable
      BEFORE UPDATE OR DELETE ON invoices
      FOR EACH ROW EXECUTE FUNCTION thor_prevent_finalized_invoice_mutation();
    `);

    await client.query(`DROP TRIGGER IF EXISTS trg_payout_transfers_immutable ON payout_transfers;`);
    await client.query(`
      CREATE TRIGGER trg_payout_transfers_immutable
      BEFORE UPDATE OR DELETE ON payout_transfers
      FOR EACH ROW EXECUTE FUNCTION thor_prevent_settled_payout_mutation();
    `);

    await client.query(`DROP TRIGGER IF EXISTS trg_webhook_events_no_delete ON webhook_events;`);
    await client.query(`
      CREATE TRIGGER trg_webhook_events_no_delete
      BEFORE DELETE ON webhook_events
      FOR EACH ROW EXECUTE FUNCTION thor_prevent_global_audit_delete();
    `);

    await client.query(
      `DROP TRIGGER IF EXISTS trg_schema_migrations_log_no_delete ON schema_migrations_log;`
    );
    await client.query(`
      CREATE TRIGGER trg_schema_migrations_log_no_delete
      BEFORE DELETE ON schema_migrations_log
      FOR EACH ROW EXECUTE FUNCTION thor_prevent_global_audit_delete();
    `);

    const tenantTables = [
      'users',
      'projects',
      'she_allocations',
      'she_records',
      'stored_files',
      'incidents',
      'capas',
      'work_hours_logs',
      'tasks',
      'training_stats',
      'activities',
      'customers',
      'subscriptions',
      'invoices',
      'payment_transactions',
      'payment_attempts',
      'subscription_history',
      'ledger_entries',
      'pending_checkouts',
      'payout_transfers',
    ];

    for (const tableName of tenantTables) {
      await client.query(`ALTER TABLE ${tableName} ENABLE ROW LEVEL SECURITY;`);
      await client.query(`ALTER TABLE ${tableName} FORCE ROW LEVEL SECURITY;`);
      await client.query(`DROP POLICY IF EXISTS thor_tenant_isolation ON ${tableName};`);
      await client.query(`
        CREATE POLICY thor_tenant_isolation ON ${tableName}
        USING (
          current_setting('app.platform_bypass', true) = 'true'
          OR (
            NULLIF(current_setting('app.current_company_id', true), '') IS NOT NULL
            AND company_id = current_setting('app.current_company_id', true)
          )
        )
        WITH CHECK (
          current_setting('app.platform_bypass', true) = 'true'
          OR (
            NULLIF(current_setting('app.current_company_id', true), '') IS NOT NULL
            AND company_id = current_setting('app.current_company_id', true)
          )
        );
      `);
    }

    await client.query(`ALTER TABLE companies ENABLE ROW LEVEL SECURITY;`);
    await client.query(`ALTER TABLE companies FORCE ROW LEVEL SECURITY;`);
    await client.query(`DROP POLICY IF EXISTS thor_tenant_isolation ON companies;`);
    await client.query(`
      CREATE POLICY thor_tenant_isolation ON companies
      USING (
        current_setting('app.platform_bypass', true) = 'true'
        OR (
          NULLIF(current_setting('app.current_company_id', true), '') IS NOT NULL
          AND id = current_setting('app.current_company_id', true)
        )
      )
      WITH CHECK (
        current_setting('app.platform_bypass', true) = 'true'
        OR (
          NULLIF(current_setting('app.current_company_id', true), '') IS NOT NULL
          AND id = current_setting('app.current_company_id', true)
        )
      );
    `);

    await client.query(`ALTER TABLE announcements ENABLE ROW LEVEL SECURITY;`);
    await client.query(`ALTER TABLE announcements FORCE ROW LEVEL SECURITY;`);
    await client.query(`DROP POLICY IF EXISTS thor_tenant_isolation ON announcements;`);
    await client.query(`
      CREATE POLICY thor_tenant_isolation ON announcements
      USING (
        current_setting('app.platform_bypass', true) = 'true'
        OR company_id IS NULL
        OR (
          NULLIF(current_setting('app.current_company_id', true), '') IS NOT NULL
          AND company_id = current_setting('app.current_company_id', true)
        )
      )
      WITH CHECK (
        current_setting('app.platform_bypass', true) = 'true'
        OR (
          NULLIF(current_setting('app.current_company_id', true), '') IS NOT NULL
          AND company_id = current_setting('app.current_company_id', true)
        )
      );
    `);

    return { applied: true };
  } catch (err) {
    console.warn('[Database] Non-fatal warning applying triggers/RLS:', err);
    return {
      applied: false,
      reason: err instanceof Error ? err.message : 'Unable to apply triggers/RLS',
    };
  } finally {
    client.release();
    await adminPool.end();
  }
}
