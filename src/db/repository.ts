import crypto from 'node:crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db, runSanitizedDb, withTenantTransaction } from './index.ts';
import {
  activities,
  announcements,
  capas,
  companies,
  customers,
  deletedAuditIds,
  incidents,
  invoices,
  ledgerEntries,
  ownerBankAccounts,
  paymentTransactions,
  payoutTransfers,
  projects,
  schemaMigrationsLog,
  sheAllocations,
  sheRecords,
  sheTemplates,
  storedFiles,
  subscriptionHistory,
  subscriptionPlans,
  subscriptions,
  systemSettings,
  tasks,
  trainingStats,
  users,
  webhookEvents,
  workHoursLogs,
} from './schema.ts';
import {
  getOrderedPlansFromDb,
  getPlansMapFromDb,
  mapPayoutRow,
  mapTxRowToBillingTx,
} from '../../server/billing/engine.ts';
import { getPayfastConfig } from '../../server/billing/payfast.ts';
import {
  decryptStringCompact,
  encryptJsonBlob,
  encryptStringCompact,
} from '../../server/crypto.ts';
import { APP_VERSION, SCHEMA_VERSION } from '../../server/version.ts';
import type {
  AnnouncementAlert,
  BankAccountType,
  BillingInterval,
  CapaRecord,
  Company,
  CompanyStatus,
  ContractorAccessMode,
  IncidentRecord,
  LegalConsentRecord,
  MasterFinanceAccountRow,
  MasterFinanceCompanyRow,
  MasterFinanceData,
  MasterFinancePackageBreakdown,
  OwnerBankAccountSummary,
  PaymentMandateType,
  PayoutSchedule,
  Project,
  SafetyActivityLog,
  SheComplianceRecord,
  SheRequirementTemplate,
  SheReviewComment,
  SubscriberBillingProfile,
  SubscriptionBillingStatus,
  SubscriptionPlanId,
  SubscriptionPlanInfo,
  SystemSettings,
  TaskItem,
  TrainingStat,
  UserAccount,
  UserRole,
  UserStatus,
  WorkHoursLog,
} from '../types/she.ts';

export interface ServerUserRecord extends UserAccount {
  firebaseUid?: string | null;
  passwordHash: string;
  tokenVersion: number;
  twoFactorSecret?: string | null;
  twoFactorPendingSecret?: string | null;
  twoFactorBackupHashes: string[];
}

export interface ServerStoredFile {
  id: string;
  companyId?: string | null;
  originalName: string;
  mimeType: string;
  size: number;
  diskName: string;
  sha256?: string;
  deduplicatedFromId?: string | null;
  uploadedAt: string;
}

export function mapUserRow(row: typeof users.$inferSelect): ServerUserRecord {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    firebaseUid: row.firebaseUid,
    role: row.role as UserRole,
    contractorAccessMode: (row.contractorAccessMode as ContractorAccessMode | null) ?? null,
    companyId: row.companyId,
    companyName: row.companyName,
    jobTitle: row.jobTitle,
    status: row.status as UserStatus,
    assignedProjectIds: Array.isArray(row.assignedProjectIds) ? row.assignedProjectIds : [],
    passwordHash: row.passwordHash,
    passwordClaimed: row.passwordClaimed,
    tokenVersion: row.tokenVersion,
    twoFactorEnabled: row.twoFactorEnabled,
    twoFactorSecret: row.twoFactorSecret,
    twoFactorPendingSecret: row.twoFactorPendingSecret,
    twoFactorBackupHashes: Array.isArray(row.twoFactorBackupHashes)
      ? row.twoFactorBackupHashes
      : [],
    lastLoginAt: row.lastLoginAt,
    permanentResidence: row.permanentResidence,
    autoSuspendedForNonPayment: row.autoSuspendedForNonPayment,
    suspendedReason: row.suspendedReason,
    registeredAt: row.registeredAt,
  };
}

export function sanitizeUserForClient(u: ServerUserRecord): UserAccount {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    contractorAccessMode: u.contractorAccessMode ?? null,
    companyId: u.companyId,
    companyName: u.companyName,
    jobTitle: u.jobTitle,
    status: u.status,
    assignedProjectIds: u.assignedProjectIds || [],
    passwordClaimed: u.passwordClaimed,
    twoFactorEnabled: u.twoFactorEnabled,
    lastLoginAt: u.lastLoginAt ?? null,
    permanentResidence: u.permanentResidence,
    autoSuspendedForNonPayment: u.autoSuspendedForNonPayment,
    suspendedReason: u.suspendedReason ?? null,
    registeredAt: u.registeredAt ?? null,
  };
}

export function mapCompanyRow(row: typeof companies.$inferSelect): Company {
  return {
    id: row.id,
    name: row.name,
    registrationNumber: row.registrationNumber,
    industry: row.industry,
    status: row.status as CompanyStatus,
    createdAt: row.createdAt,
    subscriptionPlan: row.subscriptionPlan as SubscriptionPlanId,
    maxSites: row.maxSites,
    monthlyPrice: row.monthlyPrice,
    billingStatus: row.billingStatus as SubscriptionBillingStatus,
    trialStartedAt: row.trialStartedAt,
    trialEndsAt: row.trialEndsAt,
    trialUsed: row.trialUsed,
    registeredByUserId: row.registeredByUserId ?? undefined,
    permanentResidence: row.permanentResidence,
    paidAt: row.paidAt,
    canceledAt: row.canceledAt,
    autoSuspendedAt: row.autoSuspendedAt,
    suspensionReason: row.suspensionReason,
    autoSuspendedForNonPayment: row.autoSuspendedForNonPayment,
  };
}

export function mapProjectRow(row: typeof projects.$inferSelect): Project {
  return {
    id: row.id,
    companyId: row.companyId,
    name: row.name,
    code: row.code,
    location: row.location,
    clientName: row.clientName,
    startDate: row.startDate,
    endDate: row.endDate,
    assignedContractorIds: Array.isArray(row.assignedContractorIds)
      ? row.assignedContractorIds
      : [],
    status: row.status as Project['status'],
  };
}

export function mapTemplateRow(row: typeof sheTemplates.$inferSelect): SheRequirementTemplate {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    regulationRef: row.regulationRef,
    section: row.section,
    required: row.required,
    critical: row.critical,
    defaultValidityDays: row.defaultValidityDays,
    description: row.description,
  };
}

export function mapSheRecordRow(row: typeof sheRecords.$inferSelect): SheComplianceRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    contractorId: row.contractorId,
    templateId: row.templateId,
    status: row.status as SheComplianceRecord['status'],
    expiryDate: row.expiryDate,
    fileName: row.fileName,
    fileMime: row.fileMime,
    fileSize: row.fileSize,
    storedFileId: row.storedFileId,
    uploadedBy: row.uploadedBy,
    uploadedByName: row.uploadedByName,
    uploadedAt: row.uploadedAt,
    approvedBy: row.approvedBy,
    approvedAt: row.approvedAt,
    rejectionReason: row.rejectionReason,
    notes: row.notes,
    reviewedBy: row.reviewedBy,
    reviewedAt: row.reviewedAt,
    reviewComments: Array.isArray(row.reviewComments)
      ? (row.reviewComments as unknown as SheReviewComment[])
      : [],
  };
}

export function mapCustomerAndSubToBillingProfile(
  cust: typeof customers.$inferSelect | null,
  sub: typeof subscriptions.$inferSelect | null,
  company: Company
): SubscriberBillingProfile | null {
  if (!cust) return null;
  const subStatus = sub?.status || company.billingStatus || 'PENDING_PAYMENT';
  const mappedStatus: SubscriberBillingProfile['status'] =
    subStatus === 'ACTIVE'
      ? 'ACTIVE'
      : subStatus === 'PAST_DUE'
      ? 'PAST_DUE'
      : subStatus === 'CANCELLED' || subStatus === 'SUSPENDED'
      ? 'CANCELLED'
      : subStatus === 'PENDING_PAYMENT'
      ? 'PENDING_VERIFICATION'
      : 'PAUSED';

  const legalConsentRaw = (cust.legalConsent || null) as unknown as LegalConsentRecord | null;
  const provider =
    sub?.gatewayProvider === 'PAYFAST' ? 'PAYFAST' : 'MANUAL_EFT';

  return {
    companyId: cust.companyId,
    autoBillingEnabled: sub?.autoBillingEnabled ?? true,
    paymentMethodType: (cust.paymentMethodType as PaymentMandateType) || 'EFT_MANDATE',
    holderName: cust.holderName || cust.legalName,
    brandOrBank: cust.brandOrBank || (provider === 'PAYFAST' ? 'PayFast Checkout' : 'Manual EFT'),
    bankName: cust.bankName || undefined,
    branchCode: cust.branchCode || undefined,
    accountType: (cust.accountType as BankAccountType | undefined) || undefined,
    accountNumberMasked: cust.accountNumberMasked || undefined,
    bankVerified: Boolean(cust.accountNumberMasked),
    cardVerified: provider === 'PAYFAST' && Boolean(sub?.encryptedGatewayToken),
    gatewayProvider: provider,
    gatewayVerified: sub?.status === 'ACTIVE',
    last4: cust.last4 || sub?.tokenLast4 || '',
    expiryMonth: '',
    expiryYear: '',
    billingEmail: cust.billingEmail,
    billingDayOfMonth: cust.billingDayOfMonth,
    nextBillingDate: sub?.nextBillingDate || '',
    lastBilledAt: sub?.lastBilledAt || null,
    mandateReference: cust.mandateReference,
    legalConsent: legalConsentRaw,
    status: mappedStatus,
    updatedAt: cust.updatedAt.toISOString(),
  };
}

// ============================================================================
// USERS & AUTH
// ============================================================================

export async function getUserById(id: string): Promise<ServerUserRecord | null> {
  return runSanitizedDb('getUserById', async (database) => {
    const rows = await database.select().from(users).where(eq(users.id, id));
    return rows[0] ? mapUserRow(rows[0]) : null;
  });
}

export async function getUserByEmail(email: string): Promise<ServerUserRecord | null> {
  const clean = email.trim().toLowerCase();
  return runSanitizedDb('getUserByEmail', async (database) => {
    const rows = await database
      .select()
      .from(users)
      .where(sql`LOWER(${users.email}) = ${clean}`);
    return rows[0] ? mapUserRow(rows[0]) : null;
  });
}

export async function getUserByFirebaseUid(uid: string): Promise<ServerUserRecord | null> {
  return runSanitizedDb('getUserByFirebaseUid', async (database) => {
    const rows = await database.select().from(users).where(eq(users.firebaseUid, uid));
    return rows[0] ? mapUserRow(rows[0]) : null;
  });
}

export async function listUsers(companyId?: string): Promise<ServerUserRecord[]> {
  return runSanitizedDb('listUsers', async (database) => {
    const rows = companyId
      ? await database.select().from(users).where(eq(users.companyId, companyId))
      : await database.select().from(users);
    return rows.map(mapUserRow);
  });
}

