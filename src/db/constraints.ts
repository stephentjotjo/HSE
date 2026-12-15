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
      CREATE OR REPLACE FUNCTION thor_prevent_finalized_payment_mutation()
      RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'Financial payment record % cannot be deleted', OLD.id USING ERRCODE = '42501';
        END IF;
        IF OLD.status IN ('PAID', 'FAILED', 'REFUNDED') THEN
          IF NEW.amount_cents IS DISTINCT FROM OLD.amount_cents
            OR NEW.currency IS DISTINCT FROM OLD.currency
            OR NEW.company_id IS DISTINCT FROM OLD.company_id
            OR NEW.status IS DISTINCT FROM OLD.status
            OR NEW.payment_reference IS DISTINCT FROM OLD.payment_reference
            OR NEW.gateway_transaction_id IS DISTINCT FROM OLD.gateway_transaction_id THEN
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
          IF NEW.subtotal_cents IS DISTINCT FROM OLD.subtotal_cents
            OR NEW.vat_cents IS DISTINCT FROM OLD.vat_cents
            OR NEW.total_cents IS DISTINCT FROM OLD.total_cents
            OR NEW.status IS DISTINCT FROM OLD.status
            OR NEW.invoice_number IS DISTINCT FROM OLD.invoice_number
            OR NEW.company_id IS DISTINCT FROM OLD.company_id THEN
            RAISE EXCEPTION 'Finalized invoice % (%) is immutable', OLD.invoice_number, OLD.status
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

    const tenantTables = [
      'projects',
      'she_allocations',
      'she_records',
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
    ];

    for (const tableName of tenantTables) {
      await client.query(`ALTER TABLE ${tableName} ENABLE ROW LEVEL SECURITY;`);
      await client.query(`DROP POLICY IF EXISTS thor_tenant_isolation ON ${tableName};`);
      await client.query(`
        CREATE POLICY thor_tenant_isolation ON ${tableName}
        USING (
          NULLIF(current_setting('app.current_company_id', true), '') IS NULL
          OR company_id = current_setting('app.current_company_id', true)
        )
        WITH CHECK (
          NULLIF(current_setting('app.current_company_id', true), '') IS NULL
          OR company_id = current_setting('app.current_company_id', true)
        );
      `);
    }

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
