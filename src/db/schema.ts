import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgPolicy,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

const tenantCompanyIdRlsPolicy = () =>
  pgPolicy('thor_tenant_isolation', {
    as: 'permissive',
    for: 'all',
    to: 'public',
    using: sql`(current_setting('app.platform_bypass', true) = 'true' OR (NULLIF(current_setting('app.current_company_id', true), '') IS NOT NULL AND company_id = current_setting('app.current_company_id', true)))`,
    withCheck: sql`(current_setting('app.platform_bypass', true) = 'true' OR (NULLIF(current_setting('app.current_company_id', true), '') IS NOT NULL AND company_id = current_setting('app.current_company_id', true)))`,
  });

export const companies = pgTable(
  'companies',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    registrationNumber: text('registration_number').notNull().default(''),
    industry: text('industry').notNull().default(''),
    status: text('status').notNull().default('ACTIVE'),
    createdAt: text('created_at').notNull(),
    subscriptionPlan: text('subscription_plan').notNull().default('BASIC'),
    maxSites: integer('max_sites'),
    monthlyPrice: integer('monthly_price').notNull().default(499),
    billingStatus: text('billing_status').notNull().default('PENDING_PAYMENT'),
    trialStartedAt: text('trial_started_at'),
    trialEndsAt: text('trial_ends_at'),
    trialUsed: boolean('trial_used').notNull().default(false),
    registeredByUserId: text('registered_by_user_id'),
    permanentResidence: boolean('permanent_residence').notNull().default(false),
    paidAt: text('paid_at'),
    canceledAt: text('canceled_at'),
    autoSuspendedAt: text('auto_suspended_at'),
    suspensionReason: text('suspension_reason'),
    autoSuspendedForNonPayment: boolean('auto_suspended_for_non_payment').notNull().default(false),
  },
  (table) => [
    index('idx_companies_status').on(table.status),
    index('idx_companies_billing_status').on(table.billingStatus),
    pgPolicy('thor_tenant_isolation', {
      as: 'permissive',
      for: 'all',
      to: 'public',
      using: sql`(current_setting('app.platform_bypass', true) = 'true' OR (NULLIF(current_setting('app.current_company_id', true), '') IS NOT NULL AND id = current_setting('app.current_company_id', true)))`,
      withCheck: sql`(current_setting('app.platform_bypass', true) = 'true' OR (NULLIF(current_setting('app.current_company_id', true), '') IS NOT NULL AND id = current_setting('app.current_company_id', true)))`,
    }),
  ]
);

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    firebaseUid: text('firebase_uid'),
    role: text('role').notNull(),
    contractorAccessMode: text('contractor_access_mode'),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    companyName: text('company_name').notNull(),
    jobTitle: text('job_title').notNull().default(''),
    status: text('status').notNull().default('ACTIVE'),
    assignedProjectIds: jsonb('assigned_project_ids').$type<string[]>().notNull().default([]),
    passwordHash: text('password_hash').notNull().default(''),
    passwordClaimed: boolean('password_claimed').notNull().default(false),
    tokenVersion: integer('token_version').notNull().default(1),
    twoFactorEnabled: boolean('two_factor_enabled').notNull().default(false),
    twoFactorSecret: text('two_factor_secret'),
    twoFactorPendingSecret: text('two_factor_pending_secret'),
    twoFactorBackupHashes: jsonb('two_factor_backup_hashes').$type<string[]>().notNull().default([]),
    lastLoginAt: text('last_login_at'),
    permanentResidence: boolean('permanent_residence').notNull().default(false),
    autoSuspendedForNonPayment: boolean('auto_suspended_for_non_payment').notNull().default(false),
    suspendedReason: text('suspended_reason'),
    registeredAt: text('registered_at'),
  },
  (table) => [
    uniqueIndex('idx_users_email_unique').on(table.email),
    index('idx_users_company_id').on(table.companyId),
    index('idx_users_firebase_uid').on(table.firebaseUid),
    tenantCompanyIdRlsPolicy(),
  ]
);

