import crypto from 'node:crypto';
import fs from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { db, isSqlConfigured, runSanitizedDb } from './index.ts';
import { ensureFinancialImmutabilityAndTenantRls } from './constraints.ts';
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
  workHoursLogs,
} from './schema.ts';
import { DEFAULT_SHE_REQUIREMENTS } from '../data/sheRequirements.ts';
import { DEFAULT_COMMERCIAL_PLANS, calculateVatBreakdownCents } from '../../server/billing/plans.ts';
import { createBackupSnapshot } from '../../server/storageEngine.ts';
import { encryptJsonBlob, hashPassword } from '../../server/crypto.ts';
import { APP_VERSION, SCHEMA_VERSION } from '../../server/version.ts';

const MIGRATION_KEY = 'migrate_db_json_to_postgres_v3';

const DEMO_COMPANY_IDS = new Set(['comp-apex', 'comp-veld']);
const DEMO_PROJECT_IDS = new Set(['proj-1', 'proj-2', 'proj-3']);
const DEMO_USER_IDS = new Set([
  'user-admin-1',
  'user-admin-2',
  'user-contractor-1',
  'user-contractor-2',
  'user-contractor-3',
]);
const DEMO_EMAILS = new Set([
  'admin@apexconstruct.co.za',
  'admin@veldcivil.co.za',
  'contractor@sparkelec.co.za',
  'johan@krugerrigging.co.za',
  'bongani@zulucivil.co.za',
]);

interface LegacyDbShape {
  companies?: Record<string, unknown>[];
  projects?: Record<string, unknown>[];
  users?: Record<string, unknown>[];
  templates?: Record<string, unknown>[];
  sheRecords?: Record<string, unknown>[];
  sheAllocations?: Record<string, string[]>;
  storedFiles?: Record<string, unknown>[];
  incidents?: Record<string, unknown>[];
  capas?: Record<string, unknown>[];
  workHoursLogs?: Record<string, unknown>[];
  tasks?: Record<string, unknown>[];
  trainingStats?: Record<string, unknown>[];
  activities?: Record<string, unknown>[];
  announcements?: Record<string, unknown>[];
  settings?: Record<string, unknown>;
  subscriptionPlans?: Record<string, Record<string, unknown>>;
  ownerBankAccount?: Record<string, unknown> | null;
  subscriberBillingProfiles?: Record<string, Record<string, unknown>>;
  billingTransactions?: Record<string, unknown>[];
  payoutTransfers?: Record<string, unknown>[];
  lastAutomatedBillingRunAt?: string | null;
  masterDeletedCompanyIds?: string[];
  masterDeletedUserIds?: string[];
}