export async function createUser(input: {
  id: string;
  name: string;
  email: string;
  firebaseUid?: string | null;
  role: UserRole;
  contractorAccessMode?: ContractorAccessMode | null;
  companyId: string;
  companyName: string;
  jobTitle?: string;
  status?: UserStatus;
  assignedProjectIds?: string[];
  passwordHash: string;
  passwordClaimed?: boolean;
  permanentResidence?: boolean;
  autoSuspendedForNonPayment?: boolean;
  suspendedReason?: string | null;
  registeredAt?: string | null;
}): Promise<ServerUserRecord> {
  return runSanitizedDb('createUser', async (database) => {
    const [row] = await database
      .insert(users)
      .values({
        id: input.id,
        name: input.name,
        email: input.email.trim().toLowerCase(),
        firebaseUid: input.firebaseUid ?? null,
        role: input.role,
        contractorAccessMode: input.contractorAccessMode ?? null,
        companyId: input.companyId,
        companyName: input.companyName,
        jobTitle: input.jobTitle ?? '',
        status: input.status ?? 'ACTIVE',
        assignedProjectIds: input.assignedProjectIds ?? [],
        passwordHash: input.passwordHash,
        passwordClaimed: Boolean(input.passwordClaimed),
        tokenVersion: 1,
        permanentResidence: Boolean(input.permanentResidence),
        autoSuspendedForNonPayment: Boolean(input.autoSuspendedForNonPayment),
        suspendedReason: input.suspendedReason ?? null,
        registeredAt: input.registeredAt ?? new Date().toISOString(),
      })
      .returning();
    return mapUserRow(row);
  });
}

export async function updateUser(
  id: string,
  patch: Partial<{
    name: string;
    email: string;
    firebaseUid: string | null;
    role: UserRole;
    contractorAccessMode: ContractorAccessMode | null;
    companyId: string;
    companyName: string;
    jobTitle: string;
    status: UserStatus;
    assignedProjectIds: string[];
    passwordHash: string;
    passwordClaimed: boolean;
    tokenVersion: number;
    twoFactorEnabled: boolean;
    twoFactorSecret: string | null;
    twoFactorPendingSecret: string | null;
    twoFactorBackupHashes: string[];
    lastLoginAt: string | null;
    permanentResidence: boolean;
    autoSuspendedForNonPayment: boolean;
    suspendedReason: string | null;
  }>
): Promise<ServerUserRecord | null> {
  return runSanitizedDb('updateUser', async (database) => {
    const [row] = await database
      .update(users)
      .set(patch)
      .where(eq(users.id, id))
      .returning();
    return row ? mapUserRow(row) : null;
  });
}

export async function bumpUserTokenVersion(id: string): Promise<void> {
  await runSanitizedDb('bumpUserTokenVersion', async (database) => {
    await database
      .update(users)
      .set({ tokenVersion: sql`${users.tokenVersion} + 1` })
      .where(eq(users.id, id));
  });
}

export async function deleteUserAndCleanup(userId: string): Promise<void> {
  await runSanitizedDb('deleteUserAndCleanup', async (database) => {
    await database.transaction(async (tx) => {
      const targetRows = await tx.select().from(users).where(eq(users.id, userId));
      const target = targetRows[0];
      if (!target) return;

      await tx.execute(
        sql`SELECT set_config('app.current_company_id', ${target.companyId}, true)`
      );

      // Remove contractor references from projects
      const compProjects = await tx
        .select()
        .from(projects)
        .where(eq(projects.companyId, target.companyId));
      for (const proj of compProjects) {
        const list = Array.isArray(proj.assignedContractorIds) ? proj.assignedContractorIds : [];
        if (list.includes(userId)) {
          await tx
            .update(projects)
            .set({ assignedContractorIds: list.filter((x) => x !== userId) })
            .where(eq(projects.id, proj.id));
        }
      }

      await tx
        .delete(sheRecords)
        .where(and(eq(sheRecords.companyId, target.companyId), eq(sheRecords.contractorId, userId)));
      await tx
        .delete(sheAllocations)
        .where(
          and(eq(sheAllocations.companyId, target.companyId), eq(sheAllocations.contractorId, userId))
        );

      await tx
        .insert(deletedAuditIds)
        .values({
          id: `del-u-${userId}`,
          entityType: 'USER',
          entityId: userId,
        })
        .onConflictDoNothing();

      await tx.delete(users).where(eq(users.id, userId));
    });
  });
}

// ============================================================================
// COMPANIES & ONBOARDING
// ============================================================================

export async function listCompanies(): Promise<Company[]> {
  return runSanitizedDb('listCompanies', async (database) => {
    const rows = await database.select().from(companies);
    return rows.map(mapCompanyRow);
  });
}

export async function getCompanyById(id: string): Promise<Company | null> {
  return runSanitizedDb('getCompanyById', async (database) => {
    const rows = await database.select().from(companies).where(eq(companies.id, id));
    return rows[0] ? mapCompanyRow(rows[0]) : null;
  });
}

export async function updateCompany(
  id: string,
  patch: Partial<{
    name: string;
    registrationNumber: string;
    industry: string;
    status: CompanyStatus;
    subscriptionPlan: SubscriptionPlanId;
    maxSites: number | null;
    monthlyPrice: number;
    billingStatus: SubscriptionBillingStatus;
    trialStartedAt: string | null;
    trialEndsAt: string | null;
    trialUsed: boolean;
    permanentResidence: boolean;
    paidAt: string | null;
    canceledAt: string | null;
    autoSuspendedAt: string | null;
    suspensionReason: string | null;
    autoSuspendedForNonPayment: boolean;
  }>
): Promise<Company | null> {
  return runSanitizedDb('updateCompany', async (database) => {
    const [row] = await database
      .update(companies)
      .set(patch)
      .where(eq(companies.id, id))
      .returning();
    return row ? mapCompanyRow(row) : null;
  });
}

export async function createCompanyAndPrimarySubscriberAtomic(params: {
  companyId: string;
  companyName: string;
  registrationNumber: string;
  industry: string;
  plan: SubscriptionPlanInfo;
  billingInterval: BillingInterval;
  billingStatus: SubscriptionBillingStatus;
  companyStatus: CompanyStatus;
  permanentResidence: boolean;
  userId: string;
  userName: string;
  userEmail: string;
  userRole: UserRole;
  contractorAccessMode: ContractorAccessMode | null;
  jobTitle: string;
  passwordHash: string;
  firebaseUid?: string | null;
  customerType: 'COMPANY' | 'INDEPENDENT_CONTRACTOR';
  paymentMethodType: PaymentMandateType;
  holderName: string;
  brandOrBank: string;
  bankDetails?: {
    bankName: string;
    branchCode: string;
    accountType: BankAccountType;
    accountNumberMasked: string;
    encryptedAccountNumber: string;
    last4: string;
  } | null;
  gatewayProvider: 'PAYFAST' | 'MANUAL_EFT';
  billingDayOfMonth: number;
  mandateReference: string;
  legalConsent: LegalConsentRecord;
  sessionSecret: string;
}): Promise<{ company: Company; user: ServerUserRecord }> {
  return runSanitizedDb('createCompanyAndPrimarySubscriberAtomic', async (database) => {
    return database.transaction(async (tx) => {
      const now = new Date();
      const nowIso = now.toISOString();
      const todayStr = nowIso.slice(0, 10);

      const [compRow] = await tx
        .insert(companies)
        .values({
          id: params.companyId,
          name: params.companyName,
          registrationNumber: params.registrationNumber,
          industry: params.industry,
          status: params.companyStatus,
          createdAt: todayStr,
          subscriptionPlan: params.plan.id,
          maxSites: params.plan.maxSites,
          monthlyPrice: params.plan.monthlyPrice,
          billingStatus: params.billingStatus,
          trialStartedAt: null,
          trialEndsAt: null,
          trialUsed: false,
          registeredByUserId: params.userId,
          permanentResidence: params.permanentResidence,
        })
        .returning();

      const [userRow] = await tx
        .insert(users)
        .values({
          id: params.userId,
          name: params.userName,
          email: params.userEmail.trim().toLowerCase(),
          firebaseUid: params.firebaseUid ?? null,
          role: params.userRole,
          contractorAccessMode: params.contractorAccessMode,
          companyId: params.companyId,
          companyName: params.companyName,
          jobTitle: params.jobTitle,
          status: 'ACTIVE',
          assignedProjectIds: [],
          passwordHash: params.passwordHash,
          passwordClaimed: true,
          tokenVersion: 1,
          permanentResidence: params.permanentResidence,
          registeredAt: nowIso,
        })
        .returning();

      const custId = `cust-${params.companyId}`;
      await tx.insert(customers).values({
        id: custId,
        companyId: params.companyId,
        primaryUserId: params.userId,
        customerType: params.customerType,
        legalName: params.companyName,
        billingEmail: params.userEmail.trim().toLowerCase(),
        registrationNumber: params.registrationNumber || null,
        paymentMethodType: params.paymentMethodType,
        holderName: params.holderName,
        brandOrBank: params.brandOrBank,
        bankName: params.bankDetails?.bankName ?? null,
        branchCode: params.bankDetails?.branchCode ?? null,
        accountType: params.bankDetails?.accountType ?? null,
        accountNumberMasked: params.bankDetails?.accountNumberMasked ?? null,
        encryptedBankAccount: params.bankDetails
          ? { compact: params.bankDetails.encryptedAccountNumber }
          : null,
        last4: params.bankDetails?.last4 ?? '',
        billingDayOfMonth: params.billingDayOfMonth,
        mandateReference: params.mandateReference,
        legalConsent: params.legalConsent as unknown as Record<string, unknown>,
      });

      const subId = `sub-${params.companyId}`;
      await tx.insert(subscriptions).values({
        id: subId,
        companyId: params.companyId,
        customerId: custId,
        planId: params.plan.id,
        billingInterval: params.billingInterval,
        status: params.billingStatus,
        autoBillingEnabled: true,
        gatewayProvider: params.gatewayProvider,
      });

      await tx.insert(subscriptionHistory).values({
        id: `hist-${crypto.randomUUID().slice(0, 10)}`,
        companyId: params.companyId,
        subscriptionId: subId,
        eventType: 'SUBSCRIBER_REGISTERED',
        toPlanId: params.plan.id,
        toStatus: params.billingStatus,
        actorUserId: params.userId,
        actorRole: params.userRole,
        note: `Created ${params.customerType} subscription (${params.plan.name}, ${params.billingInterval}).`,
      });

      return { company: mapCompanyRow(compRow), user: mapUserRow(userRow) };
    });
  });
}

export async function createCompanyOnlyWithSubscription(params: {
  companyId: string;
  name: string;
  registrationNumber: string;
  industry: string;
  plan: SubscriptionPlanInfo;
  billingStatus: SubscriptionBillingStatus;
  billingInterval?: BillingInterval;
  billingEmail?: string;
}): Promise<Company> {
  return runSanitizedDb('createCompanyOnlyWithSubscription', async (database) => {
    return database.transaction(async (tx) => {
      const todayStr = new Date().toISOString().slice(0, 10);
      const [compRow] = await tx
        .insert(companies)
        .values({
          id: params.companyId,
          name: params.name,
          registrationNumber: params.registrationNumber,
          industry: params.industry,
          status: 'ACTIVE',
          createdAt: todayStr,
          subscriptionPlan: params.plan.id,
          maxSites: params.plan.maxSites,
          monthlyPrice: params.plan.monthlyPrice,
          billingStatus: params.billingStatus,
          permanentResidence: params.billingStatus === 'ACTIVE',
        })
        .returning();

      const custId = `cust-${params.companyId}`;
      const subId = `sub-${params.companyId}`;
      await tx.insert(customers).values({
        id: custId,
        companyId: params.companyId,
        customerType: 'COMPANY',
        legalName: params.name,
        billingEmail: params.billingEmail || `billing@${params.companyId}.co.za`,
        registrationNumber: params.registrationNumber || null,
        paymentMethodType: 'EFT_MANDATE',
        holderName: params.name,
        brandOrBank: 'Manual EFT',
      });
      await tx.insert(subscriptions).values({
        id: subId,
        companyId: params.companyId,
        customerId: custId,
        planId: params.plan.id,
        billingInterval: params.billingInterval || 'MONTHLY',
        status: params.billingStatus,
        autoBillingEnabled: false,
        gatewayProvider: 'MANUAL_EFT',
      });

      return mapCompanyRow(compRow);
    });
  });
}