export const projects = pgTable(
  'projects',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    code: text('code').notNull(),
    location: text('location').notNull().default(''),
    clientName: text('client_name').notNull().default(''),
    startDate: text('start_date').notNull(),
    endDate: text('end_date').notNull(),
    assignedContractorIds: jsonb('assigned_contractor_ids').$type<string[]>().notNull().default([]),
    status: text('status').notNull().default('ACTIVE'),
  },
  (table) => [index('idx_projects_company_id').on(table.companyId), tenantCompanyIdRlsPolicy()]
);

export const sheTemplates = pgTable('she_templates', {
  id: text('id').primaryKey(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  regulationRef: text('regulation_ref').notNull(),
  section: text('section').notNull(),
  required: boolean('required').notNull().default(true),
  critical: boolean('critical').notNull().default(false),
  defaultValidityDays: integer('default_validity_days'),
  description: text('description').notNull().default(''),
});

export const sheAllocations = pgTable(
  'she_allocations',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    contractorId: text('contractor_id').notNull(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    templateIds: jsonb('template_ids').$type<string[]>().notNull().default([]),
  },
  (table) => [
    index('idx_she_allocations_company_id').on(table.companyId),
    index('idx_she_allocations_project_contractor').on(table.projectId, table.contractorId),
    tenantCompanyIdRlsPolicy(),
  ]
);

export const sheRecords = pgTable(
  'she_records',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    contractorId: text('contractor_id').notNull(),
    templateId: text('template_id').notNull(),
    status: text('status').notNull(),
    expiryDate: text('expiry_date'),
    fileName: text('file_name'),
    fileMime: text('file_mime'),
    fileSize: integer('file_size'),
    storedFileId: text('stored_file_id'),
    uploadedBy: text('uploaded_by'),
    uploadedByName: text('uploaded_by_name'),
    uploadedAt: text('uploaded_at'),
    approvedBy: text('approved_by'),
    approvedAt: text('approved_at'),
    rejectionReason: text('rejection_reason'),
    notes: text('notes'),
    reviewedBy: text('reviewed_by'),
    reviewedAt: text('reviewed_at'),
    reviewComments: jsonb('review_comments').$type<Record<string, unknown>[]>().notNull().default([]),
  },
  (table) => [
    index('idx_she_records_company_project').on(table.companyId, table.projectId),
    index('idx_she_records_contractor').on(table.contractorId),
    tenantCompanyIdRlsPolicy(),
  ]
);

export const storedFiles = pgTable(
  'stored_files',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id'),
    originalName: text('original_name').notNull(),
    mimeType: text('mime_type').notNull(),
    size: integer('size').notNull(),
    diskName: text('disk_name').notNull(),
    sha256: text('sha256'),
    deduplicatedFromId: text('deduplicated_from_id'),
    uploadedAt: text('uploaded_at').notNull(),
  },
  (table) => [index('idx_stored_files_sha256').on(table.sha256), tenantCompanyIdRlsPolicy()]
);

export const incidents = pgTable(
  'incidents',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    projectId: text('project_id').notNull(),
    category: text('category').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    location: text('location').notNull().default(''),
    dateOccurred: text('date_occurred').notNull(),
    reportedBy: text('reported_by').notNull(),
    severity: text('severity').notNull(),
    status: text('status').notNull(),
  },
  (table) => [index('idx_incidents_company_id').on(table.companyId), tenantCompanyIdRlsPolicy()]
);

export const capas = pgTable(
  'capas',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    projectId: text('project_id').notNull(),
    title: text('title').notNull(),
    source: text('source').notNull().default(''),
    assignedTo: text('assigned_to').notNull(),
    dueDate: text('due_date').notNull(),
    status: text('status').notNull(),
    priority: text('priority').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_capas_company_id').on(table.companyId), tenantCompanyIdRlsPolicy()]
);

export const workHoursLogs = pgTable(
  'work_hours_logs',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    projectId: text('project_id').notNull(),
    periodLabel: text('period_label').notNull(),
    hoursWorked: integer('hours_worked').notNull(),
    headcount: integer('headcount').notNull(),
    submittedBy: text('submitted_by').notNull(),
    submittedAt: text('submitted_at').notNull(),
    submittedTime: text('submitted_time'),
  },
  (table) => [index('idx_work_hours_company_id').on(table.companyId), tenantCompanyIdRlsPolicy()]
);