export async function bootstrapPostgresAndMigrateFromJson(options: {
  dbFile: string;
  backupsDir: string;
  masterOwnerEmail: string;
  sessionSecret: string;
}): Promise<{
  migratedFromFile: boolean;
  alreadyMigrated: boolean;
  summaryCounts: { companies: number; users: number; templates: number };
}> {
  if (!isSqlConfigured()) {
    throw new Error(
      'Cloud SQL environment variables (SQL_HOST, SQL_USER, SQL_PASSWORD, SQL_DB_NAME) are required.'
    );
  }

  return runSanitizedDb('bootstrapPostgresAndMigrateFromJson', async () => {
    // 1. Check if migration has already run
    const existingLog = await db
      .select()
      .from(schemaMigrationsLog)
      .where(eq(schemaMigrationsLog.migrationName, MIGRATION_KEY));

    const existingCompaniesCountRows = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(companies);
    const existingCompaniesCount = existingCompaniesCountRows[0]?.cnt ?? 0;

    if (existingLog.length > 0 && existingCompaniesCount > 0) {
      // Ensure commercial plans + immutability/RLS constraints are up to date
      await seedMissingSubscriptionPlans();
      await ensureFinancialImmutabilityAndTenantRls();
      const usersCnt = await db.select({ cnt: sql<number>`count(*)::int` }).from(users);
      const tplCnt = await db.select({ cnt: sql<number>`count(*)::int` }).from(sheTemplates);
      return {
        migratedFromFile: false,
        alreadyMigrated: true,
        summaryCounts: {
          companies: existingCompaniesCount,
          users: usersCnt[0]?.cnt ?? 0,
          templates: tplCnt[0]?.cnt ?? 0,
        },
      };
    }

    let rawJson: LegacyDbShape = {};
    let migratedFromFile = false;
    let sourceChecksum = 'fresh-seed';

    if (fs.existsSync(options.dbFile)) {
      const content = fs.readFileSync(options.dbFile, 'utf8');
      sourceChecksum = crypto.createHash('sha256').update(content).digest('hex');
      rawJson = JSON.parse(content) as LegacyDbShape;
      migratedFromFile = true;
      try {
        createBackupSnapshot(rawJson, options.backupsDir, 'pre-postgres-migration');
      } catch (err) {
        console.warn('[Migration] Pre-migration backup warning:', err);
      }
    }

    await db.transaction(async (tx) => {
      // Seed subscription plans (including annualPriceCents & CONTRACTOR_PRO)
      for (const plan of Object.values(DEFAULT_COMMERCIAL_PLANS)) {
        const override = rawJson.subscriptionPlans?.[plan.id];
        const monthlyZar = Number(override?.monthlyPrice ?? plan.monthlyPrice);
        const annualZar = Number(override?.annualPrice ?? plan.annualPrice ?? monthlyZar * 10);
        await tx
          .insert(subscriptionPlans)
          .values({
            id: plan.id,
            name: String(override?.name ?? plan.name),
            planScope: plan.planScope || 'COMPANY',
            siteRangeLabel: String(override?.siteRangeLabel ?? plan.siteRangeLabel),
            maxSites: override?.maxSites === undefined ? plan.maxSites : (override.maxSites as number | null),
            monthlyPriceCents: Math.round(monthlyZar * 100),
            annualPriceCents: Math.round(annualZar * 100),
            currency: 'ZAR',
            description: String(override?.description ?? plan.description),
            features: Array.isArray(override?.features)
              ? (override.features as string[])
              : plan.features,
            isActive: true,
          })
          .onConflictDoNothing();
      }

      // Seed companies (ensuring comp-master exists and filtering legacy demo companies)
      const legacyCompanies = (rawJson.companies || []).filter(
        (c) => !DEMO_COMPANY_IDS.has(String(c.id || ''))
      );
      if (!legacyCompanies.some((c) => c.id === 'comp-master')) {
        legacyCompanies.unshift({
          id: 'comp-master',
          name: 'EHS Insight Global (System Owner)',
          registrationNumber: '2018/004120/07',
          industry: 'SHEQ Compliance Governance',
          status: 'ACTIVE',
          createdAt: '2025-01-10',
          subscriptionPlan: 'UNLIMITED',
          maxSites: null,
          monthlyPrice: 1500,
          billingStatus: 'ACTIVE',
        });
      }

      const validCompanyIds = new Set<string>();
      for (const c of legacyCompanies) {
        const id = String(c.id);
        validCompanyIds.add(id);
        await tx
          .insert(companies)
          .values({
            id,
            name: String(c.name || 'Company'),
            registrationNumber: String(c.registrationNumber || ''),
            industry: String(c.industry || ''),
            status: String(c.status || 'ACTIVE'),
            createdAt: String(c.createdAt || new Date().toISOString().slice(0, 10)),
            subscriptionPlan: String(c.subscriptionPlan || (id === 'comp-master' ? 'UNLIMITED' : 'BASIC')),
            maxSites: c.maxSites === undefined ? null : (c.maxSites as number | null),
            monthlyPrice: Number(c.monthlyPrice ?? 250),
            billingStatus: String(c.billingStatus || 'ACTIVE'),
            trialStartedAt: c.trialStartedAt ? String(c.trialStartedAt) : null,
            trialEndsAt: c.trialEndsAt ? String(c.trialEndsAt) : null,
            trialUsed: Boolean(c.trialUsed),
            registeredByUserId: c.registeredByUserId ? String(c.registeredByUserId) : null,
            permanentResidence: Boolean(c.permanentResidence || c.billingStatus === 'ACTIVE'),
            paidAt: c.paidAt ? String(c.paidAt) : null,
            canceledAt: c.canceledAt ? String(c.canceledAt) : null,
            autoSuspendedAt: c.autoSuspendedAt ? String(c.autoSuspendedAt) : null,
            suspensionReason: c.suspensionReason ? String(c.suspensionReason) : null,
            autoSuspendedForNonPayment: Boolean(c.autoSuspendedForNonPayment),
          })
          .onConflictDoNothing();
      }

      // Seed users (filtering demo users, binding Master Owner email)
      const legacyUsers = (rawJson.users || []).filter((u) => {
        const uid = String(u.id || '');
        const emailLower = String(u.email || '').trim().toLowerCase();
        return !DEMO_USER_IDS.has(uid) && !DEMO_EMAILS.has(emailLower);
      });
      if (!legacyUsers.some((u) => u.id === 'user-master')) {
        legacyUsers.unshift({
          id: 'user-master',
          name: 'Stephen Tjotjo',
          email: options.masterOwnerEmail,
          role: 'MASTER',
          companyId: 'comp-master',
          companyName: 'EHS Insight Global',
          jobTitle: 'System Owner / Chief SHE Architect',
          status: 'ACTIVE',
          assignedProjectIds: [],
          passwordHash: process.env.MASTER_OWNER_PASSWORD
            ? hashPassword(process.env.MASTER_OWNER_PASSWORD)
            : hashPassword(crypto.randomBytes(24).toString('hex')),
          passwordClaimed: Boolean(process.env.MASTER_OWNER_PASSWORD),
        });
      }

      for (const u of legacyUsers) {
        const cid = String(u.companyId || 'comp-master');
        if (!validCompanyIds.has(cid)) continue;
        const emailLower = String(u.email || '').trim().toLowerCase();
        const isMaster = u.id === 'user-master' || emailLower === options.masterOwnerEmail;
        await tx
          .insert(users)
          .values({
            id: String(u.id),
            name: isMaster ? 'Stephen Tjotjo' : String(u.name || 'User'),
            email: isMaster ? options.masterOwnerEmail : emailLower,
            firebaseUid: u.firebaseUid ? String(u.firebaseUid) : null,
            role: isMaster ? 'MASTER' : u.role === 'MASTER' ? 'ADMIN' : String(u.role || 'CONTRACTOR'),
            contractorAccessMode:
              u.contractorAccessMode
                ? String(u.contractorAccessMode)
                : String(u.role) === 'CONTRACTOR'
                ? 'INVITED_FREE'
                : null,
            companyId: isMaster ? 'comp-master' : cid,
            companyName: String(u.companyName || ''),
            jobTitle: String(u.jobTitle || ''),
            status: String(u.status || 'ACTIVE'),
            assignedProjectIds: Array.isArray(u.assignedProjectIds)
              ? (u.assignedProjectIds as string[])
              : [],
            passwordHash: String(u.passwordHash || ''),
            passwordClaimed: Boolean(u.passwordClaimed),
            tokenVersion: Number(u.tokenVersion ?? 1),
            twoFactorEnabled: Boolean(u.twoFactorEnabled),
            twoFactorSecret: u.twoFactorSecret ? String(u.twoFactorSecret) : null,
            twoFactorPendingSecret: u.twoFactorPendingSecret
              ? String(u.twoFactorPendingSecret)
              : null,
            twoFactorBackupHashes: Array.isArray(u.twoFactorBackupHashes)
              ? (u.twoFactorBackupHashes as string[])
              : [],
            lastLoginAt: u.lastLoginAt ? String(u.lastLoginAt) : null,
            permanentResidence: Boolean(u.permanentResidence),
            autoSuspendedForNonPayment: Boolean(u.autoSuspendedForNonPayment),
            suspendedReason: u.suspendedReason ? String(u.suspendedReason) : null,
            registeredAt: u.registeredAt ? String(u.registeredAt) : null,
          })
          .onConflictDoNothing();
      }

      // Seed SHE templates (122 SA Construction Regs 2014)
      const templatesToInsert =
        Array.isArray(rawJson.templates) && rawJson.templates.length > 0
          ? rawJson.templates
          : DEFAULT_SHE_REQUIREMENTS;
      for (const tpl of templatesToInsert) {
        const t = tpl as Record<string, unknown>;
        await tx
          .insert(sheTemplates)
          .values({
            id: String(t.id),
            code: String(t.code),
            name: String(t.name),
            regulationRef: String(t.regulationRef),
            section: String(t.section),
            required: Boolean(t.required ?? true),
            critical: Boolean(t.critical ?? false),
            defaultValidityDays:
              t.defaultValidityDays === null || t.defaultValidityDays === undefined
                ? null
                : Number(t.defaultValidityDays),
            description: String(t.description || ''),
          })
          .onConflictDoNothing();
      }

      // Projects
      const validProjects = new Map<string, string>();
      for (const p of rawJson.projects || []) {
        const pid = String(p.id || '');
        const cid = String(p.companyId || '');
        if (DEMO_PROJECT_IDS.has(pid) || DEMO_COMPANY_IDS.has(cid) || !validCompanyIds.has(cid)) {
          continue;
        }
        validProjects.set(pid, cid);
        await tx
          .insert(projects)
          .values({
            id: pid,
            companyId: cid,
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
          .onConflictDoNothing();
      }

      if (rawJson.sheAllocations) {
        for (const [key, tplIds] of Object.entries(rawJson.sheAllocations)) {
          const [projectId, contractorId = ''] = key.split('::');
          const cid = validProjects.get(projectId);
          if (!cid) continue;
          await tx
            .insert(sheAllocations)
            .values({
              id: key,
              projectId,
              contractorId,
              companyId: cid,
              templateIds: Array.isArray(tplIds) ? tplIds : [],
            })
            .onConflictDoNothing();
        }
      }

      // Stored files
      for (const sf of rawJson.storedFiles || []) {
        await tx
          .insert(storedFiles)
          .values({
            id: String(sf.id),
            companyId: sf.companyId ? String(sf.companyId) : null,
            originalName: String(sf.originalName || 'file'),
            mimeType: String(sf.mimeType || 'application/octet-stream'),
            size: Number(sf.size || 0),
            diskName: String(sf.diskName || ''),
            sha256: sf.sha256 ? String(sf.sha256) : null,
            deduplicatedFromId: sf.deduplicatedFromId ? String(sf.deduplicatedFromId) : null,
            uploadedAt: String(sf.uploadedAt || new Date().toISOString()),
          })
          .onConflictDoNothing();
      }

      // SHE records
      for (const r of rawJson.sheRecords || []) {
        const pid = String(r.projectId || '');
        const cid = validProjects.get(pid);
        if (!cid) continue;
        await tx
          .insert(sheRecords)
          .values({
            id: String(r.id),
            companyId: cid,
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
            reviewedBy: r.reviewedBy ? String(r.reviewedBy) : null,
            reviewedAt: r.reviewedAt ? String(r.reviewedAt) : null,
            reviewComments: Array.isArray(r.reviewComments)
              ? (r.reviewComments as Record<string, unknown>[])
              : [],
          })
          .onConflictDoNothing();
      }

      // Operational EHS logs (incidents, capas, workHoursLogs, tasks, trainingStats, activities, announcements)
      for (const inc of rawJson.incidents || []) {
        const cid = String(inc.companyId || '');
        if (!validCompanyIds.has(cid)) continue;
        await tx
          .insert(incidents)
          .values({
            id: String(inc.id),
            companyId: cid,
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
          .onConflictDoNothing();
      }

      for (const capa of rawJson.capas || []) {
        const cid = String(capa.companyId || '');
        if (!validCompanyIds.has(cid)) continue;
        await tx
          .insert(capas)
          .values({
            id: String(capa.id),
            companyId: cid,
            projectId: String(capa.projectId || ''),
            title: String(capa.title || ''),
            source: String(capa.source || ''),
            assignedTo: String(capa.assignedTo || ''),
            dueDate: String(capa.dueDate || ''),
            status: String(capa.status || 'OPEN'),
            priority: String(capa.priority || 'MEDIUM'),
            createdAt: String(capa.createdAt || ''),
          })
          .onConflictDoNothing();
      }

      for (const wh of rawJson.workHoursLogs || []) {
        const cid = String(wh.companyId || '');
        if (!validCompanyIds.has(cid)) continue;
        await tx
          .insert(workHoursLogs)
          .values({
            id: String(wh.id),
            companyId: cid,
            projectId: String(wh.projectId || ''),
            periodLabel: String(wh.periodLabel || ''),
            hoursWorked: Number(wh.hoursWorked || 0),
            headcount: Number(wh.headcount || 0),
            submittedBy: String(wh.submittedBy || ''),
            submittedAt: String(wh.submittedAt || ''),
            submittedTime: wh.submittedTime ? String(wh.submittedTime) : null,
          })
          .onConflictDoNothing();
      }

      for (const tk of rawJson.tasks || []) {
        const cid = String(tk.companyId || '');
        if (!validCompanyIds.has(cid)) continue;
        await tx
          .insert(tasks)
          .values({
            id: String(tk.id),
            companyId: cid,
            projectId: String(tk.projectId || ''),
            type: String(tk.type || 'WORK_PERMIT'),
            title: String(tk.title || ''),
            assignedTo: String(tk.assignedTo || ''),
            dueDate: String(tk.dueDate || ''),
            status: String(tk.status || 'PENDING'),
          })
          .onConflictDoNothing();
      }

      for (const tr of rawJson.trainingStats || []) {
        const cid = String(tr.companyId || '');
        if (!validCompanyIds.has(cid)) continue;
        await tx
          .insert(trainingStats)
          .values({
            id: String(tr.id),
            companyId: cid,
            projectId: String(tr.projectId || ''),
            workerName: String(tr.workerName || ''),
            courseName: String(tr.courseName || ''),
            status: String(tr.status || 'COMPLETED'),
            expiryDate: tr.expiryDate ? String(tr.expiryDate) : null,
          })
          .onConflictDoNothing();
      }

      for (const act of rawJson.activities || []) {
        const cid = String(act.companyId || '');
        if (!validCompanyIds.has(cid)) continue;
        await tx
          .insert(activities)
          .values({
            id: String(act.id),
            companyId: cid,
            projectId: String(act.projectId || ''),
            type: String(act.type || 'OBSERVATION'),
            title: String(act.title || ''),
            details: String(act.details || ''),
            recordedBy: String(act.recordedBy || ''),
            recordedAt: String(act.recordedAt || ''),
            recordedTime: act.recordedTime ? String(act.recordedTime) : null,
            scoreOrOutcome: String(act.scoreOrOutcome || ''),
          })
          .onConflictDoNothing();
      }

      const initialAnnouncements =
        Array.isArray(rawJson.announcements) && rawJson.announcements.length > 0
          ? rawJson.announcements
          : [
              {
                id: 'ann-2',
                severity: 'INFO',
                title: 'THOR_ISO ESH Compliance',
                message:
                  'SHE File - License To Operate (122 SA Construction Regulations 2014 requirements) is active.',
                category: 'System Update',
                timestampLabel: 'Active',
              },
            ];
      for (const ann of initialAnnouncements) {
        await tx
          .insert(announcements)
          .values({
            id: String(ann.id),
            companyId: ann.companyId ? String(ann.companyId) : null,
            severity: String(ann.severity || 'INFO'),
            title: String(ann.title || ''),
            message: String(ann.message || ''),
            category: String(ann.category || 'System Update'),
            timestampLabel: String(ann.timestampLabel || 'Active'),
          })
          .onConflictDoNothing();
      }

      // System settings
      const s = rawJson.settings || {};
      await tx
        .insert(systemSettings)
        .values({
          id: 'default',
          platformName: String(
            s.platformName || 'THOR_ISO ESH Compliance — SHE File & License To Operate'
          ),
          autoExpiryEnabled: s.autoExpiryEnabled !== false,
          requireAdminApprovalForContractors: s.requireAdminApprovalForContractors !== false,
          expiryWarningDays: Number(s.expiryWarningDays ?? 30),
          lastAutomatedBillingRunAt: rawJson.lastAutomatedBillingRunAt || null,
          appVersion: APP_VERSION,
          schemaVersion: SCHEMA_VERSION,
        })
        .onConflictDoNothing();

      // Deleted audit IDs
      for (const cid of rawJson.masterDeletedCompanyIds || []) {
        await tx
          .insert(deletedAuditIds)
          .values({ id: `del-c-${cid}`, entityType: 'COMPANY', entityId: String(cid) })
          .onConflictDoNothing();
      }
      for (const uid of rawJson.masterDeletedUserIds || []) {
        await tx
          .insert(deletedAuditIds)
          .values({ id: `del-u-${uid}`, entityType: 'USER', entityId: String(uid) })
          .onConflictDoNothing();
      }

      // Owner bank account
      if (rawJson.ownerBankAccount) {
        const ob = rawJson.ownerBankAccount;
        const enc =
          typeof ob.encryptedAccountNumber === 'string'
            ? encryptJsonBlob(ob.encryptedAccountNumber, options.sessionSecret)
            : ((ob.encryptedAccountNumber as Record<string, string>) ||
                encryptJsonBlob('', options.sessionSecret));
        await tx
          .insert(ownerBankAccounts)
          .values({
            id: String(ob.id || 'bank-owner'),
            accountHolderName: String(ob.accountHolderName || ''),
            bankName: String(ob.bankName || ''),
            branchCode: String(ob.branchCode || ''),
            accountType: String(ob.accountType || 'BUSINESS_CURRENT'),
            accountNumberMasked: String(ob.accountNumberMasked || ''),
            accountLast4: String(ob.accountLast4 || ''),
            encryptedAccountNumber: enc,
            swiftCode: String(ob.swiftCode || ''),
            referencePrefix: String(ob.referencePrefix || 'THOR-ISO'),
            payoutSchedule: String(ob.payoutSchedule || 'IMMEDIATE'),
            minimumPayoutAmount: Number(ob.minimumPayoutAmount ?? 0),
            autoTransferEnabled: ob.autoTransferEnabled !== false,
            verified: ob.verified !== false,
            updatedAt: String(ob.updatedAt || new Date().toISOString()),
          })
          .onConflictDoNothing();
      }

      // Migrate subscriberBillingProfiles -> customers + subscriptions
      const subIdByCompany = new Map<string, string>();
      const profiles = rawJson.subscriberBillingProfiles || {};
      for (const c of legacyCompanies) {
        const cid = String(c.id);
        if (cid === 'comp-master') continue;
        const bp = profiles[cid];
        const custId = `cust-${cid}`;
        const subId = `sub-${cid}`;
        subIdByCompany.set(cid, subId);

        const adminUser = legacyUsers.find(
          (u) => String(u.companyId) === cid && String(u.role) === 'ADMIN'
        );

        await tx
          .insert(customers)
          .values({
            id: custId,
            companyId: cid,
            primaryUserId: adminUser ? String(adminUser.id) : null,
            customerType: 'COMPANY',
            legalName: String(c.name || ''),
            billingEmail: String(bp?.billingEmail || adminUser?.email || ''),
            registrationNumber: c.registrationNumber ? String(c.registrationNumber) : null,
            paymentMethodType: String(bp?.paymentMethodType || 'EFT_MANDATE'),
            holderName: String(bp?.holderName || c.name || ''),
            brandOrBank: String(bp?.brandOrBank || bp?.bankName || ''),
            bankName: bp?.bankName ? String(bp.bankName) : null,
            branchCode: bp?.branchCode ? String(bp.branchCode) : null,
            accountType: bp?.accountType ? String(bp.accountType) : null,
            accountNumberMasked: bp?.accountNumberMasked ? String(bp.accountNumberMasked) : null,
            encryptedBankAccount:
              typeof bp?.encryptedAccountNumber === 'string'
                ? { compact: bp.encryptedAccountNumber }
                : null,
            last4: String(bp?.last4 || ''),
            billingDayOfMonth: Number(bp?.billingDayOfMonth ?? 1),
            mandateReference: String(bp?.mandateReference || ''),
            legalConsent: (bp?.legalConsent as Record<string, unknown>) || null,
          })
          .onConflictDoNothing();

        const planId = String(c.subscriptionPlan || 'BASIC');
        await tx
          .insert(subscriptions)
          .values({
            id: subId,
            companyId: cid,
            customerId: custId,
            planId,
            billingInterval: 'MONTHLY',
            status: String(c.billingStatus || 'PENDING_PAYMENT'),
            autoBillingEnabled: bp ? Boolean(bp.autoBillingEnabled) : true,
            gatewayProvider: String(bp?.gatewayProvider || 'MANUAL_EFT') === 'PAYFAST'
              ? 'PAYFAST'
              : 'MANUAL_EFT',
            encryptedGatewayToken:
              typeof bp?.encryptedGatewayAuthCode === 'string'
                ? { compact: bp.encryptedGatewayAuthCode }
                : null,
            nextBillingDate: bp?.nextBillingDate ? String(bp.nextBillingDate) : null,
            lastBilledAt: bp?.lastBilledAt ? String(bp.lastBilledAt) : null,
            trialStartedAt: c.trialStartedAt ? String(c.trialStartedAt) : null,
            trialEndsAt: c.trialEndsAt ? String(c.trialEndsAt) : null,
            cancelAtPeriodEnd: false,
            cancellationReason: c.suspensionReason ? String(c.suspensionReason) : null,
          })
          .onConflictDoNothing();

        await tx
          .insert(subscriptionHistory)
          .values({
            id: `hist-mig-${cid}`,
            companyId: cid,
            subscriptionId: subId,
            eventType: 'MIGRATED_FROM_JSON',
            toPlanId: planId,
            toStatus: String(c.billingStatus || 'PENDING_PAYMENT'),
            note: 'Migrated existing subscriber record safely from db.json to Cloud SQL PostgreSQL.',
            metadata: { migratedFromFile },
          })
          .onConflictDoNothing();
      }

      // Migrate legacy billingTransactions -> invoices + paymentTransactions + ledgerEntries
      for (const rawTx of rawJson.billingTransactions || []) {
        const cid = String(rawTx.companyId || '');
        if (!validCompanyIds.has(cid)) continue;
        const txId = String(rawTx.id);
        const subId = subIdByCompany.get(cid);
        const invNumber = String(rawTx.invoiceNumber || `INV-${txId}`);
        const invId = `inv-${txId}`;
        const amountCents = Math.round(Number(rawTx.amount || 0) * 100);
        const vat = calculateVatBreakdownCents(amountCents);
        const status = String(rawTx.status || 'PENDING_VERIFICATION');

        if (subId) {
          await tx
            .insert(invoices)
            .values({
              id: invId,
              invoiceNumber: invNumber,
              companyId: cid,
              subscriptionId: subId,
              planId: String(rawTx.planId || 'BASIC'),
              planName: String(rawTx.planName || 'Basic Package'),
              billingInterval: 'MONTHLY',
              periodStart: String(rawTx.billingDate || ''),
              periodEnd: String(rawTx.billingDate || ''),
              periodLabel: String(rawTx.periodLabel || ''),
              subtotalCents: vat.subtotalCents,
              vatRatePercent: vat.vatRatePercent,
              vatCents: vat.vatCents,
              totalCents: vat.totalCents,
              currency: 'ZAR',
              status: status === 'PAID' || status === 'TRIAL_CONVERTED' ? 'PAID' : status === 'FAILED' ? 'FAILED' : 'OPEN',
              dueDate: String(rawTx.billingDate || ''),
              paidAt: status === 'PAID' ? new Date() : null,
              lineItems: [
                {
                  description: `${String(rawTx.planName || 'Subscription')} (${String(rawTx.periodLabel || '')})`,
                  amountCents: vat.totalCents,
                },
              ],
            })
            .onConflictDoNothing();
        }

        await tx
          .insert(paymentTransactions)
          .values({
            id: txId,
            invoiceId: subId ? invId : null,
            invoiceNumber: invNumber,
            companyId: cid,
            companyName: String(rawTx.companyName || ''),
            subscriptionId: subId || null,
            planId: String(rawTx.planId || 'BASIC'),
            planName: String(rawTx.planName || 'Basic Package'),
            billingInterval: 'MONTHLY',
            purpose: 'SUBSCRIPTION_CYCLE',
            amountCents,
            currency: 'ZAR',
            billingDate: String(rawTx.billingDate || ''),
            periodLabel: String(rawTx.periodLabel || ''),
            status,
            paymentMethodSummary: String(rawTx.paymentMethodSummary || 'Manual EFT'),
            paymentReference: rawTx.paymentReference ? String(rawTx.paymentReference) : null,
            gatewayProvider: String(rawTx.gatewayProvider || 'MANUAL_EFT'),
            gatewayTransactionId: rawTx.gatewayTransactionId ? String(rawTx.gatewayTransactionId) : null,
            eftProofReference: rawTx.eftProofReference ? String(rawTx.eftProofReference) : null,
            verifiedByMasterAt: rawTx.verifiedByMasterAt ? String(rawTx.verifiedByMasterAt) : null,
            reason: rawTx.reason ? String(rawTx.reason) : null,
            payoutTransferId: rawTx.payoutTransferId ? String(rawTx.payoutTransferId) : null,
            metadata: { migratedFromJson: true },
            createdAt: String(rawTx.createdAt || new Date().toISOString()),
          })
          .onConflictDoNothing();

        if ((status === 'PAID' || status === 'TRIAL_CONVERTED') && amountCents > 0) {
          const grp = `grp-mig-${txId}`;
          await tx
            .insert(ledgerEntries)
            .values([
              {
                id: `led-mig-d-${txId}`,
                entryGroupId: grp,
                companyId: cid,
                paymentTransactionId: txId,
                invoiceId: subId ? invId : null,
                entryType: 'SUBSCRIPTION_CHARGE',
                accountCode: 'CASH_CLEARING',
                direction: 'DEBIT',
                amountCents: vat.totalCents,
                currency: 'ZAR',
                description: `Migrated subscription settlement (${invNumber})`,
              },
              {
                id: `led-mig-r-${txId}`,
                entryGroupId: grp,
                companyId: cid,
                paymentTransactionId: txId,
                invoiceId: subId ? invId : null,
                entryType: 'SUBSCRIPTION_CHARGE',
                accountCode: 'PLATFORM_REVENUE',
                direction: 'CREDIT',
                amountCents: vat.subtotalCents,
                currency: 'ZAR',
                description: `Subscription net revenue (${invNumber})`,
              },
              {
                id: `led-mig-v-${txId}`,
                entryGroupId: grp,
                companyId: cid,
                paymentTransactionId: txId,
                invoiceId: subId ? invId : null,
                entryType: 'VAT_LIABILITY',
                accountCode: 'VAT_OUTPUT_15',
                direction: 'CREDIT',
                amountCents: vat.vatCents,
                currency: 'ZAR',
                description: `SA Output VAT 15% (${invNumber})`,
              },
            ])
            .onConflictDoNothing();
        }
      }

      // Payout transfers
      for (const pt of rawJson.payoutTransfers || []) {
        await tx
          .insert(payoutTransfers)
          .values({
            id: String(pt.id),
            reference: String(pt.reference || ''),
            amountCents: Math.round(Number(pt.amount || 0) * 100),
            currency: 'ZAR',
            companyId: String(pt.companyId || ''),
            companyName: String(pt.companyName || ''),
            billingTransactionId: String(pt.billingTransactionId || ''),
            destinationBankName: String(pt.destinationBankName || ''),
            destinationAccountMasked: String(pt.destinationAccountMasked || ''),
            status: String(pt.status || 'SCHEDULED'),
            initiatedAt: String(pt.initiatedAt || ''),
            settledAt: pt.settledAt ? String(pt.settledAt) : null,
          })
          .onConflictDoNothing();
      }

      // Record completion in schema_migrations_log
      await tx
        .insert(schemaMigrationsLog)
        .values({
          id: `mig-${crypto.randomUUID().slice(0, 8)}`,
          migrationName: MIGRATION_KEY,
          checksum: sourceChecksum,
        })
        .onConflictDoNothing();
    });

    await ensureFinancialImmutabilityAndTenantRls();

    const compCount = await db.select({ cnt: sql<number>`count(*)::int` }).from(companies);
    const userCount = await db.select({ cnt: sql<number>`count(*)::int` }).from(users);
    const tplCount = await db.select({ cnt: sql<number>`count(*)::int` }).from(sheTemplates);

    return {
      migratedFromFile,
      alreadyMigrated: false,
      summaryCounts: {
        companies: compCount[0]?.cnt ?? 0,
        users: userCount[0]?.cnt ?? 0,
        templates: tplCount[0]?.cnt ?? 0,
      },
    };
  });
}

async function seedMissingSubscriptionPlans(): Promise<void> {
  for (const plan of Object.values(DEFAULT_COMMERCIAL_PLANS)) {
    await db
      .insert(subscriptionPlans)
      .values({
        id: plan.id,
        name: plan.name,
        planScope: plan.planScope || 'COMPANY',
        siteRangeLabel: plan.siteRangeLabel,
        maxSites: plan.maxSites,
        monthlyPriceCents: Math.round(plan.monthlyPrice * 100),
        annualPriceCents: Math.round((plan.annualPrice ?? plan.monthlyPrice * 10) * 100),
        currency: 'ZAR',
        description: plan.description,
        features: plan.features,
        isActive: true,
      })
      .onConflictDoNothing();
  }
}