export async function deleteCompanyIfNoImmutableFinancials(companyId: string): Promise<{
  deleted: boolean;
  reason?: string;
}> {
  return runSanitizedDb('deleteCompanyIfNoImmutableFinancials', async (database) => {
    const [invCnt, txCnt, ledCnt, histCnt] = await Promise.all([
      database
        .select({ cnt: sql<number>`count(*)::int` })
        .from(invoices)
        .where(eq(invoices.companyId, companyId)),
      database
        .select({ cnt: sql<number>`count(*)::int` })
        .from(paymentTransactions)
        .where(eq(paymentTransactions.companyId, companyId)),
      database
        .select({ cnt: sql<number>`count(*)::int` })
        .from(ledgerEntries)
        .where(eq(ledgerEntries.companyId, companyId)),
      database
        .select({ cnt: sql<number>`count(*)::int` })
        .from(subscriptionHistory)
        .where(eq(subscriptionHistory.companyId, companyId)),
    ]);

    const hasImmutableFinancials =
      (invCnt[0]?.cnt ?? 0) > 0 ||
      (txCnt[0]?.cnt ?? 0) > 0 ||
      (ledCnt[0]?.cnt ?? 0) > 0;

    if (hasImmutableFinancials) {
      return {
        deleted: false,
        reason:
          'Companies with tax invoices, payment transactions, or ledger entries cannot be permanently deleted to preserve immutable South African financial audit records. Suspend or cancel the company instead.',
      };
    }

    if ((histCnt[0]?.cnt ?? 0) > 0) {
      // Remove non-financial operational records & deactivate company while keeping immutable subscription history intact
      await withTenantTransaction(companyId, 'archiveCompanyUsersAndProjects', async (tx) => {
        await tx
          .update(companies)
          .set({
            status: 'SUSPENDED',
            billingStatus: 'CANCELLED',
            canceledAt: new Date().toISOString(),
            suspensionReason: 'Archived by Master Owner.',
          })
          .where(eq(companies.id, companyId));
        await tx
          .update(users)
          .set({
            status: 'SUSPENDED',
            tokenVersion: sql`${users.tokenVersion} + 1`,
            suspendedReason: 'Company archived by Master Owner.',
          })
          .where(eq(users.companyId, companyId));
      });
      return {
        deleted: false,
        reason:
          'Company has immutable subscription audit history and was suspended/archived with all users locked rather than purged.',
      };
    }

    await database.transaction(async (tx) => {
      const compUsers = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.companyId, companyId));
      for (const u of compUsers) {
        await tx
          .insert(deletedAuditIds)
          .values({ id: `del-u-${u.id}`, entityType: 'USER', entityId: u.id })
          .onConflictDoNothing();
      }
      await tx
        .insert(deletedAuditIds)
        .values({ id: `del-c-${companyId}`, entityType: 'COMPANY', entityId: companyId })
        .onConflictDoNothing();
      await tx.delete(companies).where(eq(companies.id, companyId));
    });

    return { deleted: true };
  });
}

// ============================================================================
// PROJECTS & TENANT COMPLIANCE WORKSPACE
// ============================================================================

export async function listProjects(companyId?: string): Promise<Project[]> {
  return runSanitizedDb('listProjects', async (database) => {
    const rows = companyId
      ? await database.select().from(projects).where(eq(projects.companyId, companyId))
      : await database.select().from(projects);
    return rows.map(mapProjectRow);
  });
}

export async function getProjectById(projectId: string): Promise<Project | null> {
  return runSanitizedDb('getProjectById', async (database) => {
    const rows = await database.select().from(projects).where(eq(projects.id, projectId));
    return rows[0] ? mapProjectRow(rows[0]) : null;
  });
}

export async function createProject(input: Project): Promise<Project> {
  return withTenantTransaction(input.companyId, 'createProject', async (tx) => {
    const [row] = await tx
      .insert(projects)
      .values({
        id: input.id,
        companyId: input.companyId,
        name: input.name,
        code: input.code,
        location: input.location,
        clientName: input.clientName,
        startDate: input.startDate,
        endDate: input.endDate,
        assignedContractorIds: input.assignedContractorIds,
        status: input.status,
      })
      .returning();

    for (const cid of input.assignedContractorIds) {
      const uRows = await tx.select().from(users).where(eq(users.id, cid));
      const u = uRows[0];
      if (u) {
        const list = Array.isArray(u.assignedProjectIds) ? u.assignedProjectIds : [];
        if (!list.includes(input.id)) {
          await tx
            .update(users)
            .set({ assignedProjectIds: [...list, input.id] })
            .where(eq(users.id, u.id));
        }
      }
    }

    return mapProjectRow(row);
  });
}

export async function updateProjectStatus(
  projectId: string,
  companyId: string,
  status: Project['status']
): Promise<Project | null> {
  return withTenantTransaction(companyId, 'updateProjectStatus', async (tx) => {
    const [row] = await tx
      .update(projects)
      .set({ status })
      .where(and(eq(projects.id, projectId), eq(projects.companyId, companyId)))
      .returning();
    return row ? mapProjectRow(row) : null;
  });
}

export async function deleteProjectCascade(projectId: string, companyId: string): Promise<void> {
  await withTenantTransaction(companyId, 'deleteProjectCascade', async (tx) => {
    const compUsers = await tx
      .select()
      .from(users)
      .where(eq(users.companyId, companyId));
    for (const u of compUsers) {
      const list = Array.isArray(u.assignedProjectIds) ? u.assignedProjectIds : [];
      if (list.includes(projectId)) {
        await tx
          .update(users)
          .set({ assignedProjectIds: list.filter((p) => p !== projectId) })
          .where(eq(users.id, u.id));
      }
    }
    await tx.delete(incidents).where(eq(incidents.projectId, projectId));
    await tx.delete(capas).where(eq(capas.projectId, projectId));
    await tx.delete(workHoursLogs).where(eq(workHoursLogs.projectId, projectId));
    await tx.delete(tasks).where(eq(tasks.projectId, projectId));
    await tx.delete(trainingStats).where(eq(trainingStats.projectId, projectId));
    await tx.delete(activities).where(eq(activities.projectId, projectId));
    await tx.delete(projects).where(and(eq(projects.id, projectId), eq(projects.companyId, companyId)));
  });
}

export async function assignContractorToProject(
  projectId: string,
  companyId: string,
  contractorId: string
): Promise<{ project: Project; contractor: ServerUserRecord } | null> {
  return withTenantTransaction(companyId, 'assignContractorToProject', async (tx) => {
    const [pRows, uRows] = await Promise.all([
      tx.select().from(projects).where(and(eq(projects.id, projectId), eq(projects.companyId, companyId))),
      tx.select().from(users).where(and(eq(users.id, contractorId), eq(users.companyId, companyId))),
    ]);
    const proj = pRows[0];
    const contractor = uRows[0];
    if (!proj || !contractor) return null;

    const projContractors = Array.isArray(proj.assignedContractorIds)
      ? [...proj.assignedContractorIds]
      : [];
    if (!projContractors.includes(contractorId)) {
      projContractors.push(contractorId);
    }

    const userProjects = Array.isArray(contractor.assignedProjectIds)
      ? [...contractor.assignedProjectIds]
      : [];
    if (!userProjects.includes(projectId)) {
      userProjects.push(projectId);
    }

    const [updatedProj] = await tx
      .update(projects)
      .set({ assignedContractorIds: projContractors })
      .where(eq(projects.id, proj.id))
      .returning();

    const [updatedUser] = await tx
      .update(users)
      .set({ assignedProjectIds: userProjects })
      .where(eq(users.id, contractor.id))
      .returning();

    return { project: mapProjectRow(updatedProj), contractor: mapUserRow(updatedUser) };
  });
}

export async function setContractorProjectsForUser(
  userId: string,
  companyId: string,
  projectIds: string[]
): Promise<ServerUserRecord | null> {
  return withTenantTransaction(companyId, 'setContractorProjectsForUser', async (tx) => {
    const uRows = await tx
      .select()
      .from(users)
      .where(and(eq(users.id, userId), eq(users.companyId, companyId)));
    const targetUser = uRows[0];
    if (!targetUser) return null;

    const compProjects = await tx
      .select()
      .from(projects)
      .where(eq(projects.companyId, companyId));
    const allowedSet = new Set(compProjects.map((p) => p.id));
    const sanitizedProjectIds = projectIds.filter((pid) => allowedSet.has(pid));

    for (const proj of compProjects) {
      const assigned = Array.isArray(proj.assignedContractorIds)
        ? [...proj.assignedContractorIds]
        : [];
      const shouldInclude = sanitizedProjectIds.includes(proj.id);
      const currentlyHas = assigned.includes(userId);
      if (shouldInclude && !currentlyHas) {
        assigned.push(userId);
        await tx
          .update(projects)
          .set({ assignedContractorIds: assigned })
          .where(eq(projects.id, proj.id));
      } else if (!shouldInclude && currentlyHas) {
        await tx
          .update(projects)
          .set({ assignedContractorIds: assigned.filter((x) => x !== userId) })
          .where(eq(projects.id, proj.id));
      }
    }

    const [updated] = await tx
      .update(users)
      .set({ assignedProjectIds: sanitizedProjectIds })
      .where(eq(users.id, userId))
      .returning();

    return updated ? mapUserRow(updated) : null;
  });
}

// ============================================================================
// TEMPLATES, ALLOCATIONS, SHE RECORDS & STORED FILES
// ============================================================================

export async function listTemplates(): Promise<SheRequirementTemplate[]> {
  return runSanitizedDb('listTemplates', async (database) => {
    const rows = await database.select().from(sheTemplates);
    return rows.map(mapTemplateRow);
  });
}

export async function createTemplate(input: SheRequirementTemplate): Promise<SheRequirementTemplate> {
  return runSanitizedDb('createTemplate', async (database) => {
    const [row] = await database
      .insert(sheTemplates)
      .values({
        id: input.id,
        code: input.code,
        name: input.name,
        regulationRef: input.regulationRef,
        section: input.section,
        required: input.required,
        critical: input.critical,
        defaultValidityDays: input.defaultValidityDays,
        description: input.description,
      })
      .returning();
    return mapTemplateRow(row);
  });
}

export async function getAllocationTemplateIds(
  projectId: string,
  contractorId: string
): Promise<string[] | null> {
  return runSanitizedDb('getAllocationTemplateIds', async (database) => {
    const rows = await database
      .select()
      .from(sheAllocations)
      .where(
        and(eq(sheAllocations.projectId, projectId), eq(sheAllocations.contractorId, contractorId))
      );
    if (rows.length === 0) return null;
    return Array.isArray(rows[0].templateIds) ? rows[0].templateIds : [];
  });
}