export const tasks = pgTable(
  'tasks',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    projectId: text('project_id').notNull(),
    type: text('type').notNull(),
    title: text('title').notNull(),
    assignedTo: text('assigned_to').notNull(),
    dueDate: text('due_date').notNull(),
    status: text('status').notNull(),
  },
  (table) => [index('idx_tasks_company_id').on(table.companyId), tenantCompanyIdRlsPolicy()]
);

export const trainingStats = pgTable(
  'training_stats',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    projectId: text('project_id').notNull(),
    workerName: text('worker_name').notNull(),
    courseName: text('course_name').notNull(),
    status: text('status').notNull(),
    expiryDate: text('expiry_date'),
  },
  (table) => [index('idx_training_stats_company_id').on(table.companyId), tenantCompanyIdRlsPolicy()]
);

export const activities = pgTable(
  'activities',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    projectId: text('project_id').notNull(),
    type: text('type').notNull(),
    title: text('title').notNull(),
    details: text('details').notNull().default(''),
    recordedBy: text('recorded_by').notNull(),
    recordedAt: text('recorded_at').notNull(),
    recordedTime: text('recorded_time'),
    scoreOrOutcome: text('score_or_outcome').notNull(),
  },
  (table) => [index('idx_activities_company_id').on(table.companyId), tenantCompanyIdRlsPolicy()]
);

export const announcements = pgTable(
  'announcements',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id'),
    severity: text('severity').notNull(),
    title: text('title').notNull(),
    message: text('message').notNull(),
    category: text('category').notNull(),
    timestampLabel: text('timestamp_label').notNull(),
  },
  (table) => [
    index('idx_announcements_company_id').on(table.companyId),
    pgPolicy('thor_tenant_isolation', {
      as: 'permissive',
      for: 'all',
      to: 'public',
      using: sql`(current_setting('app.platform_bypass', true) = 'true' OR company_id IS NULL OR (NULLIF(current_setting('app.current_company_id', true), '') IS NOT NULL AND company_id = current_setting('app.current_company_id', true)))`,
      withCheck: sql`(current_setting('app.platform_bypass', true) = 'true' OR (NULLIF(current_setting('app.current_company_id', true), '') IS NOT NULL AND company_id = current_setting('app.current_company_id', true)))`,
    }),
  ]
);

export const systemSettings = pgTable('system_settings', {
  id: text('id').primaryKey(),
  platformName: text('platform_name').notNull(),
  autoExpiryEnabled: boolean('auto_expiry_enabled').notNull().default(true),
  requireAdminApprovalForContractors: boolean('require_admin_approval_for_contractors')
    .notNull()
    .default(true),
  expiryWarningDays: integer('expiry_warning_days').notNull().default(30),
  lastAutomatedBillingRunAt: text('last_automated_billing_run_at'),
  appVersion: text('app_version').notNull().default('1.3.0'),
  schemaVersion: integer('schema_version').notNull().default(3),
});

export const deletedAuditIds = pgTable(
  'deleted_audit_ids',
  {
    id: text('id').primaryKey(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('idx_deleted_audit_type_entity').on(table.entityType, table.entityId)]
);

// ============================================================================
// COMMERCIAL SAAS BILLING & IMMUTABLE FINANCIAL LEDGER TABLES
// ============================================================================

export const subscriptionPlans = pgTable('subscription_plans', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  planScope: text('plan_scope').notNull().default('COMPANY'),
  siteRangeLabel: text('site_range_label').notNull(),
  maxSites: integer('max_sites'),
  monthlyPriceCents: integer('monthly_price_cents').notNull(),
  annualPriceCents: integer('annual_price_cents').notNull(),
  currency: text('currency').notNull().default('ZAR'),
  description: text('description').notNull(),
  features: jsonb('features').$type<string[]>().notNull().default([]),
  isActive: boolean('is_active').notNull().default(true),
});

export const customers = pgTable(
  'customers',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    primaryUserId: text('primary_user_id'),
    customerType: text('customer_type').notNull().default('COMPANY'),
    legalName: text('legal_name').notNull(),
    billingEmail: text('billing_email').notNull(),
    vatNumber: text('vat_number'),
    registrationNumber: text('registration_number'),
    paymentMethodType: text('payment_method_type').notNull().default('EFT_MANDATE'),
    holderName: text('holder_name').notNull().default(''),
    brandOrBank: text('brand_or_bank').notNull().default(''),
    bankName: text('bank_name'),
    branchCode: text('branch_code'),
    accountType: text('account_type'),
    accountNumberMasked: text('account_number_masked'),
    encryptedBankAccount: jsonb('encrypted_bank_account').$type<Record<string, string> | null>(),
    last4: text('last4').notNull().default(''),
    billingDayOfMonth: integer('billing_day_of_month').notNull().default(1),
    mandateReference: text('mandate_reference').notNull().default(''),
    legalConsent: jsonb('legal_consent').$type<Record<string, unknown> | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('idx_customers_company_unique').on(table.companyId),
    tenantCompanyIdRlsPolicy(),
  ]
);

export const subscriptions = pgTable(
  'subscriptions',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    planId: text('plan_id')
      .notNull()
      .references(() => subscriptionPlans.id),
    billingInterval: text('billing_interval').notNull().default('MONTHLY'),
    status: text('status').notNull().default('PENDING_PAYMENT'),
    autoBillingEnabled: boolean('auto_billing_enabled').notNull().default(true),
    gatewayProvider: text('gateway_provider').notNull().default('MANUAL_EFT'),
    encryptedGatewayToken: jsonb('encrypted_gateway_token').$type<Record<string, string> | null>(),
    tokenLast4: text('token_last4'),
    pendingPlanId: text('pending_plan_id'),
    pendingInterval: text('pending_interval'),
    currentPeriodStart: timestamp('current_period_start', { withTimezone: true }),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
    nextBillingDate: text('next_billing_date'),
    lastBilledAt: text('last_billed_at'),
    trialStartedAt: text('trial_started_at'),
    trialEndsAt: text('trial_ends_at'),
    gracePeriodEndsAt: timestamp('grace_period_ends_at', { withTimezone: true }),
    retryCount: integer('retry_count').notNull().default(0),
    nextRetryAt: timestamp('next_retry_at', { withTimezone: true }),
    cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
    canceledAt: timestamp('canceled_at', { withTimezone: true }),
    cancellationReason: text('cancellation_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('idx_subscriptions_company_unique').on(table.companyId),
    index('idx_subscriptions_status_retry').on(table.status, table.nextRetryAt),
    tenantCompanyIdRlsPolicy(),
  ]
);