export async function saveAllocationTemplateIds(
  projectId: string,
  contractorId: string,
  companyId: string,
  templateIds: string[]
): Promise<void> {
  const key = `${projectId}::${contractorId}`;
  await withTenantTransaction(companyId, 'saveAllocationTemplateIds', async (tx) => {
    await tx
      .insert(sheAllocations)
      .values({
        id: key,
        projectId,
        contractorId,
        companyId,
        templateIds,
      })
      .onConflictDoUpdate({
        target: sheAllocations.id,
        set: { templateIds },
      });
  });
}

export async function listSheRecords(filters?: {
  companyId?: string;
  projectIds?: string[];
  contractorId?: string;
}): Promise<SheComplianceRecord[]> {
  return runSanitizedDb('listSheRecords', async (database) => {
    const conditions = [];
    if (filters?.companyId) conditions.push(eq(sheRecords.companyId, filters.companyId));
    if (filters?.contractorId) conditions.push(eq(sheRecords.contractorId, filters.contractorId));
    if (filters?.projectIds && filters.projectIds.length > 0) {
      conditions.push(inArray(sheRecords.projectId, filters.projectIds));
    }

    const rows =
      conditions.length > 0
        ? await database
            .select()
            .from(sheRecords)
            .where(and(...conditions))
        : await database.select().from(sheRecords);
    return rows.map(mapSheRecordRow);
  });
}

export async function getSheRecordById(id: string): Promise<(SheComplianceRecord & { companyId: string }) | null> {
  return runSanitizedDb('getSheRecordById', async (database) => {
    const rows = await database.select().from(sheRecords).where(eq(sheRecords.id, id));
    if (!rows[0]) return null;
    return {
      ...mapSheRecordRow(rows[0]),
      companyId: rows[0].companyId,
    };
  });
}

export async function upsertSheUploadRecord(input: {
  companyId: string;
  projectId: string;
  contractorId: string;
  templateId: string;
  status: SheComplianceRecord['status'];
  expiryDate: string | null;
  fileName: string | null;
  fileMime: string | null;
  fileSize: number | null;
  storedFileId: string | null;
  uploadedBy: string | null;
  uploadedByName: string | null;
  uploadedAt: string | null;
  notes: string | null;
}): Promise<SheComplianceRecord> {
  return withTenantTransaction(input.companyId, 'upsertSheUploadRecord', async (tx) => {
    const existing = await tx
      .select()
      .from(sheRecords)
      .where(
        and(
          eq(sheRecords.projectId, input.projectId),
          eq(sheRecords.contractorId, input.contractorId),
          eq(sheRecords.templateId, input.templateId)
        )
      );

    if (existing[0]) {
      const [updated] = await tx
        .update(sheRecords)
        .set({
          status: input.status,
          expiryDate: input.expiryDate,
          fileName: input.fileName,
          fileMime: input.fileMime,
          fileSize: input.fileSize,
          storedFileId: input.storedFileId,
          uploadedBy: input.uploadedBy,
          uploadedByName: input.uploadedByName,
          uploadedAt: input.uploadedAt,
          notes: input.notes,
          approvedBy: null,
          approvedAt: null,
          rejectionReason: null,
        })
        .where(eq(sheRecords.id, existing[0].id))
        .returning();
      return mapSheRecordRow(updated);
    }

    const [created] = await tx
      .insert(sheRecords)
      .values({
        id: `rec-${crypto.randomUUID().slice(0, 10)}`,
        companyId: input.companyId,
        projectId: input.projectId,
        contractorId: input.contractorId,
        templateId: input.templateId,
        status: input.status,
        expiryDate: input.expiryDate,
        fileName: input.fileName,
        fileMime: input.fileMime,
        fileSize: input.fileSize,
        storedFileId: input.storedFileId,
        uploadedBy: input.uploadedBy,
        uploadedByName: input.uploadedByName,
        uploadedAt: input.uploadedAt,
        notes: input.notes,
        reviewComments: [],
      })
      .returning();
    return mapSheRecordRow(created);
  });
}

export async function updateSheRecordById(
  id: string,
  companyId: string,
  patch: Partial<{
    status: SheComplianceRecord['status'];
    approvedBy: string | null;
    approvedAt: string | null;
    rejectionReason: string | null;
    reviewedBy: string | null;
    reviewedAt: string | null;
    reviewComments: SheReviewComment[];
  }>
): Promise<SheComplianceRecord | null> {
  return withTenantTransaction(companyId, 'updateSheRecordById', async (tx) => {
    const dbPatch: Record<string, unknown> = { ...patch };
    if (patch.reviewComments) {
      dbPatch.reviewComments = patch.reviewComments as unknown as Record<string, unknown>[];
    }
    const [row] = await tx
      .update(sheRecords)
      .set(dbPatch)
      .where(and(eq(sheRecords.id, id), eq(sheRecords.companyId, companyId)))
      .returning();
    return row ? mapSheRecordRow(row) : null;
  });
}

export async function insertMissingSheRecordWithComment(input: {
  companyId: string;
  projectId: string;
  contractorId: string;
  templateId: string;
  comment: SheReviewComment;
  reviewedBy: string;
  reviewedAt: string;
}): Promise<SheComplianceRecord> {
  return withTenantTransaction(input.companyId, 'insertMissingSheRecordWithComment', async (tx) => {
    const [row] = await tx
      .insert(sheRecords)
      .values({
        id: `rec-${crypto.randomUUID().slice(0, 10)}`,
        companyId: input.companyId,
        projectId: input.projectId,
        contractorId: input.contractorId,
        templateId: input.templateId,
        status: 'MISSING',
        reviewedBy: input.reviewedBy,
        reviewedAt: input.reviewedAt,
        reviewComments: [input.comment] as unknown as Record<string, unknown>[],
      })
      .returning();
    return mapSheRecordRow(row);
  });
}

export async function listStoredFiles(companyId?: string): Promise<ServerStoredFile[]> {
  return runSanitizedDb('listStoredFiles', async (database) => {
    const rows = companyId
      ? await database.select().from(storedFiles).where(eq(storedFiles.companyId, companyId))
      : await database.select().from(storedFiles);
    return rows.map((r) => ({
      id: r.id,
      companyId: r.companyId,
      originalName: r.originalName,
      mimeType: r.mimeType,
      size: r.size,
      diskName: r.diskName,
      sha256: r.sha256 ?? undefined,
      deduplicatedFromId: r.deduplicatedFromId,
      uploadedAt: r.uploadedAt,
    }));
  });
}

export async function getStoredFileById(id: string): Promise<ServerStoredFile | null> {
  return runSanitizedDb('getStoredFileById', async (database) => {
    const rows = await database.select().from(storedFiles).where(eq(storedFiles.id, id));
    const r = rows[0];
    if (!r) return null;
    return {
      id: r.id,
      companyId: r.companyId,
      originalName: r.originalName,
      mimeType: r.mimeType,
      size: r.size,
      diskName: r.diskName,
      sha256: r.sha256 ?? undefined,
      deduplicatedFromId: r.deduplicatedFromId,
      uploadedAt: r.uploadedAt,
    };
  });
}

export async function findStoredFileBySha256(sha256: string): Promise<ServerStoredFile | null> {
  return runSanitizedDb('findStoredFileBySha256', async (database) => {
    const rows = await database.select().from(storedFiles).where(eq(storedFiles.sha256, sha256));
    const r = rows[0];
    if (!r) return null;
    return {
      id: r.id,
      companyId: r.companyId,
      originalName: r.originalName,
      mimeType: r.mimeType,
      size: r.size,
      diskName: r.diskName,
      sha256: r.sha256 ?? undefined,
      deduplicatedFromId: r.deduplicatedFromId,
      uploadedAt: r.uploadedAt,
    };
  });
}

export async function insertStoredFile(input: ServerStoredFile): Promise<ServerStoredFile> {
  return runSanitizedDb('insertStoredFile', async (database) => {
    const [r] = await database
      .insert(storedFiles)
      .values({
        id: input.id,
        companyId: input.companyId ?? null,
        originalName: input.originalName,
        mimeType: input.mimeType,
        size: input.size,
        diskName: input.diskName,
        sha256: input.sha256 ?? null,
        deduplicatedFromId: input.deduplicatedFromId ?? null,
        uploadedAt: input.uploadedAt,
      })
      .returning();
    return {
      id: r.id,
      companyId: r.companyId,
      originalName: r.originalName,
      mimeType: r.mimeType,
      size: r.size,
      diskName: r.diskName,
      sha256: r.sha256 ?? undefined,
      deduplicatedFromId: r.deduplicatedFromId,
      uploadedAt: r.uploadedAt,
    };
  });
}

// ============================================================================
// OPERATIONAL EHS LOGS & SETTINGS
// ============================================================================

export async function listIncidents(companyId?: string): Promise<IncidentRecord[]> {
  return runSanitizedDb('listIncidents', async (database) => {
    const rows = companyId
      ? await database.select().from(incidents).where(eq(incidents.companyId, companyId))
      : await database.select().from(incidents);
    return rows.map((r) => ({
      id: r.id,
      companyId: r.companyId,
      projectId: r.projectId,
      category: r.category as IncidentRecord['category'],
      title: r.title,
      description: r.description,
      location: r.location,
      dateOccurred: r.dateOccurred,
      reportedBy: r.reportedBy,
      severity: r.severity as IncidentRecord['severity'],
      status: r.status as IncidentRecord['status'],
    }));
  });
}

export async function insertIncident(input: IncidentRecord): Promise<IncidentRecord> {
  return withTenantTransaction(input.companyId, 'insertIncident', async (tx) => {
    const [r] = await tx.insert(incidents).values(input).returning();
    return {
      id: r.id,
      companyId: r.companyId,
      projectId: r.projectId,
      category: r.category as IncidentRecord['category'],
      title: r.title,
      description: r.description,
      location: r.location,
      dateOccurred: r.dateOccurred,
      reportedBy: r.reportedBy,
      severity: r.severity as IncidentRecord['severity'],
      status: r.status as IncidentRecord['status'],
    };
  });
}

export async function listCapas(companyId?: string): Promise<CapaRecord[]> {
  return runSanitizedDb('listCapas', async (database) => {
    const rows = companyId
      ? await database.select().from(capas).where(eq(capas.companyId, companyId))
      : await database.select().from(capas);
    return rows.map((r) => ({
      id: r.id,
      companyId: r.companyId,
      projectId: r.projectId,
      title: r.title,
      source: r.source,
      assignedTo: r.assignedTo,
      dueDate: r.dueDate,
      status: r.status as CapaRecord['status'],
      priority: r.priority as CapaRecord['priority'],
      createdAt: r.createdAt,
    }));
  });
}

export async function insertCapa(input: CapaRecord): Promise<CapaRecord> {
  return withTenantTransaction(input.companyId, 'insertCapa', async (tx) => {
    const [r] = await tx.insert(capas).values(input).returning();
    return {
      id: r.id,
      companyId: r.companyId,
      projectId: r.projectId,
      title: r.title,
      source: r.source,
      assignedTo: r.assignedTo,
      dueDate: r.dueDate,
      status: r.status as CapaRecord['status'],
      priority: r.priority as CapaRecord['priority'],
      createdAt: r.createdAt,
    };
  });
}

export async function updateCapaStatus(
  id: string,
  companyId: string,
  status: CapaRecord['status']
): Promise<CapaRecord | null> {
  return withTenantTransaction(companyId, 'updateCapaStatus', async (tx) => {
    const [r] = await tx
      .update(capas)
      .set({ status })
      .where(and(eq(capas.id, id), eq(capas.companyId, companyId)))
      .returning();
    if (!r) return null;
    return {
      id: r.id,
      companyId: r.companyId,
      projectId: r.projectId,
      title: r.title,
      source: r.source,
      assignedTo: r.assignedTo,
      dueDate: r.dueDate,
      status: r.status as CapaRecord['status'],
      priority: r.priority as CapaRecord['priority'],
      createdAt: r.createdAt,
    };
  });
}

export async function listWorkHours(companyId?: string): Promise<WorkHoursLog[]> {
  return runSanitizedDb('listWorkHours', async (database) => {
    const rows = companyId
      ? await database.select().from(workHoursLogs).where(eq(workHoursLogs.companyId, companyId))
      : await database.select().from(workHoursLogs);
    return rows.map((r) => ({
      id: r.id,
      companyId: r.companyId,
      projectId: r.projectId,
      periodLabel: r.periodLabel,
      hoursWorked: r.hoursWorked,
      headcount: r.headcount,
      submittedBy: r.submittedBy,
      submittedAt: r.submittedAt,
      submittedTime: r.submittedTime ?? undefined,
    }));
  });
}

export async function insertWorkHours(input: WorkHoursLog): Promise<WorkHoursLog> {
  return withTenantTransaction(input.companyId, 'insertWorkHours', async (tx) => {
    const [r] = await tx
      .insert(workHoursLogs)
      .values({
        ...input,
        submittedTime: input.submittedTime ?? null,
      })
      .returning();
    return {
      id: r.id,
      companyId: r.companyId,
      projectId: r.projectId,
      periodLabel: r.periodLabel,
      hoursWorked: r.hoursWorked,
      headcount: r.headcount,
      submittedBy: r.submittedBy,
      submittedAt: r.submittedAt,
      submittedTime: r.submittedTime ?? undefined,
    };
  });
}

export async function listTasks(companyId?: string): Promise<TaskItem[]> {
  return runSanitizedDb('listTasks', async (database) => {
    const rows = companyId
      ? await database.select().from(tasks).where(eq(tasks.companyId, companyId))
      : await database.select().from(tasks);
    return rows.map((r) => ({
      id: r.id,
      companyId: r.companyId,
      projectId: r.projectId,
      type: r.type as TaskItem['type'],
      title: r.title,
      assignedTo: r.assignedTo,
      dueDate: r.dueDate,
      status: r.status as TaskItem['status'],
    }));
  });
}

export async function updateTaskStatus(
  id: string,
  companyId: string,
  status: TaskItem['status']
): Promise<TaskItem | null> {
  return withTenantTransaction(companyId, 'updateTaskStatus', async (tx) => {
    const [r] = await tx
      .update(tasks)
      .set({ status })
      .where(and(eq(tasks.id, id), eq(tasks.companyId, companyId)))
      .returning();
    if (!r) return null;
    return {
      id: r.id,
      companyId: r.companyId,
      projectId: r.projectId,
      type: r.type as TaskItem['type'],
      title: r.title,
      assignedTo: r.assignedTo,
      dueDate: r.dueDate,
      status: r.status as TaskItem['status'],
    };
  });
}

export async function listTrainingStats(companyId?: string): Promise<TrainingStat[]> {
  return runSanitizedDb('listTrainingStats', async (database) => {
    const rows = companyId
      ? await database.select().from(trainingStats).where(eq(trainingStats.companyId, companyId))
      : await database.select().from(trainingStats);
    return rows.map((r) => ({
      id: r.id,
      companyId: r.companyId,
      projectId: r.projectId,
      workerName: r.workerName,
      courseName: r.courseName,
      status: r.status as TrainingStat['status'],
      expiryDate: r.expiryDate,
    }));
  });
}

export async function listActivities(companyId?: string): Promise<SafetyActivityLog[]> {
  return runSanitizedDb('listActivities', async (database) => {
    const rows = companyId
      ? await database.select().from(activities).where(eq(activities.companyId, companyId))
      : await database.select().from(activities);
    return rows.map((r) => ({
      id: r.id,
      companyId: r.companyId,
      projectId: r.projectId,
      type: r.type as SafetyActivityLog['type'],
      title: r.title,
      details: r.details,
      recordedBy: r.recordedBy,
      recordedAt: r.recordedAt,
      recordedTime: r.recordedTime ?? undefined,
      scoreOrOutcome: r.scoreOrOutcome,
    }));
  });
}

export async function insertActivity(input: SafetyActivityLog): Promise<SafetyActivityLog> {
  return withTenantTransaction(input.companyId, 'insertActivity', async (tx) => {
    const [r] = await tx
      .insert(activities)
      .values({
        ...input,
        recordedTime: input.recordedTime ?? null,
      })
      .returning();
    return {
      id: r.id,
      companyId: r.companyId,
      projectId: r.projectId,
      type: r.type as SafetyActivityLog['type'],
      title: r.title,
      details: r.details,
      recordedBy: r.recordedBy,
      recordedAt: r.recordedAt,
      recordedTime: r.recordedTime ?? undefined,
      scoreOrOutcome: r.scoreOrOutcome,
    };
  });
}

export async function listAnnouncements(): Promise<AnnouncementAlert[]> {
  return runSanitizedDb('listAnnouncements', async (database) => {
    const rows = await database.select().from(announcements);
    return rows.map((r) => ({
      id: r.id,
      severity: r.severity as AnnouncementAlert['severity'],
      title: r.title,
      message: r.message,
      category: r.category,
      timestampLabel: r.timestampLabel,
    }));
  });
}

export async function getSystemSettings(): Promise<SystemSettings & { lastAutomatedBillingRunAt: string | null }> {
  return runSanitizedDb('getSystemSettings', async (database) => {
    const rows = await database.select().from(systemSettings).where(eq(systemSettings.id, 'default'));
    const r = rows[0];
    if (!r) {
      return {
        platformName: 'THOR_ISO ESH Compliance — SHE File & License To Operate',
        autoExpiryEnabled: true,
        requireAdminApprovalForContractors: true,
        expiryWarningDays: 30,
        lastAutomatedBillingRunAt: null,
      };
    }
    return {
      platformName: r.platformName,
      autoExpiryEnabled: r.autoExpiryEnabled,
      requireAdminApprovalForContractors: r.requireAdminApprovalForContractors,
      expiryWarningDays: r.expiryWarningDays,
      lastAutomatedBillingRunAt: r.lastAutomatedBillingRunAt,
    };
  });
}

export async function updateSystemSettings(
  patch: Partial<SystemSettings>
): Promise<SystemSettings> {
  return runSanitizedDb('updateSystemSettings', async (database) => {
    const [r] = await database
      .update(systemSettings)
      .set(patch)
      .where(eq(systemSettings.id, 'default'))
      .returning();
    return {
      platformName: r.platformName,
      autoExpiryEnabled: r.autoExpiryEnabled,
      requireAdminApprovalForContractors: r.requireAdminApprovalForContractors,
      expiryWarningDays: r.expiryWarningDays,
    };
  });
}

// ============================================================================
// BILLING, PLANS, CUSTOMERS & MASTER FINANCE
// ============================================================================

export async function getOwnerBankAccount(): Promise<OwnerBankAccountSummary | null> {
  return runSanitizedDb('getOwnerBankAccount', async (database) => {
    const rows = await database.select().from(ownerBankAccounts);
    const b = rows[0];
    if (!b) return null;
    return {
      id: b.id,
      accountHolderName: b.accountHolderName,
      bankName: b.bankName,
      branchCode: b.branchCode,
      accountType: b.accountType as BankAccountType,
      accountNumberMasked: b.accountNumberMasked,
      accountLast4: b.accountLast4,
      swiftCode: b.swiftCode,
      referencePrefix: b.referencePrefix,
      payoutSchedule: b.payoutSchedule as PayoutSchedule,
      minimumPayoutAmount: b.minimumPayoutAmount,
      autoTransferEnabled: b.autoTransferEnabled,
      verified: b.verified,
      updatedAt: b.updatedAt,
    };
  });
}

export async function upsertOwnerBankAccount(input: {
  accountHolderName: string;
  bankName: string;
  branchCode: string;
  accountType: BankAccountType;
  accountNumberPlain?: string;
  accountNumberMasked: string;
  accountLast4: string;
  swiftCode: string;
  referencePrefix: string;
  payoutSchedule: PayoutSchedule;
  minimumPayoutAmount: number;
  autoTransferEnabled: boolean;
  sessionSecret: string;
}): Promise<OwnerBankAccountSummary> {
  return runSanitizedDb('upsertOwnerBankAccount', async (database) => {
    const existing = await database.select().from(ownerBankAccounts);
    const cur = existing[0];
    const encryptedAccountNumber = input.accountNumberPlain
      ? encryptJsonBlob(input.accountNumberPlain, input.sessionSecret)
      : cur?.encryptedAccountNumber ?? encryptJsonBlob('', input.sessionSecret);

    const nowIso = new Date().toISOString();
    const id = cur?.id || 'bank-owner';

    const [row] = await database
      .insert(ownerBankAccounts)
      .values({
        id,
        accountHolderName: input.accountHolderName,
        bankName: input.bankName,
        branchCode: input.branchCode,
        accountType: input.accountType,
        accountNumberMasked: input.accountNumberMasked,
        accountLast4: input.accountLast4,
        encryptedAccountNumber,
        swiftCode: input.swiftCode,
        referencePrefix: input.referencePrefix,
        payoutSchedule: input.payoutSchedule,
        minimumPayoutAmount: input.minimumPayoutAmount,
        autoTransferEnabled: input.autoTransferEnabled,
        verified: true,
        updatedAt: nowIso,
      })
      .onConflictDoUpdate({
        target: ownerBankAccounts.id,
        set: {
          accountHolderName: input.accountHolderName,
          bankName: input.bankName,
          branchCode: input.branchCode,
          accountType: input.accountType,
          accountNumberMasked: input.accountNumberMasked,
          accountLast4: input.accountLast4,
          encryptedAccountNumber,
          swiftCode: input.swiftCode,
          referencePrefix: input.referencePrefix,
          payoutSchedule: input.payoutSchedule,
          minimumPayoutAmount: input.minimumPayoutAmount,
          autoTransferEnabled: input.autoTransferEnabled,
          verified: true,
          updatedAt: nowIso,
        },
      })
      .returning();

    return {
      id: row.id,
      accountHolderName: row.accountHolderName,
      bankName: row.bankName,
      branchCode: row.branchCode,
      accountType: row.accountType as BankAccountType,
      accountNumberMasked: row.accountNumberMasked,
      accountLast4: row.accountLast4,
      swiftCode: row.swiftCode,
      referencePrefix: row.referencePrefix,
      payoutSchedule: row.payoutSchedule as PayoutSchedule,
      minimumPayoutAmount: row.minimumPayoutAmount,
      autoTransferEnabled: row.autoTransferEnabled,
      verified: row.verified,
      updatedAt: row.updatedAt,
    };
  });
}