export const invoices = pgTable(
  'invoices',
  {
    id: text('id').primaryKey(),
    invoiceNumber: text('invoice_number').notNull(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    subscriptionId: text('subscription_id')
      .notNull()
      .references(() => subscriptions.id, { onDelete: 'restrict' }),
    planId: text('plan_id').notNull(),
    planName: text('plan_name').notNull(),
    billingInterval: text('billing_interval').notNull().default('MONTHLY'),
    periodStart: text('period_start').notNull(),
    periodEnd: text('period_end').notNull(),
    periodLabel: text('period_label').notNull(),
    subtotalCents: integer('subtotal_cents').notNull(),
    vatRatePercent: integer('vat_rate_percent').notNull().default(15),
    vatCents: integer('vat_cents').notNull(),
    totalCents: integer('total_cents').notNull(),
    currency: text('currency').notNull().default('ZAR'),
    status: text('status').notNull().default('OPEN'),
    dueDate: text('due_date').notNull(),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    lineItems: jsonb('line_items').$type<Record<string, unknown>[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('idx_invoices_number_unique').on(table.invoiceNumber),
    index('idx_invoices_company_id').on(table.companyId),
    tenantCompanyIdRlsPolicy(),
  ]
);

export const paymentTransactions = pgTable(
  'payment_transactions',
  {
    id: text('id').primaryKey(),
    invoiceId: text('invoice_id').references(() => invoices.id, { onDelete: 'restrict' }),
    invoiceNumber: text('invoice_number').notNull(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    companyName: text('company_name').notNull(),
    subscriptionId: text('subscription_id').references(() => subscriptions.id, {
      onDelete: 'set null',
    }),
    planId: text('plan_id').notNull(),
    planName: text('plan_name').notNull(),
    billingInterval: text('billing_interval').notNull().default('MONTHLY'),
    purpose: text('purpose').notNull().default('SUBSCRIPTION_CYCLE'),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull().default('ZAR'),
    billingDate: text('billing_date').notNull(),
    periodLabel: text('period_label').notNull(),
    status: text('status').notNull(),
    paymentMethodSummary: text('payment_method_summary').notNull(),
    paymentReference: text('payment_reference'),
    gatewayProvider: text('gateway_provider').notNull().default('PAYFAST'),
    gatewayTransactionId: text('gateway_transaction_id'),
    eftProofReference: text('eft_proof_reference'),
    verifiedByMasterAt: text('verified_by_master_at'),
    reason: text('reason'),
    payoutTransferId: text('payout_transfer_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_payment_tx_reference_unique').on(table.paymentReference),
    index('idx_payment_tx_company_id').on(table.companyId),
    index('idx_payment_tx_status').on(table.status),
    tenantCompanyIdRlsPolicy(),
  ]
);

export const paymentAttempts = pgTable(
  'payment_attempts',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    subscriptionId: text('subscription_id')
      .notNull()
      .references(() => subscriptions.id, { onDelete: 'cascade' }),
    invoiceId: text('invoice_id').references(() => invoices.id, { onDelete: 'set null' }),
    paymentTransactionId: text('payment_transaction_id').references(() => paymentTransactions.id, {
      onDelete: 'set null',
    }),
    attemptNumber: integer('attempt_number').notNull().default(1),
    gatewayProvider: text('gateway_provider').notNull(),
    amountCents: integer('amount_cents').notNull(),
    status: text('status').notNull(),
    gatewayResponseCode: text('gateway_response_code'),
    errorMessage: text('error_message'),
    attemptedAt: timestamp('attempted_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_payment_attempts_company_sub').on(table.companyId, table.subscriptionId),
    tenantCompanyIdRlsPolicy(),
  ]
);

export const webhookEvents = pgTable(
  'webhook_events',
  {
    id: text('id').primaryKey(),
    provider: text('provider').notNull(),
    externalEventId: text('external_event_id').notNull(),
    paymentReference: text('payment_reference'),
    eventType: text('event_type').notNull(),
    signatureValid: boolean('signature_valid').notNull().default(false),
    serverValidated: boolean('server_validated').notNull().default(false),
    sourceIp: text('source_ip'),
    payloadHash: text('payload_hash').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    processingStatus: text('processing_status').notNull().default('RECEIVED'),
    processingNote: text('processing_note'),
    receivedAt: timestamp('received_at', { withTimezone: true }).defaultNow().notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('idx_webhook_provider_external_unique').on(table.provider, table.externalEventId),
    index('idx_webhook_payment_ref').on(table.paymentReference),
  ]
);

export const subscriptionHistory = pgTable(
  'subscription_history',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    subscriptionId: text('subscription_id')
      .notNull()
      .references(() => subscriptions.id, { onDelete: 'restrict' }),
    eventType: text('event_type').notNull(),
    fromPlanId: text('from_plan_id'),
    toPlanId: text('to_plan_id'),
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
    actorUserId: text('actor_user_id'),
    actorRole: text('actor_role'),
    note: text('note'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_sub_history_company_created').on(table.companyId, table.createdAt),
    tenantCompanyIdRlsPolicy(),
  ]
);

export const ledgerEntries = pgTable(
  'ledger_entries',
  {
    id: text('id').primaryKey(),
    entryGroupId: text('entry_group_id').notNull(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    paymentTransactionId: text('payment_transaction_id').references(() => paymentTransactions.id, {
      onDelete: 'restrict',
    }),
    invoiceId: text('invoice_id').references(() => invoices.id, { onDelete: 'restrict' }),
    entryType: text('entry_type').notNull(),
    accountCode: text('account_code').notNull(),
    direction: text('direction').notNull(),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull().default('ZAR'),
    description: text('description').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_ledger_company_created').on(table.companyId, table.createdAt),
    index('idx_ledger_entry_group').on(table.entryGroupId),
    tenantCompanyIdRlsPolicy(),
  ]
);

export const pendingCheckouts = pgTable(
  'pending_checkouts',
  {
    id: text('id').primaryKey(),
    tokenHash: text('token_hash').notNull(),
    companyId: text('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    paymentReference: text('payment_reference').notNull(),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('idx_pending_checkout_token_unique').on(table.tokenHash),
    tenantCompanyIdRlsPolicy(),
  ]
);

export const ownerBankAccounts = pgTable('owner_bank_accounts', {
  id: text('id').primaryKey(),
  accountHolderName: text('account_holder_name').notNull(),
  bankName: text('bank_name').notNull(),
  branchCode: text('branch_code').notNull(),
  accountType: text('account_type').notNull(),
  accountNumberMasked: text('account_number_masked').notNull(),
  accountLast4: text('account_last4').notNull(),
  encryptedAccountNumber: jsonb('encrypted_account_number')
    .$type<Record<string, string>>()
    .notNull(),
  swiftCode: text('swift_code').notNull().default(''),
  referencePrefix: text('reference_prefix').notNull().default('THOR-ISO'),
  payoutSchedule: text('payout_schedule').notNull().default('IMMEDIATE'),
  minimumPayoutAmount: integer('minimum_payout_amount').notNull().default(0),
  autoTransferEnabled: boolean('auto_transfer_enabled').notNull().default(true),
  verified: boolean('verified').notNull().default(true),
  updatedAt: text('updated_at').notNull(),
});

export const payoutTransfers = pgTable(
  'payout_transfers',
  {
    id: text('id').primaryKey(),
    reference: text('reference').notNull(),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull().default('ZAR'),
    companyId: text('company_id').notNull(),
    companyName: text('company_name').notNull(),
    billingTransactionId: text('billing_transaction_id').notNull(),
    destinationBankName: text('destination_bank_name').notNull(),
    destinationAccountMasked: text('destination_account_masked').notNull(),
    status: text('status').notNull(),
    initiatedAt: text('initiated_at').notNull(),
    settledAt: text('settled_at'),
  },
  (table) => [
    index('idx_payout_transfers_company_id').on(table.companyId),
    tenantCompanyIdRlsPolicy(),
  ]
);

export const schemaMigrationsLog = pgTable(
  'schema_migrations_log',
  {
    id: text('id').primaryKey(),
    migrationName: text('migration_name').notNull(),
    checksum: text('checksum'),
    executedAt: timestamp('executed_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('idx_schema_migrations_name_unique').on(table.migrationName)]
);

// ============================================================================
// PERSISTENT MULTI-INSTANCE AUTHENTICATION STATE TABLES (PHASE 1)
// ============================================================================

export const revokedTokens = pgTable(
  'revoked_tokens',
  {
    jti: text('jti').primaryKey(),
    userId: text('user_id'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [index('idx_revoked_tokens_expires').on(table.expiresAt)]
);

export const authRateLimits = pgTable(
  'auth_rate_limits',
  {
    limitKey: text('limit_key').primaryKey(),
    failureCount: integer('failure_count').notNull().default(0),
    lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }).defaultNow().notNull(),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
  },
  (table) => [index('idx_auth_rate_limits_locked_until').on(table.lockedUntil)]
);

export const ephemeralAuthTokens = pgTable(
  'ephemeral_auth_tokens',
  {
    tokenId: text('token_id').primaryKey(),
    purpose: text('purpose').notNull(),
    userId: text('user_id').notNull(),
    tokenVersion: integer('token_version').notNull().default(1),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_ephemeral_auth_tokens_expires').on(table.expiresAt)]
);