export async function updateSubscriptionPlanDefinition(
  planId: SubscriptionPlanId,
  patch: {
    name: string;
    siteRangeLabel: string;
    maxSites: number | null;
    monthlyPrice: number;
    annualPrice?: number;
    description: string;
    features: string[];
  }
): Promise<SubscriptionPlanInfo> {
  return runSanitizedDb('updateSubscriptionPlanDefinition', async (database) => {
    const monthlyCents = Math.round(patch.monthlyPrice * 100);
    const annualCents = Math.round((patch.annualPrice ?? patch.monthlyPrice * 10) * 100);
    await database.transaction(async (tx) => {
      await tx
        .update(subscriptionPlans)
        .set({
          name: patch.name,
          siteRangeLabel: patch.siteRangeLabel,
          maxSites: patch.maxSites,
          monthlyPriceCents: monthlyCents,
          annualPriceCents: annualCents,
          description: patch.description,
          features: patch.features,
        })
        .where(eq(subscriptionPlans.id, planId));

      await tx
        .update(companies)
        .set({
          maxSites: patch.maxSites,
          monthlyPrice: Math.round(patch.monthlyPrice),
        })
        .where(eq(companies.subscriptionPlan, planId));
    });

    const map = await getPlansMapFromDb();
    return map[planId];
  });
}

export async function upsertCustomerPaymentMandate(params: {
  companyId: string;
  paymentMethodType: PaymentMandateType;
  holderName: string;
  brandOrBank: string;
  billingEmail: string;
  billingDayOfMonth: number;
  bankDetails?: {
    bankName: string;
    branchCode: string;
    accountType: BankAccountType;
    accountNumberMasked: string;
    encryptedAccountNumber: string;
    last4: string;
  } | null;
  gatewayProvider: 'PAYFAST' | 'MANUAL_EFT';
  autoBillingEnabled?: boolean;
}): Promise<void> {
  await withTenantTransaction(params.companyId, 'upsertCustomerPaymentMandate', async (tx) => {
    const now = new Date();
    const custRows = await tx
      .select()
      .from(customers)
      .where(eq(customers.companyId, params.companyId));
    const cur = custRows[0];

    if (cur) {
      await tx
        .update(customers)
        .set({
          paymentMethodType: params.paymentMethodType,
          holderName: params.holderName,
          brandOrBank: params.brandOrBank,
          billingEmail: params.billingEmail,
          billingDayOfMonth: params.billingDayOfMonth,
          bankName: params.bankDetails?.bankName ?? cur.bankName,
          branchCode: params.bankDetails?.branchCode ?? cur.branchCode,
          accountType: params.bankDetails?.accountType ?? cur.accountType,
          accountNumberMasked: params.bankDetails?.accountNumberMasked ?? cur.accountNumberMasked,
          encryptedBankAccount: params.bankDetails
            ? { compact: params.bankDetails.encryptedAccountNumber }
            : cur.encryptedBankAccount,
          last4: params.bankDetails?.last4 ?? cur.last4,
          updatedAt: now,
        })
        .where(eq(customers.id, cur.id));
    }

    const subPatch: Record<string, unknown> = {
      gatewayProvider: params.gatewayProvider,
      updatedAt: now,
    };
    if (params.autoBillingEnabled !== undefined) {
      subPatch.autoBillingEnabled = params.autoBillingEnabled;
    }
    await tx
      .update(subscriptions)
      .set(subPatch)
      .where(eq(subscriptions.companyId, params.companyId));
  });
}

export async function setSubscriptionAutoBillingToggle(
  companyId: string,
  enabled: boolean
): Promise<boolean> {
  return withTenantTransaction(companyId, 'setSubscriptionAutoBillingToggle', async (tx) => {
    await tx
      .update(subscriptions)
      .set({ autoBillingEnabled: enabled, updatedAt: new Date() })
      .where(eq(subscriptions.companyId, companyId));
    return enabled;
  });
}

export async function scheduleCancelAtPeriodEnd(params: {
  companyId: string;
  actorUserId: string;
  actorRole: string;
  reason?: string;
}): Promise<void> {
  await withTenantTransaction(params.companyId, 'scheduleCancelAtPeriodEnd', async (tx) => {
    const subRows = await tx
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.companyId, params.companyId));
    const sub = subRows[0];
    if (!sub) return;
    const now = new Date();
    const note =
      params.reason ||
      `Subscriber scheduled cancellation at end of current period (${sub.nextBillingDate || 'cycle end'}).`;
    await tx
      .update(subscriptions)
      .set({
        cancelAtPeriodEnd: true,
        cancellationReason: note,
        updatedAt: now,
      })
      .where(eq(subscriptions.id, sub.id));

    await tx.insert(subscriptionHistory).values({
      id: `hist-${crypto.randomUUID().slice(0, 10)}`,
      companyId: params.companyId,
      subscriptionId: sub.id,
      eventType: 'CANCEL_AT_PERIOD_END_SCHEDULED',
      fromPlanId: sub.planId,
      toPlanId: sub.planId,
      fromStatus: sub.status,
      toStatus: sub.status,
      actorUserId: params.actorUserId,
      actorRole: params.actorRole,
      note,
    });
  });
}

export async function reactivateCompanySubscription(params: {
  companyId: string;
  actorUserId: string;
  actorRole: string;
}): Promise<{ ok: boolean; status: string; requiresPayment: boolean }> {
  return withTenantTransaction(params.companyId, 'reactivateCompanySubscription', async (tx) => {
    const subRows = await tx
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.companyId, params.companyId));
    const sub = subRows[0];
    if (!sub) {
      throw new Error('Subscription record not found.');
    }
    const now = new Date();
    if (sub.status === 'ACTIVE' && sub.cancelAtPeriodEnd) {
      await tx
        .update(subscriptions)
        .set({
          cancelAtPeriodEnd: false,
          cancellationReason: null,
          autoBillingEnabled: true,
          updatedAt: now,
        })
        .where(eq(subscriptions.id, sub.id));
      await tx.insert(subscriptionHistory).values({
        id: `hist-${crypto.randomUUID().slice(0, 10)}`,
        companyId: params.companyId,
        subscriptionId: sub.id,
        eventType: 'SUBSCRIPTION_REACTIVATED',
        fromPlanId: sub.planId,
        toPlanId: sub.planId,
        fromStatus: sub.status,
        toStatus: 'ACTIVE',
        actorUserId: params.actorUserId,
        actorRole: params.actorRole,
        note: 'Pending period-end cancellation was cleared; automatic renewal restored.',
      });
      return { ok: true, status: 'ACTIVE', requiresPayment: false };
    }

    if (sub.status === 'CANCELLED' || sub.status === 'SUSPENDED' || sub.status === 'PAST_DUE') {
      return { ok: false, status: sub.status, requiresPayment: true };
    }

    return { ok: true, status: sub.status, requiresPayment: false };
  });
}

export async function getPaymentTransactionByIdOrRef(idOrRef: string) {
  return runSanitizedDb('getPaymentTransactionByIdOrRef', async (database) => {
    const rows = await database
      .select()
      .from(paymentTransactions)
      .where(
        sql`${paymentTransactions.id} = ${idOrRef} OR ${paymentTransactions.paymentReference} = ${idOrRef}`
      );
    return rows[0] ?? null;
  });
}

export async function updateTransactionEftProof(
  txIdOrRef: string,
  companyId: string,
  eftProofReference: string
) {
  return withTenantTransaction(companyId, 'updateTransactionEftProof', async (tx) => {
    const rows = await tx
      .select()
      .from(paymentTransactions)
      .where(
        and(
          eq(paymentTransactions.companyId, companyId),
          sql`(${paymentTransactions.id} = ${txIdOrRef} OR ${paymentTransactions.paymentReference} = ${txIdOrRef})`
        )
      );
    const cur = rows[0];
    if (!cur) return null;
    const [updated] = await tx
      .update(paymentTransactions)
      .set({ eftProofReference })
      .where(eq(paymentTransactions.id, cur.id))
      .returning();
    return mapTxRowToBillingTx(updated);
  });
}

export async function rejectPendingTransactionByMaster(
  txId: string,
  reason: string
) {
  return runSanitizedDb('rejectPendingTransactionByMaster', async (database) => {
    return database.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(paymentTransactions)
        .where(eq(paymentTransactions.id, txId));
      const cur = rows[0];
      if (!cur) return null;
      if (cur.status !== 'PENDING_VERIFICATION') {
        throw new Error('Only transactions awaiting verification can be rejected.');
      }
      await tx.execute(
        sql`SELECT set_config('app.current_company_id', ${cur.companyId}, true)`
      );
      const [updated] = await tx
        .update(paymentTransactions)
        .set({ status: 'FAILED', reason })
        .where(eq(paymentTransactions.id, cur.id))
        .returning();
      if (cur.invoiceId) {
        await tx
          .update(invoices)
          .set({ status: 'FAILED' })
          .where(and(eq(invoices.id, cur.invoiceId), eq(invoices.status, 'OPEN')));
      }
      return mapTxRowToBillingTx(updated);
    });
  });
}

export async function getMasterFinanceDashboardData(
  ownerEmail: string
): Promise<MasterFinanceData> {
  return runSanitizedDb('getMasterFinanceDashboardData', async (database) => {
    const [
      compRows,
      userRows,
      projRows,
      custRows,
      subRows,
      txRows,
      payoutRows,
      ledgerRows,
      webhookRows,
      plansMap,
      orderedPlans,
      ownerBank,
      settingsRow,
    ] = await Promise.all([
      database.select().from(companies),
      database.select().from(users),
      database.select().from(projects),
      database.select().from(customers),
      database.select().from(subscriptions),
      database
        .select()
        .from(paymentTransactions)
        .orderBy(desc(paymentTransactions.createdAt))
        .limit(120),
      database
        .select()
        .from(payoutTransfers)
        .orderBy(desc(payoutTransfers.initiatedAt))
        .limit(120),
      database
        .select()
        .from(ledgerEntries)
        .orderBy(desc(ledgerEntries.createdAt))
        .limit(120),
      database
        .select()
        .from(webhookEvents)
        .orderBy(desc(webhookEvents.receivedAt))
        .limit(80),
      getPlansMapFromDb(),
      getOrderedPlansFromDb('ALL'),
      getOwnerBankAccount(),
      getSystemSettings(),
    ]);

    const custByComp = new Map(custRows.map((c) => [c.companyId, c]));
    const subByComp = new Map(subRows.map((s) => [s.companyId, s]));

    const subscriberCompanies = compRows
      .filter((c) => c.id !== 'comp-master')
      .map(mapCompanyRow);

    const companyRows: MasterFinanceCompanyRow[] = subscriberCompanies.map((c) => {
      const planId = (c.subscriptionPlan || 'BASIC') as SubscriptionPlanId;
      const plan = plansMap[planId] || plansMap.BASIC;
      const billingStatus = (c.billingStatus || 'ACTIVE') as SubscriptionBillingStatus;
      const compProjects = projRows.filter((p) => p.companyId === c.id);
      const compUsers = userRows.filter((u) => u.companyId === c.id && u.role !== 'MASTER');
      const activeSites = compProjects.filter((p) => p.status !== 'INACTIVE').length;

      const isPaying = c.status === 'ACTIVE' && billingStatus === 'ACTIVE';
      const isTrial = c.status === 'ACTIVE' && billingStatus === 'TRIAL';
      const isAtRisk =
        c.status === 'SUSPENDED' ||
        billingStatus === 'PAST_DUE' ||
        billingStatus === 'SUSPENDED';

      const cust = custByComp.get(c.id) || null;
      const sub = subByComp.get(c.id) || null;
      const profile = mapCustomerAndSubToBillingProfile(cust, sub, c);
      const consent = profile?.legalConsent || null;

      return {
        ...c,
        planId,
        planName: plan.name,
        siteRangeLabel: plan.siteRangeLabel,
        monthlyPrice: plan.monthlyPrice,
        billingStatus,
        activeSiteCount: activeSites,
        totalSiteCount: compProjects.length,
        totalUserCount: compUsers.length,
        activeUserCount: compUsers.filter((u) => u.status === 'ACTIVE').length,
        suspendedUserCount: compUsers.filter((u) => u.status === 'SUSPENDED').length,
        adminCount: compUsers.filter((u) => u.role === 'ADMIN').length,
        contractorCount: compUsers.filter((u) => u.role === 'CONTRACTOR').length,
        monthlyRevenue: isPaying ? plan.monthlyPrice : 0,
        trialPotentialRevenue: isTrial ? plan.monthlyPrice : 0,
        atRiskRevenue: isAtRisk ? plan.monthlyPrice : 0,
        autoBillingEnabled: profile?.autoBillingEnabled ?? false,
        nextBillingDate: profile?.nextBillingDate ?? null,
        paymentMethodSummary: profile
          ? profile.bankVerified && profile.accountNumberMasked
            ? `${profile.bankName || profile.brandOrBank} ${profile.accountNumberMasked}`
            : profile.brandOrBank
          : null,
        bankAccountSummary:
          profile?.bankVerified && profile.accountNumberMasked
            ? `${profile.bankName || profile.brandOrBank} (${profile.branchCode || ''}) ${
                profile.accountNumberMasked
              }`
            : null,
        legalConsentVersion: consent?.version ?? null,
        legalConsentAcceptedAt: consent?.acceptedAt ?? null,
      };
    });

    const monthlyRecurringRevenue = companyRows.reduce((s, c) => s + c.monthlyRevenue, 0);
    const trialPipelineMonthly = companyRows.reduce((s, c) => s + c.trialPotentialRevenue, 0);
    const atRiskMonthly = companyRows.reduce((s, c) => s + c.atRiskRevenue, 0);

    const subscriberAccounts = userRows.filter((u) => u.role !== 'MASTER');
    const compMap = new Map(companyRows.map((c) => [c.id, c]));

    const accounts: MasterFinanceAccountRow[] = subscriberAccounts.map((u) => {
      const comp = compMap.get(u.companyId);
      const mapped = sanitizeUserForClient(mapUserRow(u));
      return {
        ...mapped,
        companyStatus: (comp?.status || 'ACTIVE') as CompanyStatus,
        companyBillingStatus: (comp?.billingStatus || 'ACTIVE') as SubscriptionBillingStatus,
        companyPlanName: comp?.planName || 'Basic Package',
        companyMonthlyPrice: comp?.monthlyPrice ?? 250,
      };
    });

    const packageBreakdown: MasterFinancePackageBreakdown[] = orderedPlans.map((plan) => {
      const members = companyRows.filter((c) => c.planId === plan.id);
      return {
        planId: plan.id,
        name: plan.name,
        siteRangeLabel: plan.siteRangeLabel,
        monthlyPrice: plan.monthlyPrice,
        totalSubscribers: members.length,
        payingCount: members.filter((c) => c.monthlyRevenue > 0).length,
        trialCount: members.filter((c) => c.billingStatus === 'TRIAL').length,
        suspendedOrPastDueCount: members.filter(
          (c) =>
            c.status === 'SUSPENDED' ||
            c.billingStatus === 'PAST_DUE' ||
            c.billingStatus === 'SUSPENDED'
        ).length,
        monthlyRevenue: members.reduce((s, c) => s + c.monthlyRevenue, 0),
      };
    });

    const mappedTxs = txRows.map(mapTxRowToBillingTx);
    const mappedPayouts = payoutRows.map(mapPayoutRow);

    const totalCollected = mappedTxs
      .filter((t) => t.status === 'PAID' || t.status === 'TRIAL_CONVERTED')
      .reduce((s, t) => s + t.amount, 0);
    const totalTransferredToBank = mappedPayouts
      .filter((p) => p.status === 'TRANSFERRED')
      .reduce((s, p) => s + p.amount, 0);
    const pendingSettlement = mappedPayouts
      .filter((p) => p.status !== 'TRANSFERRED')
      .reduce((s, p) => s + p.amount, 0);

    const pf = getPayfastConfig();

    return {
      ownerEmail,
      currency: 'R',
      summary: {
        monthlyRecurringRevenue,
        annualRunRate: monthlyRecurringRevenue * 12,
        trialPipelineMonthly,
        atRiskMonthly,
        totalCompanies: companyRows.length,
        activeCompanies: companyRows.filter((c) => c.status === 'ACTIVE').length,
        suspendedCompanies: companyRows.filter((c) => c.status === 'SUSPENDED').length,
        cancelledCompanies: companyRows.filter((c) => c.billingStatus === 'CANCELLED').length,
        permanentResidentCompanies: companyRows.filter(
          (c) => c.permanentResidence && c.status === 'ACTIVE'
        ).length,
        permanentResidentAccounts: accounts.filter(
          (a) => a.permanentResidence && a.status === 'ACTIVE'
        ).length,
        payingCompanies: companyRows.filter((c) => c.monthlyRevenue > 0).length,
        trialCompanies: companyRows.filter((c) => c.billingStatus === 'TRIAL').length,
        pastDueCompanies: companyRows.filter((c) => c.billingStatus === 'PAST_DUE').length,
        pendingPaymentCompanies: companyRows.filter(
          (c) => c.billingStatus === 'PENDING_PAYMENT'
        ).length,
        totalAccounts: accounts.length,
        activeAccounts: accounts.filter((a) => a.status === 'ACTIVE').length,
        suspendedAccounts: accounts.filter((a) => a.status === 'SUSPENDED').length,
        adminAccounts: accounts.filter((a) => a.role === 'ADMIN').length,
        contractorAccounts: accounts.filter((a) => a.role === 'CONTRACTOR').length,
      },
      gatewayStatus: {
        payfastLive: pf.live,
        payfastSandbox: pf.sandbox,
        activeProvider: pf.live ? 'PAYFAST' : 'MANUAL_EFT',
      },
      payoutSummary: {
        totalCollected: Math.round(totalCollected * 100) / 100,
        totalTransferredToBank: Math.round(totalTransferredToBank * 100) / 100,
        pendingSettlement: Math.round(pendingSettlement * 100) / 100,
        autoBillingSubscribersCount: subRows.filter(
          (s) => s.autoBillingEnabled && s.status !== 'CANCELLED'
        ).length,
        lastAutomatedRunAt: settingsRow.lastAutomatedBillingRunAt,
      },
      ownerBankAccount: ownerBank,
      billingTransactions: mappedTxs,
      payoutTransfers: mappedPayouts,
      ledgerEntries: ledgerRows.map((l) => ({
        id: l.id,
        entryGroupId: l.entryGroupId,
        companyId: l.companyId,
        entryType: l.entryType,
        accountCode: l.accountCode,
        direction: l.direction as 'DEBIT' | 'CREDIT',
        amountCents: l.amountCents,
        currency: l.currency,
        description: l.description,
        createdAt: l.createdAt.toISOString(),
      })),
      webhookEvents: webhookRows.map((w) => ({
        id: w.id,
        provider: w.provider,
        externalEventId: w.externalEventId,
        paymentReference: w.paymentReference,
        eventType: w.eventType,
        signatureValid: w.signatureValid,
        serverValidated: w.serverValidated,
        processingStatus: w.processingStatus,
        processingNote: w.processingNote,
        receivedAt: w.receivedAt.toISOString(),
      })),
      packageBreakdown,
      plans: orderedPlans,
      companies: companyRows,
      accounts,
    };
  });
}

// ============================================================================
// DIAGNOSTICS, CLOUD SYNC & SNAPSHOT BACKUPS
// ============================================================================

export async function getSystemDiagnosticsCounts() {
  return runSanitizedDb('getSystemDiagnosticsCounts', async (database) => {
    const [
      compC,
      projC,
      userC,
      tplC,
      recC,
      incC,
      capaC,
      actC,
      whC,
      txC,
      fileC,
      migRows,
    ] = await Promise.all([
      database.select({ cnt: sql<number>`count(*)::int` }).from(companies),
      database.select({ cnt: sql<number>`count(*)::int` }).from(projects),
      database.select({ cnt: sql<number>`count(*)::int` }).from(users),
      database.select({ cnt: sql<number>`count(*)::int` }).from(sheTemplates),
      database.select({ cnt: sql<number>`count(*)::int` }).from(sheRecords),
      database.select({ cnt: sql<number>`count(*)::int` }).from(incidents),
      database.select({ cnt: sql<number>`count(*)::int` }).from(capas),
      database.select({ cnt: sql<number>`count(*)::int` }).from(activities),
      database.select({ cnt: sql<number>`count(*)::int` }).from(workHoursLogs),
      database.select({ cnt: sql<number>`count(*)::int` }).from(paymentTransactions),
      database.select({ cnt: sql<number>`count(*)::int` }).from(storedFiles),
      database.select().from(schemaMigrationsLog),
    ]);

    return {
      migrationsApplied: migRows.map((m) => m.migrationName),
      recordCounts: {
        companies: compC[0]?.cnt ?? 0,
        projects: projC[0]?.cnt ?? 0,
        users: userC[0]?.cnt ?? 0,
        templates: tplC[0]?.cnt ?? 0,
        sheRecords: recC[0]?.cnt ?? 0,
        incidents: incC[0]?.cnt ?? 0,
        capas: capaC[0]?.cnt ?? 0,
        activities: actC[0]?.cnt ?? 0,
        workHoursLogs: whC[0]?.cnt ?? 0,
        billingTransactions: txC[0]?.cnt ?? 0,
        storedFiles: fileC[0]?.cnt ?? 0,
      },
    };
  });
}

export async function listDeletedAuditIds(): Promise<{
  companies: string[];
  users: string[];
}> {
  return runSanitizedDb('listDeletedAuditIds', async (database) => {
    const rows = await database.select().from(deletedAuditIds);
    return {
      companies: rows.filter((r) => r.entityType === 'COMPANY').map((r) => r.entityId),
      users: rows.filter((r) => r.entityType === 'USER').map((r) => r.entityId),
    };
  });
}

export async function exportTenantCloudBackup(user: ServerUserRecord) {
  return runSanitizedDb('exportTenantCloudBackup', async (database) => {
    const isMaster = user.role === 'MASTER';
    const [
      compRows,
      projRows,
      userRows,
      tplRows,
      allocRows,
      recRows,
      incRows,
      capaRows,
      whRows,
      taskRows,
      trRows,
      actRows,
    ] = await Promise.all([
      isMaster
        ? database.select().from(companies)
        : database.select().from(companies).where(eq(companies.id, user.companyId)),
      isMaster
        ? database.select().from(projects)
        : database.select().from(projects).where(eq(projects.companyId, user.companyId)),
      isMaster
        ? database.select().from(users)
        : database.select().from(users).where(eq(users.companyId, user.companyId)),
      database.select().from(sheTemplates),
      isMaster
        ? database.select().from(sheAllocations)
        : database.select().from(sheAllocations).where(eq(sheAllocations.companyId, user.companyId)),
      isMaster
        ? database.select().from(sheRecords)
        : database.select().from(sheRecords).where(eq(sheRecords.companyId, user.companyId)),
      isMaster
        ? database.select().from(incidents)
        : database.select().from(incidents).where(eq(incidents.companyId, user.companyId)),
      isMaster
        ? database.select().from(capas)
        : database.select().from(capas).where(eq(capas.companyId, user.companyId)),
      isMaster
        ? database.select().from(workHoursLogs)
        : database.select().from(workHoursLogs).where(eq(workHoursLogs.companyId, user.companyId)),
      isMaster
        ? database.select().from(tasks)
        : database.select().from(tasks).where(eq(tasks.companyId, user.companyId)),
      isMaster
        ? database.select().from(trainingStats)
        : database.select().from(trainingStats).where(eq(trainingStats.companyId, user.companyId)),
      isMaster
        ? database.select().from(activities)
        : database.select().from(activities).where(eq(activities.companyId, user.companyId)),
    ]);

    const allocationsMap: Record<string, string[]> = {};
    for (const a of allocRows) {
      allocationsMap[a.id] = Array.isArray(a.templateIds) ? a.templateIds : [];
    }

    return {
      exportedAt: new Date().toISOString(),
      appVersion: APP_VERSION,
      schemaVersion: SCHEMA_VERSION,
      ownerCompanyId: user.companyId,
      ownerEmail: user.email,
      companies: compRows.map(mapCompanyRow),
      projects: projRows.map(mapProjectRow),
      users: userRows.map(mapUserRow).map(sanitizeUserForClient),
      templates: tplRows.map(mapTemplateRow),
      sheAllocations: allocationsMap,
      sheRecords: recRows.map(mapSheRecordRow),
      incidents: incRows,
      capas: capaRows,
      workHoursLogs: whRows,
      tasks: taskRows,
      trainingStats: trRows,
      activities: actRows,
    };
  });
}

export async function mergeTenantCloudBackup(
  user: ServerUserRecord,
  snapshot: Record<string, unknown>
): Promise<{
  restoredCounts: {
    projects: number;
    sheRecords: number;
    incidents: number;
    capas: number;
    workHoursLogs: number;
    activities: number;
  };
}> {
  const companyId = user.companyId;
  return withTenantTransaction(companyId, 'mergeTenantCloudBackup', async (tx) => {
    let pCount = 0;
    let rCount = 0;
    let iCount = 0;
    let cCount = 0;
    let wCount = 0;
    let aCount = 0;

    const projList = Array.isArray(snapshot.projects) ? snapshot.projects : [];
    for (const raw of projList) {
      const p = raw as Record<string, unknown>;
      if (String(p.companyId || '') !== companyId) continue;
      const inserted = await tx
        .insert(projects)
        .values({
          id: String(p.id),
          companyId,
          name: String(p.name || ''),
          code: String(p.code || ''),
          location: String(p.location || ''),
          clientName: String(p.clientName || ''),
          startDate: String(p.startDate || ''),
          endDate: String(p.endDate || ''),
          assignedContractorIds: Array.isArray(p.assignedContractorIds)
            ? (p.assignedContractorIds as string[])
            : [],
          status: String(p.status || 'ACTIVE'),
        })
        .onConflictDoNothing()
        .returning({ id: projects.id });
      if (inserted.length > 0) pCount++;
    }

    const recList = Array.isArray(snapshot.sheRecords) ? snapshot.sheRecords : [];
    for (const raw of recList) {
      const r = raw as Record<string, unknown>;
      const pid = String(r.projectId || '');
      if (!pid) continue;
      const projCheck = await tx
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.id, pid), eq(projects.companyId, companyId)));
      if (projCheck.length === 0) continue;

      const inserted = await tx
        .insert(sheRecords)
        .values({
          id: String(r.id),
          companyId,
          projectId: pid,
          contractorId: String(r.contractorId || ''),
          templateId: String(r.templateId || ''),
          status: String(r.status || 'MISSING'),
          expiryDate: r.expiryDate ? String(r.expiryDate) : null,
          fileName: r.fileName ? String(r.fileName) : null,
          fileMime: r.fileMime ? String(r.fileMime) : null,
          fileSize: r.fileSize === null || r.fileSize === undefined ? null : Number(r.fileSize),
          storedFileId: r.storedFileId ? String(r.storedFileId) : null,
          uploadedBy: r.uploadedBy ? String(r.uploadedBy) : null,
          uploadedByName: r.uploadedByName ? String(r.uploadedByName) : null,
          uploadedAt: r.uploadedAt ? String(r.uploadedAt) : null,
          approvedBy: r.approvedBy ? String(r.approvedBy) : null,
          approvedAt: r.approvedAt ? String(r.approvedAt) : null,
          rejectionReason: r.rejectionReason ? String(r.rejectionReason) : null,
          notes: r.notes ? String(r.notes) : null,
        })
        .onConflictDoNothing()
        .returning({ id: sheRecords.id });
      if (inserted.length > 0) rCount++;
    }

    const incList = Array.isArray(snapshot.incidents) ? snapshot.incidents : [];
    for (const raw of incList) {
      const inc = raw as Record<string, unknown>;
      if (String(inc.companyId || '') !== companyId) continue;
      const inserted = await tx
        .insert(incidents)
        .values({
          id: String(inc.id),
          companyId,
          projectId: String(inc.projectId || ''),
          category: String(inc.category || 'NEAR_MISS'),
          title: String(inc.title || ''),
          description: String(inc.description || ''),
          location: String(inc.location || ''),
          dateOccurred: String(inc.dateOccurred || ''),
          reportedBy: String(inc.reportedBy || ''),
          severity: String(inc.severity || 'LOW'),
          status: String(inc.status || 'OPEN'),
        })
        .onConflictDoNothing()
        .returning({ id: incidents.id });
      if (inserted.length > 0) iCount++;
    }

    const capaList = Array.isArray(snapshot.capas) ? snapshot.capas : [];
    for (const raw of capaList) {
      const cp = raw as Record<string, unknown>;
      if (String(cp.companyId || '') !== companyId) continue;
      const inserted = await tx
        .insert(capas)
        .values({
          id: String(cp.id),
          companyId,
          projectId: String(cp.projectId || ''),
          title: String(cp.title || ''),
          source: String(cp.source || ''),
          assignedTo: String(cp.assignedTo || ''),
          dueDate: String(cp.dueDate || ''),
          status: String(cp.status || 'OPEN'),
          priority: String(cp.priority || 'MEDIUM'),
          createdAt: String(cp.createdAt || ''),
        })
        .onConflictDoNothing()
        .returning({ id: capas.id });
      if (inserted.length > 0) cCount++;
    }

    const whList = Array.isArray(snapshot.workHoursLogs) ? snapshot.workHoursLogs : [];
    for (const raw of whList) {
      const wh = raw as Record<string, unknown>;
      if (String(wh.companyId || '') !== companyId) continue;
      const inserted = await tx
        .insert(workHoursLogs)
        .values({
          id: String(wh.id),
          companyId,
          projectId: String(wh.projectId || ''),
          periodLabel: String(wh.periodLabel || ''),
          hoursWorked: Number(wh.hoursWorked || 0),
          headcount: Number(wh.headcount || 0),
          submittedBy: String(wh.submittedBy || ''),
          submittedAt: String(wh.submittedAt || ''),
          submittedTime: wh.submittedTime ? String(wh.submittedTime) : null,
        })
        .onConflictDoNothing()
        .returning({ id: workHoursLogs.id });
      if (inserted.length > 0) wCount++;
    }

    const actList = Array.isArray(snapshot.activities) ? snapshot.activities : [];
    for (const raw of actList) {
      const act = raw as Record<string, unknown>;
      if (String(act.companyId || '') !== companyId) continue;
      const inserted = await tx
        .insert(activities)
        .values({
          id: String(act.id),
          companyId,
          projectId: String(act.projectId || ''),
          type: String(act.type || 'OBSERVATION'),
          title: String(act.title || ''),
          details: String(act.details || ''),
          recordedBy: String(act.recordedBy || ''),
          recordedAt: String(act.recordedAt || ''),
          recordedTime: act.recordedTime ? String(act.recordedTime) : null,
          scoreOrOutcome: String(act.scoreOrOutcome || ''),
        })
        .onConflictDoNothing()
        .returning({ id: activities.id });
      if (inserted.length > 0) aCount++;
    }

    return {
      restoredCounts: {
        projects: pCount,
        sheRecords: rCount,
        incidents: iCount,
        capas: cCount,
        workHoursLogs: wCount,
        activities: aCount,
      },
    };
  });
}

export async function exportFullPlatformJsonSnapshot() {
  return runSanitizedDb('exportFullPlatformJsonSnapshot', async (database) => {
    const [
      compRows,
      projRows,
      userRows,
      tplRows,
      allocRows,
      recRows,
      fileRows,
      incRows,
      capaRows,
      whRows,
      taskRows,
      trRows,
      actRows,
      annRows,
      settingsRow,
      plansMap,
      txRows,
      payoutRows,
      ownerBank,
    ] = await Promise.all([
      database.select().from(companies),
      database.select().from(projects),
      database.select().from(users),
      database.select().from(sheTemplates),
      database.select().from(sheAllocations),
      database.select().from(sheRecords),
      database.select().from(storedFiles),
      database.select().from(incidents),
      database.select().from(capas),
      database.select().from(workHoursLogs),
      database.select().from(tasks),
      database.select().from(trainingStats),
      database.select().from(activities),
      database.select().from(announcements),
      getSystemSettings(),
      getPlansMapFromDb(),
      database.select().from(paymentTransactions),
      database.select().from(payoutTransfers),
      getOwnerBankAccount(),
    ]);

    const allocationsMap: Record<string, string[]> = {};
    for (const a of allocRows) {
      allocationsMap[a.id] = a.templateIds;
    }

    return {
      appVersion: APP_VERSION,
      schemaVersion: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      companies: compRows.map(mapCompanyRow),
      projects: projRows.map(mapProjectRow),
      users: userRows.map(mapUserRow).map(sanitizeUserForClient),
      templates: tplRows.map(mapTemplateRow),
      sheAllocations: allocationsMap,
      sheRecords: recRows.map(mapSheRecordRow),
      storedFiles: fileRows,
      incidents: incRows,
      capas: capaRows,
      workHoursLogs: whRows,
      tasks: taskRows,
      trainingStats: trRows,
      activities: actRows,
      announcements: annRows,
      settings: settingsRow,
      subscriptionPlans: plansMap,
      ownerBankAccount: ownerBank,
      billingTransactions: txRows.map(mapTxRowToBillingTx),
      payoutTransfers: payoutRows.map(mapPayoutRow),
    };
  });
}

export { decryptStringCompact, encryptJsonBlob, encryptStringCompact };
