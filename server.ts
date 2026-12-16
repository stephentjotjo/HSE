import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import QRCode from 'qrcode';
import { eq, sql } from 'drizzle-orm';
import { db, closeDbPool, DatabaseServiceError, withTenantTransaction } from './src/db/index.ts';
import { customers, invoices, subscriptions } from './src/db/schema.ts';
import { bootstrapPostgresAndMigrateFromJson } from './src/db/migrateFromJson.ts';
import * as repo from './src/db/repository.ts';
import type { ServerStoredFile, ServerUserRecord } from './src/db/repository.ts';
import { adminAuth } from './src/lib/firebase-admin.ts';
import * as billingEngine from './server/billing/engine.ts';
import { getPayfastConfig } from './server/billing/payfast.ts';
import { getPlanAmountCents } from './server/billing/plans.ts';
import * as authStore from './server/authStore.ts';
import {
  assertProductionSecuritySecrets,
  constantTimeEquals,
  decryptStringCompact,
  encryptStringCompact,
  hashPassword,
  inspectEncryptedPayloadStatus,
  maskAccountNumber,
  resolvePersistentSessionSecret,
  verifyPassword,
} from './server/crypto.ts';
import {
  DEFAULT_SHE_REQUIREMENTS,
} from './src/data/sheRequirements.ts';
import {
  SA_LEGAL_CLAUSES,
  SA_LEGAL_EFFECTIVE_DATE,
  SA_LEGAL_TERMS_VERSION,
} from './src/data/southAfricaLegalTerms.ts';
import {
  validateEftReference,
  validateSouthAfricanBankAccount,
} from './src/lib/cardValidation.ts';
import {
  APP_VERSION,
  SCHEMA_VERSION,
  VERSION_HISTORY,
} from './server/version.ts';
import {
  atomicWriteTextSync,
  buildPortableBackupEnvelope,
  getDiskStorageMetrics,
  storeUploadedFileSafely,
  validatePortableBackupEnvelope,
} from './server/storageEngine.ts';
import {
  buildDigitalIpAttestation,
  formatIpCertificateText,
} from './server/ipProtection.ts';
import { IP_RIGHTS_METADATA } from './src/data/intellectualPropertyNotice.ts';
import type {
  AnnouncementAlert,
  BankAccountType,
  BillingInterval,
  CapaRecord,
  Company,
  DashboardSummary,
  IncidentCategory,
  IncidentRecord,
  LegalConsentRecord,
  MergedSheItem,
  PaymentMandateType,
  PayoutSchedule,
  Project,
  SafetyActivityLog,
  SheComplianceRecord,
  SheItemStatus,
  SheRequirementTemplate,
  SheReviewAction,
  SheReviewComment,
  SubscriptionPlanId,
  SubscriptionPlanInfo,
  TaskItem,
  UserAccount,
  UserRole,
  WorkHoursLog,
} from './src/types/she.ts';

dotenv.config();

const secretValidation = assertProductionSecuritySecrets();
if (secretValidation.warnings.length > 0 && process.env.NODE_ENV !== 'test') {
  for (const w of secretValidation.warnings) {
    console.warn(`[Security Config] ${w}`);
  }
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.resolve(__dirname, 'data');
const UPLOADS_DIR = path.resolve(DATA_DIR, 'uploads');
const BACKUPS_DIR = path.resolve(DATA_DIR, 'backups');
const DB_FILE = path.resolve(DATA_DIR, 'db.json');

const PORT = Number(process.env.PORT || 3000);
const SESSION_SECRET = resolvePersistentSessionSecret(DATA_DIR);
const MASTER_OWNER_EMAIL = (process.env.MASTER_OWNER_EMAIL || 'stephentjotjo@gmail.com')
  .trim()
  .toLowerCase();

interface AuthedRequest extends Request {
  authUser?: ServerUserRecord;
  authTokenJti?: string;
  authTokenExp?: number;
}

const TOKEN_TTL_MS = 1000 * 60 * 60 * 12;
const CHALLENGE_TTL_MS = 1000 * 60 * 5;

setInterval(() => {
  void authStore.pruneExpiredAuthState().catch((err) => {
    console.warn('[AuthStore] Non-fatal pruning warning:', err);
  });
}, 5 * 60_000).unref();

function asyncHandler(
  fn: (req: AuthedRequest, res: Response, next: NextFunction) => Promise<void> | void
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req as AuthedRequest, res, next)).catch(next);
  };
}

function getClientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function resolveRequestOrigin(req: Request): string {
  const configured = (process.env.APP_URL || '').trim().replace(/\/$/, '');
  if (/^https?:\/\//i.test(configured)) return configured;
  const host = String(req.get('host') || '').trim();
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http')
    .split(',')[0]
    .trim();
  if (host) {
    return `${proto === 'https' ? 'https' : 'http'}://${host}`;
  }
  return `http://127.0.0.1:${PORT}`;
}

function isMasterOwner(user: { email?: string; role?: UserRole } | undefined | null): boolean {
  if (!user) return false;
  return (user.email || '').trim().toLowerCase() === MASTER_OWNER_EMAIL && user.role === 'MASTER';
}

function verifyUserLoginPassword(user: ServerUserRecord, candidatePassword: string): boolean {
  if (
    user.email.trim().toLowerCase() === MASTER_OWNER_EMAIL &&
    process.env.MASTER_OWNER_PASSWORD &&
    constantTimeEquals(candidatePassword, process.env.MASTER_OWNER_PASSWORD)
  ) {
    return true;
  }
  if (!user.passwordHash) return false;
  return verifyPassword(candidatePassword, user.passwordHash);
}

function validateStrongPassword(pw: string): string | null {
  if (pw.length < 8) return 'Password must be at least 8 characters long';
  if (!/[A-Z]/.test(pw)) return 'Password must contain at least one uppercase letter';
  if (!/[a-z]/.test(pw)) return 'Password must contain at least one lowercase letter';
  if (!/[0-9]/.test(pw)) return 'Password must contain at least one number';
  return null;
}

function signToken(user: ServerUserRecord): string {
  const now = Date.now();
  const payload = Buffer.from(
    JSON.stringify({
      purpose: 'session',
      uid: user.id,
      role: user.role,
      cid: user.companyId,
      tv: user.tokenVersion ?? 1,
      jti: crypto.randomUUID(),
      iat: now,
      exp: now + TOKEN_TTL_MS,
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

async function verifyTokenDetailed(
  token: string
): Promise<{ uid: string; tv: number; jti: string; exp: number } | null> {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      purpose?: string;
      uid?: string;
      tv?: number;
      jti?: string;
      exp?: number;
    };
    if (
      parsed.purpose !== 'session' ||
      !parsed.uid ||
      !parsed.jti ||
      !parsed.exp ||
      Date.now() > parsed.exp
    ) {
      return null;
    }
    if (await authStore.isTokenRevoked(parsed.jti)) {
      return null;
    }
    return {
      uid: parsed.uid,
      tv: parsed.tv ?? 1,
      jti: parsed.jti,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

function signTwoFactorChallenge(userId: string): string {
  const now = Date.now();
  const payload = Buffer.from(
    JSON.stringify({
      purpose: '2fa-challenge',
      uid: userId,
      jti: crypto.randomUUID(),
      iat: now,
      exp: now + CHALLENGE_TTL_MS,
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

async function verifyTwoFactorChallenge(
  token: string
): Promise<{ uid: string; jti: string; exp: number } | null> {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      purpose?: string;
      uid?: string;
      jti?: string;
      exp?: number;
    };
    if (
      parsed.purpose !== '2fa-challenge' ||
      !parsed.uid ||
      !parsed.jti ||
      !parsed.exp ||
      Date.now() > parsed.exp ||
      (await authStore.isTwoFactorChallengeConsumed(parsed.jti))
    ) {
      return null;
    }
    return { uid: parsed.uid, jti: parsed.jti, exp: parsed.exp };
  } catch {
    return null;
  }
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function generateBase32Secret(byteLength = 20): string {
  const buf = crypto.randomBytes(byteLength);
  let bits = 0;
  let value = 0;
  let output = '';
  for (let i = 0; i < buf.length; i++) {
    value = (value << 8) | buf[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32Decode(base32: string): Buffer {
  const clean = base32.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function computeTotpAtStep(secretBase32: string, stepCounter: number): string {
  const key = base32Decode(secretBase32);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(stepCounter), 0);
  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binCode =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binCode % 1_000_000).padStart(6, '0');
}

function verifyTotpCode(secretBase32: string, rawCode: string): boolean {
  const clean = rawCode.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) return false;
  const currentStep = Math.floor(Date.now() / 1000 / 30);
  const candidateBuf = Buffer.from(clean, 'utf8');
  for (const offset of [-1, 0, 1]) {
    const expected = computeTotpAtStep(secretBase32, currentStep + offset);
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (
      expectedBuf.length === candidateBuf.length &&
      crypto.timingSafeEqual(expectedBuf, candidateBuf)
    ) {
      return true;
    }
  }
  return false;
}

function normalizeBackupCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function generateBackupCodes(count = 8): string[] {
  const charset = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    let raw = '';
    const bytes = crypto.randomBytes(8);
    for (let j = 0; j < 8; j++) {
      raw += charset[bytes[j] % charset.length];
    }
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}`);
  }
  return codes;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function evaluateEffectiveStatus(
  record: Pick<SheComplianceRecord, 'status' | 'expiryDate'>,
  autoExpiryEnabled: boolean
): SheItemStatus {
  if (
    autoExpiryEnabled &&
    record.status === 'COMPLETE' &&
    record.expiryDate &&
    record.expiryDate < todayIso()
  ) {
    return 'EXPIRED';
  }
  return record.status;
}

function isExpiringSoon(expiryDate: string | null | undefined, daysWindow = 30): boolean {
  if (!expiryDate) return false;
  const today = todayIso();
  const limit = addDaysIso(daysWindow);
  return expiryDate >= today && expiryDate <= limit;
}

function isSubscriberBillingUser(user: ServerUserRecord): boolean {
  if (isMasterOwner(user)) return true;
  if (user.role === 'ADMIN') return true;
  return user.role === 'CONTRACTOR' && user.contractorAccessMode === 'INDEPENDENT_PAID';
}

function sanitizeUser(u: ServerUserRecord): UserAccount {
  return {
    ...repo.sanitizeUserForClient(u),
    passwordClaimed:
      u.role === 'MASTER'
        ? Boolean(u.passwordClaimed || process.env.MASTER_OWNER_PASSWORD)
        : true,
  };
}

function buildSuspendedAccountMessage(user: ServerUserRecord, company?: Company | null): string {
  if (company?.billingStatus === 'PENDING_PAYMENT') {
    return `Payment verification is pending for ${company.name}. Portal access remains locked until PayFast confirms settlement or the Master Owner confirms your EFT deposit.`;
  }
  if (company?.billingStatus === 'PAST_DUE') {
    return `Subscription for ${company.name} is past due and outside its 7-day grace window.`;
  }
  if (
    company?.billingStatus === 'CANCELLED' ||
    company?.billingStatus === 'SUSPENDED' ||
    company?.autoSuspendedForNonPayment ||
    user.autoSuspendedForNonPayment
  ) {
    return (
      company?.suspensionReason ||
      user.suspendedReason ||
      'Account automatically suspended because the subscription expired or was canceled. Records remain safely retained until reactivated.'
    );
  }
  if (company && company.status === 'SUSPENDED') {
    return company.suspensionReason || 'Company suspended. Contact System Master Owner.';
  }
  return user.suspendedReason || 'Account suspended. Contact your Administrator or System Master Owner.';
}

async function verifyFirebaseIdToken(idToken: string): Promise<{
  localId?: string;
  email?: string;
  emailVerified?: boolean;
  displayName?: string;
} | null> {
  if (!idToken) return null;
  try {
    const decoded = await adminAuth.verifyIdToken(idToken, true);
    if (decoded.email && decoded.email_verified) {
      return {
        localId: decoded.uid,
        email: decoded.email,
        emailVerified: Boolean(decoded.email_verified),
        displayName: typeof decoded.name === 'string' ? decoded.name : undefined,
      };
    }
  } catch {
    // Fall back to Firebase Identity Toolkit lookup when local ADC is unavailable
  }

  let apiKey = String(
    process.env.FIREBASE_API_KEY || process.env.VITE_FIREBASE_API_KEY || ''
  ).trim();
  if (!apiKey) {
    try {
      const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
      if (fs.existsSync(cfgPath)) {
        const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { apiKey?: string };
        apiKey = String(parsed.apiKey || '');
      }
    } catch {
      apiKey = '';
    }
  }
  if (!apiKey) return null;

  const verifyRes = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
      signal: AbortSignal.timeout(10_000),
    }
  );
  if (!verifyRes.ok) return null;
  const verifyData = (await verifyRes.json()) as {
    users?: { localId?: string; email?: string; emailVerified?: boolean; displayName?: string }[];
  };
  const fbUser = verifyData.users?.[0];
  if (!fbUser || !fbUser.email || !fbUser.emailVerified) return null;
  return fbUser;
}

function getVisibleProjectIds(
  user: ServerUserRecord,
  allProjects: Project[],
  includeInactive = false
): string[] {
  const pool = includeInactive
    ? allProjects
    : allProjects.filter((p) => p.status !== 'INACTIVE');
  if (user.role === 'MASTER') {
    return pool.map((p) => p.id);
  }
  if (user.role === 'ADMIN') {
    return pool.filter((p) => p.companyId === user.companyId).map((p) => p.id);
  }
  return pool
    .filter(
      (p) =>
        p.assignedContractorIds.includes(user.id) ||
        user.assignedProjectIds.includes(p.id)
    )
    .map((p) => p.id);
}

async function mergeProjectSheItemsAsync(params: {
  projectId: string;
  contractorId: string;
  templates: SheRequirementTemplate[];
  autoExpiryEnabled: boolean;
  project?: Project | null;
  records?: SheComplianceRecord[];
  allocatedIds?: string[];
}): Promise<MergedSheItem[]> {
  const { projectId, contractorId, templates, autoExpiryEnabled } = params;
  const allocatedIds =
    params.allocatedIds ?? (await repo.getAllocationTemplateIds(projectId, contractorId));
  if (!allocatedIds || allocatedIds.length === 0) return [];
  const allocatedSet = new Set(allocatedIds);
  const project = params.project ?? (await repo.getProjectById(projectId));
  const records =
    params.records ?? (await repo.listSheRecords({ projectIds: [projectId] }));

  return templates
    .filter((tpl) => allocatedSet.has(tpl.id))
    .map((tpl) => {
      let rec = records.find(
        (r) =>
          r.projectId === projectId &&
          r.contractorId === contractorId &&
          r.templateId === tpl.id
      );
      if (!rec && project?.assignedContractorIds[0] === contractorId) {
        rec = records.find((r) => r.projectId === projectId && r.templateId === tpl.id);
      }
      const virtualRec: SheComplianceRecord = rec ?? {
        id: `rec-${projectId}-${contractorId}-${tpl.id}`,
        projectId,
        contractorId,
        templateId: tpl.id,
        status: 'MISSING',
        expiryDate: null,
        fileName: null,
        fileMime: null,
        fileSize: null,
        storedFileId: null,
        uploadedBy: null,
        uploadedByName: null,
        uploadedAt: null,
        approvedBy: null,
        approvedAt: null,
        rejectionReason: null,
        notes: null,
        reviewedBy: null,
        reviewedAt: null,
        reviewComments: [],
      };
      const effectiveStatus = evaluateEffectiveStatus(virtualRec, autoExpiryEnabled);
      return {
        ...tpl,
        recordId: virtualRec.id,
        projectId: virtualRec.projectId,
        contractorId: virtualRec.contractorId,
        status: virtualRec.status,
        effectiveStatus,
        expiryDate: virtualRec.expiryDate,
        fileName: virtualRec.fileName,
        fileMime: virtualRec.fileMime || null,
        fileSize: virtualRec.fileSize,
        storedFileId: virtualRec.storedFileId,
        uploadedByName: virtualRec.uploadedByName,
        uploadedAt: virtualRec.uploadedAt,
        approvedBy: virtualRec.approvedBy,
        approvedAt: virtualRec.approvedAt,
        rejectionReason: virtualRec.rejectionReason,
        notes: virtualRec.notes,
        reviewedBy: virtualRec.reviewedBy || null,
        reviewedAt: virtualRec.reviewedAt || null,
        reviewComments: Array.isArray(virtualRec.reviewComments)
          ? virtualRec.reviewComments
          : [],
      };
    });
}

async function computeSheSummaryForProjectsAsync(params: {
  projectIds: string[];
  contractorId?: string;
  projectsList?: Project[];
  templates?: SheRequirementTemplate[];
  autoExpiryEnabled?: boolean;
  expiryWarningDays?: number;
}) {
  if (params.projectIds.length === 0) {
    return {
      totalRequired: 0,
      completeCount: 0,
      missingCount: 0,
      expiredCount: 0,
      pendingApprovalCount: 0,
      compliancePercent: 0,
      criticalTotal: 0,
      criticalComplete: 0,
      licenseToOperate: 'DENIED' as const,
      expiringSoonCount: 0,
    };
  }

  const [projectsList, templates, settings] = await Promise.all([
    params.projectsList ?? repo.listProjects(),
    params.templates ?? repo.listTemplates(),
    params.autoExpiryEnabled !== undefined && params.expiryWarningDays !== undefined
      ? Promise.resolve({
          autoExpiryEnabled: params.autoExpiryEnabled,
          expiryWarningDays: params.expiryWarningDays,
        })
      : repo.getSystemSettings(),
  ]);

  const allItemsArrays = await Promise.all(
    params.projectIds.map(async (pid) => {
      const proj = projectsList.find((p) => p.id === pid) || null;
      const projRecords = await repo.listSheRecords({ projectIds: [pid] });
      if (params.contractorId) {
        return mergeProjectSheItemsAsync({
          projectId: pid,
          contractorId: params.contractorId,
          templates,
          autoExpiryEnabled: settings.autoExpiryEnabled,
          project: proj,
          records: projRecords,
        });
      }
      const contractors = proj?.assignedContractorIds || [];
      if (contractors.length === 0) return [] as MergedSheItem[];
      const perContractor = await Promise.all(
        contractors.map((cid) =>
          mergeProjectSheItemsAsync({
            projectId: pid,
            contractorId: cid,
            templates,
            autoExpiryEnabled: settings.autoExpiryEnabled,
            project: proj,
            records: projRecords,
          })
        )
      );
      return perContractor.flat();
    })
  );

  const allItems = allItemsArrays.flat();
  if (allItems.length === 0) {
    return {
      totalRequired: 0,
      completeCount: 0,
      missingCount: 0,
      expiredCount: 0,
      pendingApprovalCount: 0,
      compliancePercent: 0,
      criticalTotal: 0,
      criticalComplete: 0,
      licenseToOperate: 'DENIED' as const,
      expiringSoonCount: 0,
    };
  }

  const requiredItems = allItems.filter((i) => i.required);
  const completeRequired = requiredItems.filter(
    (i) => i.effectiveStatus === 'COMPLETE'
  ).length;
  const missingCount = allItems.filter((i) => i.effectiveStatus === 'MISSING').length;
  const expiredCount = allItems.filter((i) => i.effectiveStatus === 'EXPIRED').length;
  const pendingApprovalCount = allItems.filter(
    (i) => i.effectiveStatus === 'PENDING_APPROVAL'
  ).length;
  const criticalItems = allItems.filter((i) => i.critical);
  const criticalComplete = criticalItems.filter(
    (i) => i.effectiveStatus === 'COMPLETE'
  ).length;
  const expiringSoonCount = allItems.filter((i) =>
    isExpiringSoon(i.expiryDate, settings.expiryWarningDays)
  ).length;

  const compliancePercent =
    requiredItems.length > 0
      ? Math.round((completeRequired / requiredItems.length) * 1000) / 10
      : 0;
  const licenseToOperate: 'APPROVED' | 'DENIED' =
    criticalItems.length > 0 && criticalComplete === criticalItems.length
      ? 'APPROVED'
      : 'DENIED';

  return {
    totalRequired: requiredItems.length,
    completeCount: completeRequired,
    missingCount,
    expiredCount,
    pendingApprovalCount,
    compliancePercent,
    criticalTotal: criticalItems.length,
    criticalComplete,
    licenseToOperate,
    expiringSoonCount,
  };
}

interface SseClient {
  id: string;
  res: Response;
  userId: string;
  role: UserRole;
  companyId: string;
}

const sseClients = new Set<SseClient>();

function emitRealtimeUpdate(eventType: string, companyId?: string) {
  const payload = JSON.stringify({
    type: eventType,
    companyId: companyId || null,
    timestamp: new Date().toISOString(),
  });
  for (const client of sseClients) {
    if (!companyId || client.role === 'MASTER' || client.companyId === companyId) {
      try {
        client.res.write(`event: kpi-update\ndata: ${payload}\n\n`);
      } catch {
        sseClients.delete(client);
      }
    }
  }
}

async function getBillingProfileAndSubForCompany(companyId: string, company: Company) {
  const { cust, sub } = await withTenantTransaction(
    companyId,
    'getBillingProfileAndSubForCompany',
    async (tx) => {
      const [custRows, subRows] = await Promise.all([
        tx.select().from(customers).where(eq(customers.companyId, companyId)),
        tx.select().from(subscriptions).where(eq(subscriptions.companyId, companyId)),
      ]);
      return {
        cust: custRows[0] ?? null,
        sub: subRows[0] ?? null,
      };
    }
  );
  const billingProfile = repo.mapCustomerAndSubToBillingProfile(cust, sub, company);
  if (billingProfile && cust?.encryptedBankAccount) {
    const keyStatus = inspectEncryptedPayloadStatus(cust.encryptedBankAccount, SESSION_SECRET);
    if (keyStatus.present && !keyStatus.decryptable) {
      billingProfile.bankReverificationRequired = true;
    }
  }
  return {
    cust,
    sub,
    billingProfile,
  };
}

async function enforceCompanySubscriptionBeforeAccess(companyId: string): Promise<void> {
  if (!companyId || companyId === 'comp-master') return;
  const company = await repo.getCompanyById(companyId);
  if (!company) return;
  if (company.billingStatus === 'TRIAL' && company.trialEndsAt && company.trialEndsAt < todayIso()) {
    await billingEngine.runScheduledRenewalsAndDunningWorkflow({
      targetCompanyId: companyId,
      sessionSecret: SESSION_SECRET,
    });
  } else if (company.billingStatus === 'PAST_DUE') {
    const subRows = await withTenantTransaction(companyId, 'checkGracePeriodSub', (tx) =>
      tx.select().from(subscriptions).where(eq(subscriptions.companyId, companyId))
    );
    const sub = subRows[0];
    if (sub?.gracePeriodEndsAt && sub.gracePeriodEndsAt.getTime() <= Date.now()) {
      await billingEngine.runScheduledRenewalsAndDunningWorkflow({
        targetCompanyId: companyId,
        sessionSecret: SESSION_SECRET,
      });
    }
  }
}

const requireAuth = asyncHandler(async (req, res, next) => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const verified = await verifyTokenDetailed(token);
  if (!verified) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  const user = await repo.getUserById(verified.uid);
  if (!user || (user.tokenVersion ?? 1) !== verified.tv) {
    res.status(401).json({ error: 'Session expired or revoked. Please sign in again.' });
    return;
  }
  if (!isMasterOwner(user)) {
    await enforceCompanySubscriptionBeforeAccess(user.companyId);
  }
  const refreshedUser = (await repo.getUserById(user.id)) || user;
  const company = await repo.getCompanyById(refreshedUser.companyId);
  if (refreshedUser.status === 'SUSPENDED') {
    res.status(403).json({ error: buildSuspendedAccountMessage(refreshedUser, company) });
    return;
  }
  if (company && company.status === 'SUSPENDED' && !isMasterOwner(refreshedUser)) {
    res.status(403).json({ error: buildSuspendedAccountMessage(refreshedUser, company) });
    return;
  }
  if (refreshedUser.role === 'MASTER' && !isMasterOwner(refreshedUser)) {
    res.status(403).json({ error: 'Access Denied: unauthorized Master account.' });
    return;
  }
  req.authUser = refreshedUser;
  req.authTokenJti = verified.jti;
  req.authTokenExp = verified.exp;
  next();
});

function requireMasterOwner(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!isMasterOwner(req.authUser)) {
    res
      .status(403)
      .json({ error: 'Access Denied: Master Owner access is restricted to the platform owner.' });
    return;
  }
  next();
}

function requireRoles(...roles: UserRole[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.authUser || !roles.includes(req.authUser.role)) {
      res.status(403).json({ error: 'Access Denied' });
      return;
    }
    if (req.authUser.role === 'MASTER' && !isMasterOwner(req.authUser)) {
      res.status(403).json({ error: 'Access Denied' });
      return;
    }
    next();
  };
}

function requireBillingSubscriber(req: AuthedRequest, res: Response, next: NextFunction) {
  const user = req.authUser;
  if (!user || !isSubscriberBillingUser(user)) {
    res.status(403).json({
      error:
        'Company-invited Registered Users receive free access and do not manage billing. Company Administrators or Independent Contractor Pro accounts manage billing.',
    });
    return;
  }
  next();
}

let bootstrapReady = false;
let bootstrapError: string | null = null;
let bootstrapPromise: Promise<void> | null = null;

function ensureBootstrapStarted(): Promise<void> {
  if (bootstrapPromise) return bootstrapPromise;
  bootstrapPromise = (async () => {
    const maxAttempts = 5;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const migRes = await bootstrapPostgresAndMigrateFromJson({
          dbFile: DB_FILE,
          backupsDir: BACKUPS_DIR,
          masterOwnerEmail: MASTER_OWNER_EMAIL,
          sessionSecret: SESSION_SECRET,
        });
        bootstrapReady = true;
        bootstrapError = null;
        console.log(
          `[CloudSQL] Ready (migratedFromFile=${migRes.migratedFromFile}, companies=${migRes.summaryCounts.companies}, users=${migRes.summaryCounts.users}, templates=${migRes.summaryCounts.templates})`
        );
        return;
      } catch (err) {
        bootstrapError = err instanceof Error ? err.message : String(err);
        console.error(`[CloudSQL] Bootstrap attempt ${attempt}/${maxAttempts} failed:`, err);
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, Math.min(3000, attempt * 750)));
        } else {
          throw err;
        }
      }
    }
  })();
  return bootstrapPromise;
}

export async function buildApp(options?: { skipBootstrap?: boolean; deferBootstrap?: boolean }) {
  if (!options?.skipBootstrap) {
    const boot = ensureBootstrapStarted();
    if (!options?.deferBootstrap) {
      await boot;
    }
  } else {
    bootstrapReady = true;
  }

  try {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  } catch (err) {
    console.warn('[Storage] Directory creation warning:', err);
  }

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  if (!options?.skipBootstrap && options?.deferBootstrap) {
    app.use('/api', (req, res, next) => {
      if (req.path === '/health' || req.path.startsWith('/legal/')) {
        next();
        return;
      }
      ensureBootstrapStarted()
        .then(() => next())
        .catch(() => {
          if (!res.headersSent) {
            res.status(503).json({
              error: 'Database service initializing or temporarily unavailable. Please retry shortly.',
            });
          }
        });
    });
  }

  // PayFast ITN webhook MUST be mounted BEFORE express.json() so raw form body & field ordering stay intact
  app.post(
    '/api/billing/webhooks/payfast',
    express.raw({
      type: ['application/x-www-form-urlencoded', 'text/plain', '*/*'],
      limit: '1mb',
    }),
    asyncHandler(async (req, res) => {
      const rawBody = Buffer.isBuffer(req.body)
        ? req.body.toString('utf8')
        : typeof req.body === 'string'
        ? req.body
        : '';
      const sourceIp = getClientIp(req);
      const result = await billingEngine.handlePayfastItnWebhook({
        rawBody,
        sourceIp,
        sessionSecret: SESSION_SECRET,
        deps:
          process.env.PAYFAST_WEBHOOK_IP_CHECK === 'false'
            ? { verifyIp: async () => true }
            : undefined,
      });
      if (result.ok && result.companyId) {
        emitRealtimeUpdate('billing-updated', result.companyId);
      }
      res.status(result.statusCode).json(
        result.ok
          ? { received: true, duplicate: Boolean(result.duplicate) }
          : { received: false, error: result.reason || 'Invalid PayFast ITN.' }
      );
    })
  );

  // Legacy webhook routes return 410 Gone
  app.post('/api/billing/webhooks/paystack', (_req, res) => {
    res.status(410).json({ error: 'Legacy Paystack webhook retired. Use /api/billing/webhooks/payfast.' });
  });
  app.post('/api/billing/webhooks/stripe', (_req, res) => {
    res.status(410).json({ error: 'Legacy Stripe webhook retired. Use /api/billing/webhooks/payfast.' });
  });

  const allowedOrigins = new Set(
    [...(process.env.ALLOWED_ORIGINS || '').split(','), process.env.APP_URL || '']
      .map((origin) => origin.trim().replace(/\/$/, ''))
      .filter((origin) => /^https?:\/\//i.test(origin))
  );

  app.use((req, res, next) => {
    const reqOrigin = String(req.headers.origin || '').trim().replace(/\/$/, '');
    if (reqOrigin && allowedOrigins.has(reqOrigin)) {
      res.setHeader('Access-Control-Allow-Origin', reqOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    res.setHeader('Content-Security-Policy', "object-src 'none'; base-uri 'self'");
    const protoHeader = String(req.headers['x-forwarded-proto'] || req.protocol || '').toLowerCase();
    if (process.env.NODE_ENV === 'production' || protoHeader === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    res.setHeader('X-Copyright', IP_RIGHTS_METADATA.copyrightNotice);
    res.setHeader(
      'X-Rights-Holder',
      `${IP_RIGHTS_METADATA.rightsHolder} <${IP_RIGHTS_METADATA.contactEmail}>`
    );
    res.setHeader('X-Content-License', 'Proprietary - All Rights Reserved Worldwide');
    res.setHeader(
      'X-Content-Protection-Law',
      'ZA Copyright Act 98/1978; Cybercrimes Act 19/2020; Berne Convention; WIPO WCT; WTO TRIPS'
    );
    next();
  });

  app.use(
    express.json({
      limit: '16mb',
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: Buffer }).rawBody = buf;
      },
    })
  );

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Invalid JSON request payload' });
      return;
    }
    next(err);
  });

  // Health check (always responds quickly on PORT for Cloud Run startup probes)
  app.get(
    '/api/health',
    asyncHandler(async (_req, res) => {
      if (!bootstrapReady) {
        res.json({
          ok: true,
          appVersion: APP_VERSION,
          schemaVersion: SCHEMA_VERSION,
          database: bootstrapError ? 'reconnecting' : 'initializing',
          dbReady: false,
          uptimeSec: Math.round(process.uptime()),
          storageHealthy: true,
        });
        return;
      }
      await db.execute(sql`SELECT 1`);
      const counts = await repo.getSystemDiagnosticsCounts();
      res.json({
        ok: true,
        appVersion: APP_VERSION,
        schemaVersion: SCHEMA_VERSION,
        database: 'cloudsql-postgresql',
        dbReady: true,
        uptimeSec: Math.round(process.uptime()),
        storageHealthy: true,
        counts,
      });
    })
  );

  // Issue short-lived single-use SSE stream ticket so long-lived JWTs never appear in URLs
  app.post(
    '/api/events/ticket',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const user = req.authUser!;
      const ticket = crypto.randomBytes(24).toString('base64url');
      await authStore.createSseTicket(ticket, user.id, user.tokenVersion ?? 1, 45_000);
      res.json({ ticket, expiresInSec: 45 });
    })
  );

  // Real-time Server-Sent Events stream
  app.get(
    '/api/events/stream',
    asyncHandler(async (req, res) => {
      const ticketParam = typeof req.query.ticket === 'string' ? req.query.ticket.trim() : '';
      const header = req.headers.authorization || '';
      const bearerToken = header.startsWith('Bearer ') ? header.slice(7).trim() : '';

      let verified: { uid: string; tv: number } | null = null;
      if (ticketParam) {
        verified = await authStore.consumeSseTicket(ticketParam);
      } else if (bearerToken) {
        const detailed = await verifyTokenDetailed(bearerToken);
        if (detailed) {
          verified = { uid: detailed.uid, tv: detailed.tv };
        }
      }

      if (!verified) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }
      const user = await repo.getUserById(verified.uid);
      if (!user || (user.tokenVersion ?? 1) !== verified.tv || user.status === 'SUSPENDED') {
        res.status(403).json({ error: 'Access Denied' });
        return;
      }
      const company = await repo.getCompanyById(user.companyId);
      if (company && company.status === 'SUSPENDED' && !isMasterOwner(user)) {
        res.status(403).json({ error: 'Access Denied' });
        return;
      }

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      const client: SseClient = {
        id: crypto.randomUUID(),
        res,
        userId: user.id,
        role: user.role,
        companyId: user.companyId,
      };
      sseClients.add(client);
      res.write(
        `event: connected\ndata: ${JSON.stringify({ ok: true, timestamp: new Date().toISOString() })}\n\n`
      );

      const heartbeat = setInterval(() => {
        try {
          res.write(`: heartbeat ${Date.now()}\n\n`);
        } catch {
          clearInterval(heartbeat);
          sseClients.delete(client);
        }
      }, 25000);

      req.on('close', () => {
        clearInterval(heartbeat);
        sseClients.delete(client);
      });
    })
  );

  // ============================================================================
  // AUTHENTICATION & ACCOUNT SECURITY
  // ============================================================================

  app.post(
    '/api/auth/login',
    asyncHandler(async (req, res) => {
      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      if (!email || !password) {
        res.status(400).json({ error: 'Email and password are required' });
        return;
      }

      const clientIp = getClientIp(req);
      const ipLimitKey = `login-ip:${clientIp}`;
      const ipLimitStatus = await authStore.checkAuthRateLimit(ipLimitKey);
      if (ipLimitStatus.blocked) {
        const mins = Math.ceil(ipLimitStatus.retryAfterSec / 60);
        res.status(429).json({
          error: `Too many failed sign-in attempts from this network. Try again in ${mins} minute(s).`,
          retryAfterSec: ipLimitStatus.retryAfterSec,
        });
        return;
      }

      const limitKey = `login:${clientIp}:${email}`;
      const limitStatus = await authStore.checkAuthRateLimit(limitKey);
      if (limitStatus.blocked) {
        const mins = Math.ceil(limitStatus.retryAfterSec / 60);
        res.status(429).json({
          error: `Too many failed sign-in attempts. Account temporarily locked for ${mins} minute(s).`,
          retryAfterSec: limitStatus.retryAfterSec,
        });
        return;
      }

      let user = await repo.getUserByEmail(email);
      if (!user) {
        await authStore.recordAuthFailure(ipLimitKey, 25);
        const fail = await authStore.recordAuthFailure(limitKey);
        if (fail.locked) {
          const mins = Math.ceil(fail.retryAfterSec / 60);
          res.status(429).json({
            error: `Too many failed sign-in attempts. Account temporarily locked for ${mins} minute(s).`,
            retryAfterSec: fail.retryAfterSec,
          });
          return;
        }
        res.status(401).json({
          error: `Invalid email or password (${fail.remainingAttempts} attempt${
            fail.remainingAttempts === 1 ? '' : 's'
          } remaining before temporary lockout).`,
        });
        return;
      }

      if (
        user.email.toLowerCase() === MASTER_OWNER_EMAIL &&
        !user.passwordClaimed &&
        !process.env.MASTER_OWNER_PASSWORD
      ) {
        res.status(401).json({
          error:
            'Master Owner password has not been claimed yet. Use "Set Owner Password" below or sign in with Google.',
        });
        return;
      }

      if (!verifyUserLoginPassword(user, password)) {
        await authStore.recordAuthFailure(ipLimitKey, 25);
        const fail = await authStore.recordAuthFailure(limitKey);
        if (fail.locked) {
          const mins = Math.ceil(fail.retryAfterSec / 60);
          res.status(429).json({
            error: `Too many failed sign-in attempts. Account temporarily locked for ${mins} minute(s).`,
            retryAfterSec: fail.retryAfterSec,
          });
          return;
        }
        res.status(401).json({
          error: `Invalid email or password (${fail.remainingAttempts} attempt${
            fail.remainingAttempts === 1 ? '' : 's'
          } remaining before temporary lockout).`,
        });
        return;
      }

      if (user.role === 'MASTER' && !isMasterOwner(user)) {
        user = (await repo.updateUser(user.id, { role: 'ADMIN' })) || user;
      }
      if (!isMasterOwner(user)) {
        await enforceCompanySubscriptionBeforeAccess(user.companyId);
        user = (await repo.getUserById(user.id)) || user;
      }
      const company = await repo.getCompanyById(user.companyId);
      if (user.status === 'SUSPENDED') {
        res.status(403).json({ error: buildSuspendedAccountMessage(user, company) });
        return;
      }
      if (company && company.status === 'SUSPENDED' && !isMasterOwner(user)) {
        res.status(403).json({ error: buildSuspendedAccountMessage(user, company) });
        return;
      }

      await authStore.clearAuthFailures(limitKey);
      await authStore.clearAuthFailures(ipLimitKey);

      if (user.twoFactorEnabled && user.twoFactorSecret) {
        const challengeToken = signTwoFactorChallenge(user.id);
        res.json({
          requiresTwoFactor: true,
          challengeToken,
          userHint: {
            email: user.email,
            name: user.name,
          },
        });
        return;
      }

      const nowIso = new Date().toISOString();
      user = (await repo.updateUser(user.id, { lastLoginAt: nowIso })) || user;
      const token = signToken(user);
      res.json({ token, user: sanitizeUser(user) });
    })
  );

  app.post(
    '/api/auth/login/verify-2fa',
    asyncHandler(async (req, res) => {
      const challengeToken = String(req.body?.challengeToken || '').trim();
      const code = String(req.body?.code || '').trim();
      if (!challengeToken || !code) {
        res.status(400).json({ error: 'Verification challenge and 6-digit code are required.' });
        return;
      }

      const challenge = await verifyTwoFactorChallenge(challengeToken);
      if (!challenge) {
        res
          .status(401)
          .json({ error: 'Two-factor challenge expired or already used. Please sign in again.' });
        return;
      }

      let user = await repo.getUserById(challenge.uid);
      if (!user || !user.twoFactorEnabled || !user.twoFactorSecret) {
        res.status(401).json({ error: 'Two-factor authentication is not active for this account.' });
        return;
      }

      const rateKey = `2fa:${user.id}`;
      const limitStatus = await authStore.checkAuthRateLimit(rateKey);
      if (limitStatus.blocked) {
        const mins = Math.ceil(limitStatus.retryAfterSec / 60);
        res.status(429).json({
          error: `Too many failed 2FA attempts. Locked for ${mins} minute(s).`,
          retryAfterSec: limitStatus.retryAfterSec,
        });
        return;
      }

      let valid = verifyTotpCode(user.twoFactorSecret, code);
      let usedBackupCode = false;
      const updatedHashes = [...(user.twoFactorBackupHashes || [])];

      if (!valid && updatedHashes.length > 0) {
        const normalized = normalizeBackupCode(code);
        if (normalized.length === 8) {
          const matchIdx = updatedHashes.findIndex((h) => verifyPassword(normalized, h));
          if (matchIdx !== -1) {
            valid = true;
            usedBackupCode = true;
            updatedHashes.splice(matchIdx, 1);
          }
        }
      }

      if (!valid) {
        const fail = await authStore.recordAuthFailure(rateKey);
        if (fail.locked) {
          res.status(429).json({
            error: 'Too many failed verification codes. Locked for 15 minutes.',
            retryAfterSec: fail.retryAfterSec,
          });
          return;
        }
        res.status(401).json({
          error: `Invalid authenticator or recovery code (${fail.remainingAttempts} attempt(s) remaining).`,
        });
        return;
      }

      const claimedChallenge = await authStore.consumeTwoFactorChallenge(
        challenge.jti,
        user.id,
        challenge.exp
      );
      if (!claimedChallenge) {
        res
          .status(401)
          .json({ error: 'Two-factor challenge expired or already used. Please sign in again.' });
        return;
      }
      await authStore.clearAuthFailures(rateKey);
      user =
        (await repo.updateUser(user.id, {
          lastLoginAt: new Date().toISOString(),
          ...(usedBackupCode ? { twoFactorBackupHashes: updatedHashes } : {}),
        })) || user;
      const token = signToken(user);
      res.json({
        token,
        user: sanitizeUser(user),
        usedBackupCode,
        remainingBackupCodes: updatedHashes.length,
      });
    })
  );

  app.post(
    '/api/auth/google',
    asyncHandler(async (req, res) => {
      const rateKey = `google-auth:${getClientIp(req)}`;
      const rateCheck = await authStore.checkAuthRateLimit(rateKey);
      if (rateCheck.blocked) {
        res.status(429).json({
          error: `Too many Google authentication attempts. Try again in ${Math.ceil(
            rateCheck.retryAfterSec / 60
          )} minute(s).`,
        });
        return;
      }
      const idToken = String(req.body?.idToken || '').trim();
      const portal = req.body?.portal === 'CONTRACTOR' ? 'CONTRACTOR' : 'ADMIN';
      if (!idToken) {
        res.status(400).json({ error: 'Firebase ID token is required' });
        return;
      }

      try {
        const fbUser = await verifyFirebaseIdToken(idToken);
        const email = String(fbUser?.email || '').trim().toLowerCase();
        if (!fbUser || !email || !fbUser.emailVerified) {
          await authStore.recordAuthFailure(rateKey, 15);
          res.status(401).json({ error: 'Invalid, expired, or unverified Google sign-in token' });
          return;
        }
        await authStore.clearAuthFailures(rateKey);

        let user =
          (fbUser.localId ? await repo.getUserByFirebaseUid(fbUser.localId) : null) ||
          (await repo.getUserByEmail(email));
        const isOwnerEmail = email === MASTER_OWNER_EMAIL;

        if (!user) {
          if (!isOwnerEmail) {
            res.status(403).json({
              error:
                portal === 'CONTRACTOR'
                  ? 'Access Denied: Your email has not been registered by an Administrator or Independent Contractor Pro account.'
                  : 'No Administrator account found for this Google email. Register a package or ask System Owner to add your email.',
            });
            return;
          }
          const ownerCompany = await repo.getCompanyById('comp-master');
          user = await repo.createUser({
            id: 'user-master',
            name: String(fbUser.displayName || 'Stephen Tjotjo'),
            email,
            firebaseUid: fbUser.localId ?? null,
            role: 'MASTER',
            contractorAccessMode: null,
            companyId: ownerCompany?.id || 'comp-master',
            companyName: ownerCompany?.name || 'EHS Insight Global',
            jobTitle: 'System Owner / Chief SHE Architect',
            status: 'ACTIVE',
            assignedProjectIds: [],
            passwordHash: hashPassword(crypto.randomBytes(24).toString('hex')),
            passwordClaimed: Boolean(process.env.MASTER_OWNER_PASSWORD),
          });
        } else if (isOwnerEmail && user.role !== 'MASTER') {
          user =
            (await repo.updateUser(user.id, {
              role: 'MASTER',
              companyId: 'comp-master',
              firebaseUid: fbUser.localId ?? user.firebaseUid ?? null,
            })) || user;
        } else if (!isOwnerEmail && user.role === 'MASTER') {
          user = (await repo.updateUser(user.id, { role: 'ADMIN' })) || user;
        } else if (fbUser.localId && !user.firebaseUid) {
          user = (await repo.updateUser(user.id, { firebaseUid: fbUser.localId })) || user;
        }

        if (portal === 'ADMIN' && user.role === 'CONTRACTOR') {
          res.status(403).json({
            error: 'Registered User accounts must sign in using the Registered User portal.',
          });
          return;
        }

        if (!isMasterOwner(user)) {
          await enforceCompanySubscriptionBeforeAccess(user.companyId);
          user = (await repo.getUserById(user.id)) || user;
        }

        const company = await repo.getCompanyById(user.companyId);
        if (user.status === 'SUSPENDED') {
          res.status(403).json({ error: buildSuspendedAccountMessage(user, company) });
          return;
        }
        if (company && company.status === 'SUSPENDED' && !isMasterOwner(user)) {
          res.status(403).json({ error: buildSuspendedAccountMessage(user, company) });
          return;
        }

        user =
          (await repo.updateUser(user.id, { lastLoginAt: new Date().toISOString() })) || user;
        const token = signToken(user);
        res.json({ token, user: sanitizeUser(user) });
      } catch (err) {
        if (err instanceof DatabaseServiceError) throw err;
        res.status(502).json({ error: 'Unable to verify Google token with Firebase' });
      }
    })
  );

  async function handleOwnerStatusRequest(req: Request, res: Response) {
    const rateKey = `owner-status:${getClientIp(req)}`;
    if ((await authStore.checkAuthRateLimit(rateKey)).blocked) {
      res.status(429).json({ error: 'Too many owner verification probes. Please wait before retrying.' });
      return;
    }
    const authHeader = String(req.headers.authorization || '');
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const bodyToken = String((req.body as { idToken?: string } | undefined)?.idToken || '').trim();
    const idToken = bodyToken || bearerToken;
    if (!idToken) {
      res.json({ isOwner: false });
      return;
    }

    try {
      const fbUser = await verifyFirebaseIdToken(idToken);
      const email = String(fbUser?.email || '').trim().toLowerCase();
      if (!fbUser || !fbUser.emailVerified || email !== MASTER_OWNER_EMAIL) {
        await authStore.recordAuthFailure(rateKey, 20);
        res.json({ isOwner: false });
        return;
      }
      await authStore.clearAuthFailures(rateKey);
      const ownerUser = await repo.getUserByEmail(MASTER_OWNER_EMAIL);
      res.json({
        isOwner: true,
        ownerEmail: MASTER_OWNER_EMAIL,
        passwordClaimed: Boolean(ownerUser?.passwordClaimed || process.env.MASTER_OWNER_PASSWORD),
      });
    } catch {
      await authStore.recordAuthFailure(rateKey, 20);
      res.json({ isOwner: false });
    }
  }

  app.get('/api/auth/owner-status', asyncHandler(handleOwnerStatusRequest));
  app.post('/api/auth/owner-status', asyncHandler(handleOwnerStatusRequest));

  app.post(
    '/api/auth/owner-claim',
    asyncHandler(async (req, res) => {
      const idToken = String(req.body?.idToken || '').trim();
      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      const limitKey = `owner-claim:${getClientIp(req)}`;
      const limitStatus = await authStore.checkAuthRateLimit(limitKey);
      if (limitStatus.blocked) {
        res.status(429).json({
          error: `Too many owner verification attempts. Try again in ${Math.ceil(
            limitStatus.retryAfterSec / 60
          )} minute(s).`,
        });
        return;
      }

      let verifiedEmail = '';
      try {
        const fbUser = await verifyFirebaseIdToken(idToken);
        verifiedEmail = String(fbUser?.email || '').trim().toLowerCase();
      } catch {
        verifiedEmail = '';
      }

      if (
        !verifiedEmail ||
        verifiedEmail !== MASTER_OWNER_EMAIL ||
        (email && email !== MASTER_OWNER_EMAIL)
      ) {
        await authStore.recordAuthFailure(limitKey);
        res.status(403).json({
          error: 'Access Denied: Sign in with your verified Master Owner Google account first.',
        });
        return;
      }

      const ownerUser = await repo.getUserByEmail(MASTER_OWNER_EMAIL);
      if (!ownerUser || ownerUser.role !== 'MASTER') {
        res.status(404).json({ error: 'Master Owner profile is not provisioned.' });
        return;
      }
      if (ownerUser.passwordClaimed || process.env.MASTER_OWNER_PASSWORD) {
        res.status(409).json({
          error: 'Master Owner password has already been claimed. Sign in with your password or Google.',
        });
        return;
      }

      const pwErr = validateStrongPassword(password);
      if (pwErr) {
        res.status(400).json({ error: pwErr });
        return;
      }

      await authStore.clearAuthFailures(limitKey);
      const updated =
        (await repo.updateUser(ownerUser.id, {
          passwordHash: hashPassword(password),
          passwordClaimed: true,
          tokenVersion: (ownerUser.tokenVersion ?? 1) + 1,
          lastLoginAt: new Date().toISOString(),
        })) || ownerUser;
      const token = signToken(updated);
      res.status(201).json({ token, user: sanitizeUser(updated) });
    })
  );

  app.post('/api/auth/register', (_req, res) => {
    res.status(403).json({
      error:
        'Bare registration is disabled. Use the Subscribe & Register workflow to create login credentials with a selected package and verified payment.',
    });
  });

  // Subscriber Self-Registration Stage (Supports Company Subscriber & Optional Independent Contractor Pro + Monthly/Annual + PayFast or Manual EFT)
  app.post(
    '/api/auth/subscribe-register',
    asyncHandler(async (req, res) => {
      const rateKey = `subreg:${getClientIp(req)}`;
      const rateCheck = await authStore.checkAuthRateLimit(rateKey);
      if (rateCheck.blocked) {
        res.status(429).json({
          error: `Too many registration attempts. Please try again in ${rateCheck.retryAfterSec} seconds.`,
        });
        return;
      }

      // Reject any direct raw card PAN or CVV submission for PCI-DSS compliance
      if (req.body?.cardNumber || req.body?.cvv) {
        res.status(400).json({
          error:
            'Direct card number and CVV input are disabled. Online card, Instant EFT, and PayShap payments are processed exclusively through PayFast Hosted Checkout.',
        });
        return;
      }

      const accountModeRaw = String(req.body?.accountMode || 'COMPANY').toUpperCase();
      const isIndependentContractor = accountModeRaw === 'INDEPENDENT_CONTRACTOR';

      const name = String(req.body?.name || '').trim();
      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      const jobTitle = String(
        req.body?.jobTitle ||
          (isIndependentContractor ? 'Independent Contractor' : 'Company Administrator / SHE Manager')
      )
        .trim()
        .slice(0, 80);

      const companyName = String(req.body?.companyName || '').trim();
      const registrationNumber = String(req.body?.registrationNumber || '').trim().slice(0, 80);
      const industry = String(req.body?.industry || 'Construction & Engineering').trim().slice(0, 80);

      const billingIntervalRaw = String(req.body?.billingInterval || 'MONTHLY').toUpperCase();
      if (!['MONTHLY', 'ANNUAL'].includes(billingIntervalRaw)) {
        res.status(400).json({ error: 'Billing interval must be MONTHLY or ANNUAL.' });
        return;
      }
      const billingInterval = billingIntervalRaw as BillingInterval;

      const planIdRaw = String(
        req.body?.planId || (isIndependentContractor ? 'CONTRACTOR_PRO' : '')
      ).toUpperCase() as SubscriptionPlanId;
      const plansMap = await billingEngine.getPlansMapFromDb();
      const plan = plansMap[planIdRaw];

      const acceptTermsAndPopia = Boolean(req.body?.acceptTermsAndPopia);
      const acceptDebitOrderMandate = Boolean(req.body?.acceptDebitOrderMandate);

      if (name.length < 2 || name.length > 120) {
        res.status(400).json({ error: 'Full name is required (2–120 characters).' });
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        res.status(400).json({ error: 'Valid login email address is required.' });
        return;
      }
      const existingEmail = await repo.getUserByEmail(email);
      if (email === MASTER_OWNER_EMAIL || existingEmail) {
        await authStore.recordAuthFailure(rateKey);
        res.status(409).json({ error: `Email "${email}" is already registered. Sign in instead.` });
        return;
      }
      const pwErr = validateStrongPassword(password);
      if (pwErr) {
        res.status(400).json({ error: pwErr });
        return;
      }
      if (companyName.length < 2 || companyName.length > 160) {
        res.status(400).json({ error: 'Company or trading name is required (2–160 characters).' });
        return;
      }
      if (!plan) {
        res.status(400).json({ error: 'Please select a valid subscription package.' });
        return;
      }
      if (isIndependentContractor && plan.id !== 'CONTRACTOR_PRO') {
        res.status(400).json({
          error: 'Independent contractor accounts must select the CONTRACTOR_PRO package.',
        });
        return;
      }
      if (!isIndependentContractor && plan.id === 'CONTRACTOR_PRO') {
        res.status(400).json({
          error: 'Company accounts must select BASIC, STANDARD, or UNLIMITED.',
        });
        return;
      }
      if (!acceptTermsAndPopia || !acceptDebitOrderMandate) {
        res.status(400).json({
          error:
            'You must accept the South African Terms & Conditions (POPIA Notice) and Recurring Payment Authority before registering.',
        });
        return;
      }

      const paymentMethodTypeRaw = String(req.body?.paymentMethodType || 'CARD').toUpperCase();
      if (!['CARD', 'DEBIT_ORDER', 'EFT_MANDATE'].includes(paymentMethodTypeRaw)) {
        res.status(400).json({ error: 'Payment method must be CARD, DEBIT_ORDER, or EFT_MANDATE.' });
        return;
      }
      const paymentMethodType = paymentMethodTypeRaw as PaymentMandateType;

      const pf = getPayfastConfig();
      const checkoutModeRaw = String(req.body?.checkoutMode || '').toUpperCase();
      const usePayfast =
        pf.live &&
        checkoutModeRaw !== 'MANUAL_EFT' &&
        (checkoutModeRaw === 'ONLINE_GATEWAY' || paymentMethodType === 'CARD');

      const holderName = String(req.body?.holderName || name).trim();
      const bankName = String(
        req.body?.bankName ||
          req.body?.brandOrBank ||
          (usePayfast ? 'PayFast Hosted Checkout' : '')
      ).trim();
      const branchCode = String(req.body?.branchCode || '').replace(/\s+/g, '');
      const accountTypeRaw = String(req.body?.accountType || 'BUSINESS_CURRENT').toUpperCase();
      const accountNumberRaw = String(req.body?.accountNumber || '').replace(/\D/g, '');
      const eftProofRaw = String(req.body?.eftProofReference || '').trim();
      const billingEmail = String(req.body?.billingEmail || email).trim().toLowerCase();
      const billingDayRaw = Number(
        req.body?.billingDayOfMonth ?? Math.min(28, new Date().getUTCDate())
      );

      if (holderName.length < 2 || holderName.length > 120) {
        res.status(400).json({ error: 'Account holder or billing contact name is required.' });
        return;
      }
      if (bankName.length < 2 || bankName.length > 80) {
        res.status(400).json({ error: 'Bank name or payment provider label is required.' });
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(billingEmail)) {
        res.status(400).json({ error: 'Valid billing email address is required.' });
        return;
      }

      let validatedEftProof: string | null = null;
      if (eftProofRaw.length > 0) {
        const eftCheck = validateEftReference(eftProofRaw);
        if (!eftCheck.valid) {
          res.status(400).json({ error: eftCheck.reason || 'Invalid EFT payment reference.' });
          return;
        }
        validatedEftProof = eftCheck.clean || null;
      }

      let bankDetails: {
        bankName: string;
        branchCode: string;
        accountType: BankAccountType;
        accountNumberMasked: string;
        encryptedAccountNumber: string;
        last4: string;
      } | null = null;

      if (paymentMethodType === 'DEBIT_ORDER' || paymentMethodType === 'EFT_MANDATE') {
        if (!['CHEQUE', 'SAVINGS', 'BUSINESS_CURRENT', 'TRANSMISSION'].includes(accountTypeRaw)) {
          res.status(400).json({ error: 'Select a valid South African bank account type.' });
          return;
        }
        if (accountNumberRaw.length > 0 || !usePayfast) {
          const bankCheck = validateSouthAfricanBankAccount({
            bankName,
            branchCode,
            accountNumber: accountNumberRaw,
          });
          if (!bankCheck.valid) {
            res
              .status(400)
              .json({ error: bankCheck.reason || 'Valid South African bank account details required.' });
            return;
          }
          bankDetails = {
            bankName,
            branchCode,
            accountType: accountTypeRaw as BankAccountType,
            accountNumberMasked: maskAccountNumber(accountNumberRaw),
            encryptedAccountNumber: encryptStringCompact(accountNumberRaw, SESSION_SECRET),
            last4: accountNumberRaw.slice(-4),
          };
        }
      }

      if (!usePayfast && !bankDetails && !validatedEftProof) {
        res.status(400).json({
          error: pf.live
            ? 'Complete payment via PayFast Hosted Checkout or enter your South African bank account details.'
            : 'Enter your South African bank account details or a 6–36 character bank EFT deposit reference to register.',
        });
        return;
      }

      const immediateBankLogin = !usePayfast && bankDetails !== null;
      const nowIso = new Date().toISOString();
      const todayDateStr = nowIso.slice(0, 10);
      const bankSettlementGraceEndStr = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
      const companyId = `comp-${crypto.randomUUID().slice(0, 8)}`;
      const userId = `user-${crypto.randomUUID().slice(0, 8)}`;
      const billingDayOfMonth = Math.min(28, Math.max(1, Math.floor(billingDayRaw || 1)));
      const mandateReference = `MND-${companyId.slice(-4).toUpperCase()}-${crypto
        .randomBytes(2)
        .toString('hex')
        .toUpperCase()}`;

      const legalConsent: LegalConsentRecord = {
        termsAccepted: true,
        popiaAccepted: true,
        debitOrderMandateAccepted: true,
        acceptedAt: nowIso,
        version: SA_LEGAL_TERMS_VERSION,
        acceptedByUserId: userId,
        acceptedByName: name,
        acceptedByEmail: email,
        signatoryRole: isIndependentContractor ? 'CONTRACTOR' : 'ADMIN',
        acceptedIp: getClientIp(req),
      };

      const { company, user } = await repo.createCompanyAndPrimarySubscriberAtomic({
        companyId,
        companyName,
        registrationNumber: registrationNumber || '2026/000100/07',
        industry,
        plan,
        billingInterval,
        billingStatus: immediateBankLogin ? 'TRIAL' : 'PENDING_PAYMENT',
        companyStatus: immediateBankLogin ? 'ACTIVE' : 'SUSPENDED',
        permanentResidence: false,
        trialStartedAt: immediateBankLogin ? todayDateStr : null,
        trialEndsAt: immediateBankLogin ? bankSettlementGraceEndStr : null,
        trialUsed: immediateBankLogin,
        userId,
        userName: name,
        userEmail: email,
        userRole: isIndependentContractor ? 'CONTRACTOR' : 'ADMIN',
        contractorAccessMode: isIndependentContractor ? 'INDEPENDENT_PAID' : null,
        jobTitle,
        passwordHash: hashPassword(password),
        customerType: isIndependentContractor ? 'INDEPENDENT_CONTRACTOR' : 'COMPANY',
        paymentMethodType,
        holderName,
        brandOrBank: usePayfast ? 'PayFast Checkout' : bankName,
        bankDetails,
        gatewayProvider: usePayfast ? 'PAYFAST' : 'MANUAL_EFT',
        billingDayOfMonth,
        mandateReference,
        legalConsent,
        sessionSecret: SESSION_SECRET,
      });

      const nameParts = name.split(/\s+/);
      const amountCents = getPlanAmountCents(plan, billingInterval);

      try {
        const checkout = await billingEngine.createCheckoutForCompany({
          companyId: company.id,
          userId: user.id,
          userFirstName: nameParts[0] || name,
          userLastName: nameParts.slice(1).join(' ') || undefined,
          billingEmail,
          planId: plan.id,
          billingInterval,
          purpose: 'INITIAL_SIGNUP',
          amountCents,
          origin: resolveRequestOrigin(req),
          usePayfast,
          eftProofReference: validatedEftProof,
          reason: usePayfast
            ? `Initial ${plan.name} (${billingInterval}) checkout awaiting verified PayFast ITN.`
            : validatedEftProof
            ? `Initial ${plan.name} (${billingInterval}) bank mandate (${bankName} ••••${bankDetails?.last4 || ''}, EFT ref ${validatedEftProof}) awaiting settlement confirmation.`
            : `Initial ${plan.name} (${billingInterval}) SA bank mandate (${bankName} ••••${bankDetails?.last4 || ''}) with immediate 7-day provisional portal access.`,
          sessionSecret: SESSION_SECRET,
        });

        await authStore.clearAuthFailures(rateKey);
        emitRealtimeUpdate(
          immediateBankLogin ? 'subscriber-registered' : 'subscriber-pending-payment',
          company.id
        );
        const ws = await billingEngine.getSubscriptionWorkspaceDetails(company.id);

        let sessionToken: string | undefined;
        let signedInUser = user;
        if (immediateBankLogin) {
          signedInUser = (await repo.updateUser(user.id, { lastLoginAt: nowIso })) || user;
          sessionToken = signToken(signedInUser);
        }

        res.status(201).json({
          requiresPaymentVerification: !immediateBankLogin,
          autoSignedIn: immediateBankLogin,
          awaitingSettlementConfirmation: immediateBankLogin,
          gatewayAvailable: Boolean(checkout.checkoutUrl),
          provider: usePayfast ? 'PAYFAST' : 'MANUAL_EFT',
          checkoutUrl: checkout.checkoutUrl,
          paymentReference: checkout.transaction.paymentReference,
          claimToken: checkout.claimToken,
          pendingMasterVerification: !usePayfast,
          masterSettlementBank: ws.masterSettlementBank,
          token: sessionToken,
          company,
          user: sanitizeUser(signedInUser),
          plan,
          billingInterval,
          invoice: checkout.invoice,
          transaction: checkout.transaction,
        });
      } catch (err) {
        await repo.deleteCompanyIfNoImmutableFinancials(company.id);
        throw err;
      }
    })
  );

  // ============================================================================
  // LEGAL, PLANS & STRICT SERVER-VERIFIED BILLING CHECKS
  // ============================================================================

  app.get('/api/legal/terms', (_req, res) => {
    res.json({
      version: SA_LEGAL_TERMS_VERSION,
      effectiveDate: SA_LEGAL_EFFECTIVE_DATE,
      jurisdiction: 'Republic of South Africa',
      clauses: SA_LEGAL_CLAUSES,
    });
  });

  app.get('/api/legal/ip-attestation', (_req, res) => {
    const attestation = buildDigitalIpAttestation(__dirname, SESSION_SECRET);
    res.json({
      productName: attestation.productName,
      appVersion: attestation.appVersion,
      schemaVersion: attestation.schemaVersion,
      rightsHolder: attestation.rightsHolder,
      copyrightNotice: attestation.copyrightNotice,
      licenseType: attestation.licenseType,
      primaryJurisdiction: attestation.primaryJurisdiction,
      internationalScope: attestation.internationalScope,
      codeFingerprintSha256: attestation.codeFingerprintSha256,
      protectedFilesCount: attestation.protectedFilesCount,
      digitalProtectionsActive: attestation.digitalProtectionsActive,
      applicableStatutes: attestation.applicableStatutes,
    });
  });

  app.get(
    '/api/plans',
    asyncHandler(async (req, res) => {
      const scopeRaw = String(req.query.scope || 'ALL').toUpperCase();
      const scope =
        scopeRaw === 'COMPANY' || scopeRaw === 'CONTRACTOR' ? scopeRaw : 'ALL';
      const plans = await billingEngine.getOrderedPlansFromDb(scope);
      res.json({ plans });
    })
  );

  app.get(
    '/api/billing/gateway-status',
    asyncHandler(async (_req, res) => {
      const pf = getPayfastConfig();
      const bank = await repo.getOwnerBankAccount();
      res.json({
        payfastLive: pf.live,
        payfastSandbox: pf.sandbox,
        activeProvider: pf.live ? 'PAYFAST' : 'MANUAL_EFT',
        masterSettlementBank: bank
          ? {
              accountHolderName: bank.accountHolderName,
              bankName: bank.bankName,
              branchCode: bank.branchCode,
              accountType: bank.accountType,
              accountNumberMasked: bank.accountNumberMasked,
              referencePrefix: bank.referencePrefix,
            }
          : null,
      });
    })
  );

  // Strictly read-only payment confirmation check (NEVER trusts return URL alone — only returns paid: true after verified PayFast ITN or Master EFT confirmation)
  app.post(
    '/api/billing/verify-payment',
    asyncHandler(async (req, res) => {
      const rateKey = `billing-probe:${getClientIp(req)}`;
      if ((await authStore.checkAuthRateLimit(rateKey)).blocked) {
        res.status(429).json({ error: 'Too many payment verification attempts. Please wait and try again.' });
        return;
      }

      const reference = String(
        req.body?.paymentReference || req.body?.reference || ''
      ).trim();
      const claimToken = String(req.body?.claimToken || '').trim();

      if (!reference) {
        res.status(400).json({ error: 'Payment reference is required.' });
        return;
      }

      const txRow = await repo.getPaymentTransactionByIdOrRef(reference);
      if (!txRow) {
        await authStore.recordAuthFailure(rateKey, 15);
        res.status(404).json({ error: 'Payment transaction reference not found.' });
        return;
      }

      const claim = claimToken
        ? await billingEngine.consumePendingCheckoutClaim({
            rawClaimToken: claimToken,
            paymentReference: txRow.paymentReference || txRow.id,
          })
        : null;
      const authHeader = req.headers.authorization || '';
      const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const verified = await verifyTokenDetailed(bearer);
      const authUser = verified ? await repo.getUserById(verified.uid) : null;
      const authorized =
        Boolean(claim && claim.companyId === txRow.companyId) ||
        Boolean(
          authUser &&
            (authUser.tokenVersion ?? 1) === verified?.tv &&
            authUser.status !== 'SUSPENDED' &&
            (isMasterOwner(authUser) || authUser.companyId === txRow.companyId)
        );
      if (!authorized) {
        await authStore.recordAuthFailure(rateKey, 15);
        res.status(403).json({ error: 'A valid claim token or authorized session is required.' });
        return;
      }
      await authStore.clearAuthFailures(rateKey);

      const company = await repo.getCompanyById(txRow.companyId);
      const tx = billingEngine.mapTxRowToBillingTx(txRow);

      if (tx.status === 'FAILED') {
        res.status(402).json({
          paid: false,
          awaitingWebhook: false,
          status: tx.status,
          error: tx.reason || 'Payment failed or was cancelled.',
          transaction: tx,
        });
        return;
      }

      if (tx.status !== 'PAID' && tx.status !== 'TRIAL_CONVERTED') {
        res.json({
          paid: false,
          awaitingWebhook: true,
          status: tx.status,
          companyBillingStatus: company?.billingStatus || 'PENDING_PAYMENT',
          message:
            tx.gatewayProvider === 'PAYFAST'
              ? 'Waiting for verified PayFast ITN confirmation webhook.'
              : 'Waiting for Master Owner EFT deposit confirmation.',
          transaction: tx,
        });
        return;
      }

      let token: string | undefined;
      let user: UserAccount | undefined;
      if (claim && !claim.claimedAt && claim.companyId === txRow.companyId) {
        const claimUser = await repo.getUserById(claim.userId);
        if (claimUser && claimUser.status === 'ACTIVE') {
          await billingEngine.markCheckoutClaimed(claimToken);
          token = signToken(claimUser);
          user = sanitizeUser(claimUser);
        }
      }

      res.json({
        paid: true,
        awaitingWebhook: false,
        status: tx.status,
        transaction: tx,
        company,
        token,
        user,
      });
    })
  );

  app.post(
    '/api/billing/check-status',
    asyncHandler(async (req, res) => {
      const rateKey = `billing-probe:${getClientIp(req)}`;
      if ((await authStore.checkAuthRateLimit(rateKey)).blocked) {
        res.status(429).json({ error: 'Too many payment status checks. Please wait and try again.' });
        return;
      }

      const reference = String(
        req.body?.paymentReference || req.body?.reference || ''
      ).trim();
      const claimToken = String(req.body?.claimToken || '').trim();
      if (!reference) {
        res.status(400).json({ error: 'Payment reference is required.' });
        return;
      }
      const txRow = await repo.getPaymentTransactionByIdOrRef(reference);
      if (!txRow) {
        await authStore.recordAuthFailure(rateKey, 15);
        res.status(404).json({ error: 'Payment reference not found.' });
        return;
      }

      const claim = claimToken
        ? await billingEngine.consumePendingCheckoutClaim({
            rawClaimToken: claimToken,
            paymentReference: txRow.paymentReference || txRow.id,
          })
        : null;
      const authHeader = req.headers.authorization || '';
      const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const verified = await verifyTokenDetailed(bearer);
      const authUser = verified ? await repo.getUserById(verified.uid) : null;
      const authorized =
        Boolean(claim && claim.companyId === txRow.companyId) ||
        Boolean(
          authUser &&
            (authUser.tokenVersion ?? 1) === verified?.tv &&
            authUser.status !== 'SUSPENDED' &&
            (isMasterOwner(authUser) || authUser.companyId === txRow.companyId)
        );
      if (!authorized) {
        await authStore.recordAuthFailure(rateKey, 15);
        res.status(403).json({ error: 'A valid claim token or authorized session is required.' });
        return;
      }
      await authStore.clearAuthFailures(rateKey);

      const company = await repo.getCompanyById(txRow.companyId);
      const tx = billingEngine.mapTxRowToBillingTx(txRow);
      const isPaid =
        (tx.status === 'PAID' || tx.status === 'TRIAL_CONVERTED') &&
        company?.status === 'ACTIVE';

      let token: string | undefined;
      let user: UserAccount | undefined;
      if (isPaid && claim && !claim.claimedAt && claim.companyId === txRow.companyId) {
        const claimUser = await repo.getUserById(claim.userId);
        if (claimUser && claimUser.status === 'ACTIVE') {
          await billingEngine.markCheckoutClaimed(claimToken);
          token = signToken(claimUser);
          user = sanitizeUser(claimUser);
        }
      }

      res.json({
        paid: isPaid,
        awaitingWebhook: !isPaid && tx.status === 'PENDING_VERIFICATION',
        status: tx.status,
        companyStatus: company?.status,
        companyBillingStatus: company?.billingStatus,
        transaction: tx,
        company,
        token,
        user,
      });
    })
  );

  app.post(
    '/api/billing/submit-eft-proof',
    asyncHandler(async (req, res) => {
      const rateKey = `billing-probe:${getClientIp(req)}`;
      if ((await authStore.checkAuthRateLimit(rateKey)).blocked) {
        res.status(429).json({ error: 'Too many EFT proof attempts. Please wait before retrying.' });
        return;
      }

      const paymentReference = String(req.body?.paymentReference || '').trim();
      const claimToken = String(req.body?.claimToken || '').trim();
      const eftProofRaw = String(req.body?.eftProofReference || '').trim();

      const eftCheck = validateEftReference(eftProofRaw);
      if (!eftCheck.valid) {
        res.status(400).json({ error: eftCheck.reason || 'Valid EFT reference required.' });
        return;
      }

      const txRow = await repo.getPaymentTransactionByIdOrRef(paymentReference);
      if (!txRow) {
        await authStore.recordAuthFailure(rateKey, 15);
        res.status(404).json({ error: 'Transaction not found.' });
        return;
      }

      // Authorize caller via claimToken or Bearer JWT
      const claim = claimToken
        ? await billingEngine.consumePendingCheckoutClaim({
            rawClaimToken: claimToken,
            paymentReference: txRow.paymentReference || txRow.id,
          })
        : null;
      const authHeader = req.headers.authorization || '';
      const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const verified = await verifyTokenDetailed(bearer);
      const authUser = verified ? await repo.getUserById(verified.uid) : null;
      const authorized =
        (claim && claim.companyId === txRow.companyId) ||
        (authUser &&
          (authUser.tokenVersion ?? 1) === verified?.tv &&
          authUser.status !== 'SUSPENDED' &&
          (isMasterOwner(authUser) || authUser.companyId === txRow.companyId));
      if (!authorized) {
        await authStore.recordAuthFailure(rateKey, 15);
        res.status(403).json({ error: 'Unauthorized to update EFT proof for this payment.' });
        return;
      }
      await authStore.clearAuthFailures(rateKey);

      const updated = await repo.updateTransactionEftProof(
        txRow.id,
        txRow.companyId,
        eftCheck.clean!
      );
      emitRealtimeUpdate('billing-updated', txRow.companyId);
      res.json({ ok: true, transaction: updated });
    })
  );

  // ============================================================================
  // SUBSCRIBER SELF-SERVICE BILLING (Company Admins, Master, & Independent Contractor Pro)
  // ============================================================================

  app.get(
    '/api/subscription',
    requireAuth,
    requireBillingSubscriber,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const requestedCompanyId =
        isMasterOwner(user) && typeof req.query.companyId === 'string' && req.query.companyId
          ? req.query.companyId
          : user.companyId;

      const ws = await billingEngine.getSubscriptionWorkspaceDetails(requestedCompanyId);
      if (!ws.company) {
        res.status(404).json({ error: 'Company subscription not found' });
        return;
      }

      const plansScope = user.role === 'CONTRACTOR' ? 'CONTRACTOR' : 'COMPANY';
      const [plansMap, availablePlans, companyProjects, bpAndSub] = await Promise.all([
        billingEngine.getPlansMapFromDb(),
        billingEngine.getOrderedPlansFromDb(plansScope),
        repo.listProjects(ws.company.id),
        getBillingProfileAndSubForCompany(ws.company.id, repo.mapCompanyRow(ws.company)),
      ]);

      const companyObj = repo.mapCompanyRow(ws.company);
      const currentPlan =
        plansMap[(companyObj.subscriptionPlan || 'BASIC') as SubscriptionPlanId] || plansMap.BASIC;
      const activeSitesCount = companyProjects.filter((p) => p.status !== 'INACTIVE').length;

      res.json({
        company: companyObj,
        currentPlan,
        availablePlans,
        activeSiteCount: activeSitesCount,
        totalSiteCount: companyProjects.length,
        subscription: ws.subscription,
        billingProfile: bpAndSub.billingProfile,
        transactions: ws.transactions,
        taxInvoices: ws.taxInvoices,
        history: ws.history,
        gatewayStatus: ws.gatewayStatus,
        masterSettlementBank: ws.masterSettlementBank,
      });
    })
  );

  app.get(
    '/api/subscription/invoices/:invoiceId/download',
    requireAuth,
    requireBillingSubscriber,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const scopedCompanyId = isMasterOwner(user) ? undefined : user.companyId;
      const receipt = await billingEngine.getInvoiceReceiptData(
        String(req.params.invoiceId || ''),
        scopedCompanyId
      );
      if (!receipt) {
        res.status(404).json({ error: 'Tax invoice not found.' });
        return;
      }
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${receipt.invoice.invoiceNumber}.txt"`
      );
      res.send(receipt.text);
    })
  );

  app.post(
    '/api/subscription/payment-method',
    requireAuth,
    requireBillingSubscriber,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      if (req.body?.cardNumber || req.body?.cvv) {
        res.status(400).json({
          error:
            'Raw card numbers and CVV are not stored or accepted by this server. Use PayFast Hosted Checkout or South African EFT mandate details.',
        });
        return;
      }

      const companyId =
        isMasterOwner(user) && req.body?.companyId ? String(req.body.companyId) : user.companyId;
      const company = await repo.getCompanyById(companyId);
      if (!company) {
        res.status(404).json({ error: 'Company not found' });
        return;
      }

      const paymentMethodTypeRaw = String(req.body?.paymentMethodType || 'EFT_MANDATE').toUpperCase();
      if (!['CARD', 'DEBIT_ORDER', 'EFT_MANDATE'].includes(paymentMethodTypeRaw)) {
        res.status(400).json({ error: 'Payment method must be CARD, DEBIT_ORDER, or EFT_MANDATE.' });
        return;
      }
      const paymentMethodType = paymentMethodTypeRaw as PaymentMandateType;

      const holderName = String(req.body?.holderName || user.name).trim();
      const bankName = String(
        req.body?.bankName ||
          req.body?.brandOrBank ||
          (paymentMethodType === 'CARD' ? 'PayFast Checkout' : '')
      ).trim();
      const branchCode = String(req.body?.branchCode || '').replace(/\s+/g, '');
      const accountTypeRaw = String(req.body?.accountType || 'BUSINESS_CURRENT').toUpperCase();
      const accountNumberRaw = String(req.body?.accountNumber || '').replace(/\D/g, '');
      const billingEmail = String(req.body?.billingEmail || user.email).trim().toLowerCase();
      const billingDayRaw = Number(
        req.body?.billingDayOfMonth ?? Math.min(28, new Date().getUTCDate())
      );

      if (holderName.length < 2) {
        res.status(400).json({ error: 'Holder name is required.' });
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(billingEmail)) {
        res.status(400).json({ error: 'Valid billing email is required.' });
        return;
      }

      let bankDetails: {
        bankName: string;
        branchCode: string;
        accountType: BankAccountType;
        accountNumberMasked: string;
        encryptedAccountNumber: string;
        last4: string;
      } | null = null;

      if (
        (paymentMethodType === 'DEBIT_ORDER' || paymentMethodType === 'EFT_MANDATE') &&
        accountNumberRaw.length > 0
      ) {
        if (!['CHEQUE', 'SAVINGS', 'BUSINESS_CURRENT', 'TRANSMISSION'].includes(accountTypeRaw)) {
          res.status(400).json({ error: 'Select a valid bank account type.' });
          return;
        }
        const check = validateSouthAfricanBankAccount({
          bankName,
          branchCode,
          accountNumber: accountNumberRaw,
        });
        if (!check.valid) {
          res.status(400).json({ error: check.reason || 'Invalid South African bank account.' });
          return;
        }
        bankDetails = {
          bankName,
          branchCode,
          accountType: accountTypeRaw as BankAccountType,
          accountNumberMasked: maskAccountNumber(accountNumberRaw),
          encryptedAccountNumber: encryptStringCompact(accountNumberRaw, SESSION_SECRET),
          last4: accountNumberRaw.slice(-4),
        };
      }

      await repo.upsertCustomerPaymentMandate({
        companyId,
        paymentMethodType,
        holderName,
        brandOrBank: bankName || 'PayFast Checkout',
        billingEmail,
        billingDayOfMonth: Math.min(28, Math.max(1, Math.floor(billingDayRaw || 1))),
        bankDetails,
        gatewayProvider:
          paymentMethodType === 'CARD' && getPayfastConfig().live ? 'PAYFAST' : 'MANUAL_EFT',
        autoBillingEnabled: req.body?.autoBillingEnabled,
      });

      const updated = await getBillingProfileAndSubForCompany(companyId, company);
      emitRealtimeUpdate('billing-mandate-updated', companyId);
      res.json({ billingProfile: updated.billingProfile });
    })
  );

  app.patch(
    '/api/subscription/billing/toggle',
    requireAuth,
    requireBillingSubscriber,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const companyId =
        isMasterOwner(user) && req.body?.companyId ? String(req.body.companyId) : user.companyId;
      const enabled = Boolean(req.body?.autoBillingEnabled);
      await repo.setSubscriptionAutoBillingToggle(companyId, enabled);
      const company = await repo.getCompanyById(companyId);
      const updated = company
        ? await getBillingProfileAndSubForCompany(companyId, company)
        : { billingProfile: null };
      emitRealtimeUpdate('billing-mandate-updated', companyId);
      res.json({ billingProfile: updated.billingProfile });
    })
  );

  app.post(
    '/api/subscription/pay-now',
    requireAuth,
    requireBillingSubscriber,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const targetCompanyId =
        isMasterOwner(user) && req.body?.companyId ? String(req.body.companyId) : user.companyId;
      const company = await repo.getCompanyById(targetCompanyId);
      if (!company || company.id === 'comp-master') {
        res.status(404).json({ error: 'Subscriber company not found' });
        return;
      }

      const [plansMap, ws] = await Promise.all([
        billingEngine.getPlansMapFromDb(),
        billingEngine.getSubscriptionWorkspaceDetails(company.id),
      ]);
      const plan =
        plansMap[(company.subscriptionPlan || 'BASIC') as SubscriptionPlanId] || plansMap.BASIC;
      const billingInterval =
        req.body?.billingInterval === 'ANNUAL' || req.body?.billingInterval === 'MONTHLY'
          ? (req.body.billingInterval as BillingInterval)
          : ((ws.subscription?.billingInterval || 'MONTHLY') as BillingInterval);
      const amountCents = getPlanAmountCents(plan, billingInterval);

      const pf = getPayfastConfig();
      const forceManualEft = Boolean(req.body?.useManualEft);
      const eftProofRaw = String(req.body?.eftProofReference || '').trim();
      let validatedEftProof: string | null = null;
      if (forceManualEft || !pf.live) {
        const eftCheck = validateEftReference(eftProofRaw);
        if (!eftCheck.valid) {
          res.status(400).json({
            error:
              eftCheck.reason ||
              'Enter a valid 6–36 character bank EFT reference or pay online via PayFast.',
          });
          return;
        }
        validatedEftProof = eftCheck.clean || null;
      }

      const nameParts = user.name.split(/\s+/);
      const checkout = await billingEngine.createCheckoutForCompany({
        companyId: company.id,
        userId: user.id,
        userFirstName: nameParts[0] || user.name,
        userLastName: nameParts.slice(1).join(' ') || undefined,
        billingEmail: ws.customer?.billingEmail || user.email,
        planId: plan.id,
        billingInterval,
        purpose: 'RENEWAL',
        amountCents,
        origin: resolveRequestOrigin(req),
        usePayfast: pf.live && !forceManualEft,
        eftProofReference: validatedEftProof,
        sessionSecret: SESSION_SECRET,
      });

      emitRealtimeUpdate('billing-updated', company.id);
      res.json({
        ok: true,
        requiresCheckout: Boolean(checkout.checkoutUrl),
        checkoutUrl: checkout.checkoutUrl,
        pendingMasterVerification: !checkout.checkoutUrl,
        paymentReference: checkout.transaction.paymentReference,
        claimToken: checkout.claimToken,
        provider: checkout.checkoutUrl ? 'PAYFAST' : 'MANUAL_EFT',
        invoice: checkout.invoice,
        transaction: checkout.transaction,
      });
    })
  );

  app.post(
    '/api/subscription/upgrade',
    requireAuth,
    requireBillingSubscriber,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const planId = String(req.body?.planId || '').toUpperCase() as SubscriptionPlanId;
      const targetIntervalRaw = req.body?.billingInterval
        ? String(req.body.billingInterval).toUpperCase()
        : undefined;
      const startFreeTrial = Boolean(req.body?.startFreeTrial);
      const targetCompanyId =
        isMasterOwner(user) && req.body?.companyId ? String(req.body.companyId) : user.companyId;

      const plansMap = await billingEngine.getPlansMapFromDb();
      const targetPlan = plansMap[planId];
      if (!targetPlan) {
        res.status(400).json({ error: 'Select a valid subscription package.' });
        return;
      }

      const [company, companyProjects, subRows] = await Promise.all([
        repo.getCompanyById(targetCompanyId),
        repo.listProjects(targetCompanyId),
        withTenantTransaction(targetCompanyId, 'getSubForPlanChange', (tx) =>
          tx.select().from(subscriptions).where(eq(subscriptions.companyId, targetCompanyId))
        ),
      ]);
      if (!company) {
        res.status(404).json({ error: 'Company not found' });
        return;
      }

      if (user.role === 'CONTRACTOR' && targetPlan.id !== 'CONTRACTOR_PRO') {
        res.status(403).json({
          error: 'Independent Contractor Pro accounts operate on the Independent Contractor Pro plan.',
        });
        return;
      }

      const activeSites = companyProjects.filter((p) => p.status !== 'INACTIVE').length;
      if (targetPlan.maxSites !== null && activeSites > targetPlan.maxSites) {
        res.status(400).json({
          error: `Cannot switch to ${targetPlan.name} (max ${targetPlan.maxSites} sites) while ${activeSites} active sites exist.`,
        });
        return;
      }

      const subRow = subRows[0] ?? null;
      const currentInterval = (subRow?.billingInterval || 'MONTHLY') as BillingInterval;
      const targetInterval = (
        targetIntervalRaw === 'ANNUAL' || targetIntervalRaw === 'MONTHLY'
          ? targetIntervalRaw
          : currentInterval
      ) as BillingInterval;

      if (isMasterOwner(user)) {
        const nowIso = new Date().toISOString();
        const updatedCompany = await repo.updateCompany(company.id, {
          subscriptionPlan: targetPlan.id,
          maxSites: targetPlan.maxSites,
          monthlyPrice: targetPlan.monthlyPrice,
          status: 'ACTIVE',
          billingStatus: startFreeTrial ? 'TRIAL' : 'ACTIVE',
          trialStartedAt: startFreeTrial ? todayIso() : company.trialStartedAt,
          trialEndsAt: startFreeTrial ? addDaysIso(14) : company.trialEndsAt,
          trialUsed: startFreeTrial ? true : company.trialUsed,
          permanentResidence: !startFreeTrial ? true : company.permanentResidence,
          paidAt: !startFreeTrial ? company.paidAt || nowIso : company.paidAt,
          autoSuspendedForNonPayment: false,
          suspensionReason: null,
        });
        if (subRow) {
          await withTenantTransaction(company.id, 'masterUpdatePlanSubscription', (tx) =>
            tx
              .update(subscriptions)
              .set({
                planId: targetPlan.id,
                billingInterval: targetInterval,
                status: startFreeTrial ? 'TRIAL' : 'ACTIVE',
                pendingPlanId: null,
                pendingInterval: null,
                cancelAtPeriodEnd: false,
                updatedAt: new Date(),
              })
              .where(eq(subscriptions.id, subRow.id))
          );
        }
        emitRealtimeUpdate('subscription-updated', company.id);
        res.json({ company: updatedCompany, plan: targetPlan, activeSiteCount: activeSites });
        return;
      }

      if (startFreeTrial) {
        res.status(403).json({
          error: 'Self-service free trial activation is disabled.',
        });
        return;
      }
      if (company.status !== 'ACTIVE' || company.billingStatus !== 'ACTIVE') {
        res.status(402).json({
          error: 'Subscription is not currently active. Settle renewal payment via Pay / Renew Now first.',
        });
        return;
      }

      const currentPlan =
        plansMap[(company.subscriptionPlan || 'BASIC') as SubscriptionPlanId] || plansMap.BASIC;
      const proration = billingEngine.computeUpgradeChargeCents({
        currentPlan,
        currentInterval,
        targetPlan,
        targetInterval,
        sub: subRow,
      });

      if (proration.isUpgrade) {
        const pf = getPayfastConfig();
        const useManualEft = Boolean(req.body?.useManualEft) || !pf.live;
        const eftProofRaw = String(req.body?.eftProofReference || '').trim();
        let validatedEftProof: string | null = null;
        if (useManualEft) {
          const eftCheck = validateEftReference(eftProofRaw);
          if (!eftCheck.valid) {
            res.status(400).json({
              error:
                eftCheck.reason ||
                `Upgrading requires R${(proration.chargeCents / 100).toFixed(2)}. Enter a valid EFT reference or pay online via PayFast.`,
            });
            return;
          }
          validatedEftProof = eftCheck.clean || null;
        }

        const nameParts = user.name.split(/\s+/);
        const ws = await billingEngine.getSubscriptionWorkspaceDetails(company.id);
        const checkout = await billingEngine.createCheckoutForCompany({
          companyId: company.id,
          userId: user.id,
          userFirstName: nameParts[0] || user.name,
          userLastName: nameParts.slice(1).join(' ') || undefined,
          billingEmail: ws.customer?.billingEmail || user.email,
          planId: targetPlan.id,
          billingInterval: targetInterval,
          purpose: 'UPGRADE_PRORATION',
          amountCents: proration.chargeCents,
          origin: resolveRequestOrigin(req),
          usePayfast: !useManualEft,
          eftProofReference: validatedEftProof,
          reason: `Prorated upgrade from ${currentPlan.name} (${currentInterval}) to ${targetPlan.name} (${targetInterval}).`,
          sessionSecret: SESSION_SECRET,
          metadata: {
            targetPlanId: targetPlan.id,
            targetInterval,
            proratedFraction: proration.proratedFraction,
          },
        });

        emitRealtimeUpdate('billing-updated', company.id);
        res.json({
          requiresPaymentVerification: true,
          gatewayAvailable: Boolean(checkout.checkoutUrl),
          pendingMasterVerification: !checkout.checkoutUrl,
          checkoutUrl: checkout.checkoutUrl,
          paymentReference: checkout.transaction.paymentReference,
          claimToken: checkout.claimToken,
          proratedAmountZar: Math.round(proration.chargeCents) / 100,
          transaction: checkout.transaction,
          invoice: checkout.invoice,
          company,
          plan: currentPlan,
          activeSiteCount: activeSites,
        });
        return;
      }

      // Downgrade or interval reduction scheduled cleanly for period end (no abrupt feature stripping)
      const scheduledSub = await billingEngine.scheduleDowngradeAtPeriodEndWorkflow({
        companyId: company.id,
        targetPlanId: targetPlan.id,
        targetInterval,
        actorUserId: user.id,
        actorRole: user.role,
      });
      emitRealtimeUpdate('subscription-updated', company.id);
      res.json({
        scheduledAtPeriodEnd: true,
        subscription: scheduledSub,
        company,
        plan: targetPlan,
        activeSiteCount: activeSites,
      });
    })
  );

  app.post(
    '/api/subscription/downgrade',
    requireAuth,
    requireBillingSubscriber,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const targetCompanyId =
        isMasterOwner(user) && req.body?.companyId ? String(req.body.companyId) : user.companyId;
      const targetPlanId = String(req.body?.planId || '').toUpperCase() as SubscriptionPlanId;
      const targetInterval = (
        req.body?.billingInterval === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY'
      ) as BillingInterval;
      const scheduledSub = await billingEngine.scheduleDowngradeAtPeriodEndWorkflow({
        companyId: targetCompanyId,
        targetPlanId,
        targetInterval,
        actorUserId: user.id,
        actorRole: user.role,
      });
      emitRealtimeUpdate('subscription-updated', targetCompanyId);
      res.json({ ok: true, scheduledAtPeriodEnd: true, subscription: scheduledSub });
    })
  );

  app.post(
    '/api/subscription/cancel',
    requireAuth,
    requireBillingSubscriber,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const targetCompanyId =
        isMasterOwner(user) && req.body?.companyId ? String(req.body.companyId) : user.companyId;
      const company = await repo.getCompanyById(targetCompanyId);
      if (!company || company.id === 'comp-master') {
        res.status(404).json({ error: 'Subscriber company not found' });
        return;
      }

      const immediate = Boolean(req.body?.immediate);
      const reason = String(req.body?.reason || '').trim();

      if (immediate) {
        await billingEngine.suspendCompanyAccessForExpiredBilling({
          companyId: company.id,
          reason:
            reason ||
            'Subscription cancelled immediately — accounts safely retained until reactivated.',
          targetStatus: 'CANCELLED',
          actorUserId: user.id,
          actorRole: user.role,
        });
      } else {
        await repo.scheduleCancelAtPeriodEnd({
          companyId: company.id,
          actorUserId: user.id,
          actorRole: user.role,
          reason: reason || undefined,
        });
      }

      const updatedCompany = await repo.getCompanyById(company.id);
      emitRealtimeUpdate('billing-updated', company.id);
      res.json({
        ok: true,
        immediate,
        cancelAtPeriodEnd: !immediate,
        company: updatedCompany,
      });
    })
  );

  app.post(
    '/api/subscription/reactivate',
    requireAuth,
    requireBillingSubscriber,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const targetCompanyId =
        isMasterOwner(user) && req.body?.companyId ? String(req.body.companyId) : user.companyId;
      const result = await repo.reactivateCompanySubscription({
        companyId: targetCompanyId,
        actorUserId: user.id,
        actorRole: user.role,
      });
      emitRealtimeUpdate('billing-updated', targetCompanyId);
      res.json(result);
    })
  );

  // ============================================================================
  // AUTHENTICATED USER SESSION & 2FA
  // ============================================================================

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: sanitizeUser(req.authUser!) });
  });

  app.post(
    '/api/auth/logout',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      if (req.authTokenJti) {
        await authStore.revokeTokenJti(
          req.authTokenJti,
          req.authTokenExp ?? Date.now() + TOKEN_TTL_MS,
          req.authUser?.id ?? null
        );
      }
      res.json({ ok: true });
    })
  );

  app.post(
    '/api/auth/logout-all',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      await repo.bumpUserTokenVersion(user.id);
      if (req.authTokenJti) {
        await authStore.revokeTokenJti(
          req.authTokenJti,
          req.authTokenExp ?? Date.now() + TOKEN_TTL_MS,
          user.id
        );
      }
      res.json({ ok: true, message: 'All active sessions signed out.' });
    })
  );

  app.post(
    '/api/auth/password',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const currentPassword = String(req.body?.currentPassword || '');
      const newPassword = String(req.body?.newPassword || '');
      if (!verifyUserLoginPassword(user, currentPassword)) {
        res.status(401).json({ error: 'Current password is incorrect' });
        return;
      }
      const pwError = validateStrongPassword(newPassword);
      if (pwError) {
        res.status(400).json({ error: pwError });
        return;
      }
      const updated =
        (await repo.updateUser(user.id, {
          passwordHash: hashPassword(newPassword),
          passwordClaimed: true,
          tokenVersion: (user.tokenVersion ?? 1) + 1,
        })) || user;
      const freshToken = signToken(updated);
      res.json({
        ok: true,
        token: freshToken,
        message: 'Password updated securely.',
      });
    })
  );

  app.post(
    '/api/auth/2fa/setup',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const secret = generateBase32Secret(20);
      await repo.updateUser(user.id, { twoFactorPendingSecret: secret });

      const issuer = 'THOR_ISO ESH Compliance';
      const label = `${issuer}:${user.email}`;
      const otpauthUrl = `otpauth://totp/${encodeURIComponent(
        label
      )}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
      const qrCodeDataUrl = await QRCode.toDataURL(otpauthUrl, {
        width: 220,
        margin: 1,
      });

      res.json({ secret, otpauthUrl, qrCodeDataUrl });
    })
  );

  app.post(
    '/api/auth/2fa/enable',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const code = String(req.body?.code || '').trim();
      if (!user.twoFactorPendingSecret) {
        res.status(400).json({ error: 'Start 2FA setup before verifying.' });
        return;
      }
      if (!verifyTotpCode(user.twoFactorPendingSecret, code)) {
        res.status(400).json({ error: 'Invalid 6-digit authenticator code.' });
        return;
      }

      const plainBackupCodes = generateBackupCodes(8);
      const updated =
        (await repo.updateUser(user.id, {
          twoFactorSecret: user.twoFactorPendingSecret,
          twoFactorPendingSecret: null,
          twoFactorEnabled: true,
          twoFactorBackupHashes: plainBackupCodes.map((c) => hashPassword(normalizeBackupCode(c))),
        })) || user;

      res.json({
        ok: true,
        user: sanitizeUser(updated),
        backupCodes: plainBackupCodes,
      });
    })
  );

  app.post(
    '/api/auth/2fa/disable',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const password = String(req.body?.password || '');
      const code = String(req.body?.code || '').trim();
      if (!verifyUserLoginPassword(user, password)) {
        res.status(401).json({ error: 'Current password is incorrect.' });
        return;
      }
      if (user.twoFactorEnabled && user.twoFactorSecret) {
        const validTotp = verifyTotpCode(user.twoFactorSecret, code);
        const validBackup =
          !validTotp &&
          (user.twoFactorBackupHashes || []).some((h) =>
            verifyPassword(normalizeBackupCode(code), h)
          );
        if (!validTotp && !validBackup) {
          res.status(401).json({ error: 'Valid 6-digit authenticator or backup code required.' });
          return;
        }
      }

      const updated =
        (await repo.updateUser(user.id, {
          twoFactorEnabled: false,
          twoFactorSecret: null,
          twoFactorPendingSecret: null,
          twoFactorBackupHashes: [],
        })) || user;

      res.json({ ok: true, user: sanitizeUser(updated) });
    })
  );

  // ============================================================================
  // CLOUD SNAPSHOT SYNC & RECOVERY
  // ============================================================================

  app.get(
    '/api/cloud/snapshot',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const [snapshot, deletedAudit] = await Promise.all([
        repo.exportTenantCloudBackup(user),
        repo.listDeletedAuditIds(),
      ]);
      res.json({
        syncedAt: new Date().toISOString(),
        scope: user.role === 'MASTER' ? 'FULL' : 'COMPANY',
        companyId: user.companyId,
        deletedCompanyIds: deletedAudit.companies,
        deletedUserIds: deletedAudit.users,
        snapshot,
      });
    })
  );

  app.post(
    '/api/cloud/restore',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const rawBody = req.body as Record<string, unknown> | undefined;
      const incoming =
        rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)
          ? rawBody.snapshot && typeof rawBody.snapshot === 'object' && !Array.isArray(rawBody.snapshot)
            ? (rawBody.snapshot as Record<string, unknown>)
            : rawBody
          : undefined;
      if (!incoming) {
        res.status(400).json({ error: 'Valid cloud snapshot object required' });
        return;
      }
      const result = await repo.mergeTenantCloudBackup(user, incoming);
      const restoredCount = Object.values(result.restoredCounts).reduce(
        (sum, count) => sum + Number(count || 0),
        0
      );
      emitRealtimeUpdate('cloud-restored', user.companyId);
      res.json({ ok: true, restoredCount, restored: result });
    })
  );

  // ============================================================================
  // PROJECTS, DASHBOARD & SHE COMPLIANCE
  // ============================================================================

  app.get(
    '/api/projects',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const allProjects = await repo.listProjects(
        user.role === 'MASTER' ? undefined : user.role === 'ADMIN' ? user.companyId : undefined
      );
      const visibleIds = getVisibleProjectIds(user, allProjects);
      const templates = await repo.listTemplates();
      const settings = await repo.getSystemSettings();

      const projectsOut = await Promise.all(
        allProjects
          .filter((p) => visibleIds.includes(p.id))
          .map(async (p) => {
            const she = await computeSheSummaryForProjectsAsync({
              projectIds: [p.id],
              contractorId: user.role === 'CONTRACTOR' ? user.id : undefined,
              projectsList: allProjects,
              templates,
              autoExpiryEnabled: settings.autoExpiryEnabled,
              expiryWarningDays: settings.expiryWarningDays,
            });
            return {
              ...p,
              compliancePercent: she.compliancePercent,
              licenseToOperate: she.licenseToOperate,
              pendingApprovalCount: she.pendingApprovalCount,
              expiredCount: she.expiredCount,
            };
          })
      );
      res.json({ projects: projectsOut });
    })
  );

  app.get(
    '/api/dashboard',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const requestedProjectId = typeof req.query.projectId === 'string' ? req.query.projectId : '';
      const scopeCompanyId =
        user.role === 'MASTER' ? undefined : user.role === 'ADMIN' ? user.companyId : undefined;

      const [
        allProjects,
        allIncidents,
        allCapas,
        allWorkHours,
        allTasks,
        allTraining,
        allActivities,
        allAnnouncements,
        allCompanies,
        allUsers,
        templates,
        settings,
      ] = await Promise.all([
        repo.listProjects(scopeCompanyId),
        repo.listIncidents(scopeCompanyId),
        repo.listCapas(scopeCompanyId),
        repo.listWorkHours(scopeCompanyId),
        repo.listTasks(scopeCompanyId),
        repo.listTrainingStats(scopeCompanyId),
        repo.listActivities(scopeCompanyId),
        repo.listAnnouncements(),
        user.role === 'MASTER' ? repo.listCompanies() : Promise.resolve([]),
        repo.listUsers(user.role === 'MASTER' ? undefined : user.companyId),
        repo.listTemplates(),
        repo.getSystemSettings(),
      ]);

      const visibleProjectIds = getVisibleProjectIds(user, allProjects);
      const scopedProjectIds =
        requestedProjectId && visibleProjectIds.includes(requestedProjectId)
          ? [requestedProjectId]
          : visibleProjectIds;
      const scopedSet = new Set(scopedProjectIds);

      const totalVisibleWorkHours = allWorkHours
        .filter((w) => scopedSet.has(w.projectId))
        .reduce((sum, w) => sum + w.hoursWorked, 0);

      const rollingPriorBaseline =
        user.role === 'MASTER' && scopedProjectIds.length === allProjects.length
          ? 328831
          : Math.round(totalVisibleWorkHours * 2.397);
      const rollingTotalHours = rollingPriorBaseline + totalVisibleWorkHours;

      const scopedIncidents = allIncidents.filter((i) => scopedSet.has(i.projectId));
      const recordableCount = scopedIncidents.filter(
        (i) => i.category === 'RECORDABLE' || i.category === 'LOST_TIME'
      ).length;
      const lostTimeCount = scopedIncidents.filter((i) => i.category === 'LOST_TIME').length;
      const nearMiss = scopedIncidents.filter((i) => i.category === 'NEAR_MISS').length;
      const environmental = scopedIncidents.filter((i) => i.category === 'ENVIRONMENTAL').length;
      const qualityEvent = scopedIncidents.filter((i) => i.category === 'QUALITY_EVENT').length;

      const trir =
        rollingTotalHours > 0
          ? Number(((recordableCount * 200000) / rollingTotalHours).toFixed(2))
          : 0;
      const ltir =
        rollingTotalHours > 0
          ? Number(((lostTimeCount * 200000) / rollingTotalHours).toFixed(2))
          : 0;

      const scopedTasks = allTasks.filter(
        (t) => scopedSet.has(t.projectId) && t.status === 'PENDING'
      );
      const mocCount = scopedTasks.filter((t) => t.type === 'MOC').length;
      const workPermitCount = scopedTasks.filter((t) => t.type === 'WORK_PERMIT').length;

      const scopedCapas = allCapas.filter((c) => scopedSet.has(c.projectId));
      const incompleteCapas = scopedCapas.filter((c) => c.status !== 'COMPLETE');
      const today = todayIso();
      const overdueIncomplete = incompleteCapas.filter((c) => c.dueDate < today).length;
      const totalIncomplete = incompleteCapas.length;
      const overduePercent =
        totalIncomplete > 0 ? Math.round((overdueIncomplete / totalIncomplete) * 100) : 0;

      const scopedTraining = allTraining.filter((t) => scopedSet.has(t.projectId));
      const completedTraining = scopedTraining.filter((t) => t.status === 'COMPLETED').length;
      const completedPercent =
        scopedTraining.length > 0
          ? Number(((completedTraining / scopedTraining.length) * 100).toFixed(1))
          : 0;

      const sheCompliance = await computeSheSummaryForProjectsAsync({
        projectIds: scopedProjectIds,
        contractorId: user.role === 'CONTRACTOR' ? user.id : undefined,
        projectsList: allProjects,
        templates,
        autoExpiryEnabled: settings.autoExpiryEnabled,
        expiryWarningDays: settings.expiryWarningDays,
      });

      const dynamicAlerts: AnnouncementAlert[] = [...allAnnouncements];
      if (sheCompliance.expiredCount > 0 || sheCompliance.expiringSoonCount > 0) {
        dynamicAlerts.unshift({
          id: 'ann-expiry-live',
          severity: 'WARNING',
          title: 'SHE Document Expiry Alert',
          message: `${sheCompliance.expiredCount} expired document(s) and ${sheCompliance.expiringSoonCount} expiring within ${settings.expiryWarningDays} days require action.`,
          category: 'License To Operate',
          timestampLabel: 'Active now',
        });
      }

      const activeCompanies = allCompanies.filter((c) => c.status === 'ACTIVE').length;
      const companyContractors = allUsers.filter((u) => u.role === 'CONTRACTOR').length;

      const scopedActivities = allActivities.filter((a) => scopedSet.has(a.projectId));
      const auditsCompleted = scopedActivities.filter((a) => a.type === 'AUDIT_INSPECTION').length;
      const observationsLogged = scopedActivities.filter((a) => a.type === 'OBSERVATION').length;
      const safetyMeetingsCount = scopedActivities.filter((a) => a.type === 'SAFETY_MEETING').length;

      const allScopedTasks = allTasks.filter((t) => scopedSet.has(t.projectId));
      const permitsCompleted = allScopedTasks.filter((t) => t.status === 'COMPLETED').length;
      const permitsPending = scopedTasks.length;

      const auditsTarget = Math.max(4, scopedProjectIds.length * 4);
      const observationsTarget = Math.max(10, scopedProjectIds.length * 10);
      const safetyMeetingsTarget = Math.max(8, scopedProjectIds.length * 8);

      const auditScore = Math.min(100, (auditsCompleted / auditsTarget) * 100);
      const obsScore = Math.min(100, (observationsLogged / observationsTarget) * 100);
      const meetScore = Math.min(100, (safetyMeetingsCount / safetyMeetingsTarget) * 100);
      const leadingIndexScore = Number(
        (
          auditScore * 0.2 +
          obsScore * 0.2 +
          meetScore * 0.2 +
          completedPercent * 0.2 +
          sheCompliance.compliancePercent * 0.2
        ).toFixed(1)
      );

      const severityRate =
        rollingTotalHours > 0
          ? Number(((lostTimeCount * 14 * 200000) / rollingTotalHours).toFixed(2))
          : 0;
      const dartRate =
        rollingTotalHours > 0
          ? Number(
              (
                ((lostTimeCount + Math.max(0, recordableCount - lostTimeCount)) * 200000) /
                rollingTotalHours
              ).toFixed(2)
            )
          : 0;
      const incidentFrequencyRate =
        rollingTotalHours > 0
          ? Number((((recordableCount + nearMiss) * 200000) / rollingTotalHours).toFixed(2))
          : 0;

      const sortedLtiDates = scopedIncidents
        .filter((i) => i.category === 'LOST_TIME')
        .map((i) => i.dateOccurred)
        .sort()
        .reverse();
      let daysSinceLastLti = 128;
      if (sortedLtiDates[0]) {
        const diffMs = new Date(today).getTime() - new Date(sortedLtiDates[0]).getTime();
        daysSinceLastLti = Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24)));
      }

      const totalCapaCount = scopedCapas.length;
      const closedCapaCount = scopedCapas.filter((c) => c.status === 'COMPLETE').length;
      const capaClosureRatePercent =
        totalCapaCount > 0 ? Number(((closedCapaCount / totalCapaCount) * 100).toFixed(1)) : 100;
      const permitClosureRatePercent =
        allScopedTasks.length > 0
          ? Number(((permitsCompleted / allScopedTasks.length) * 100).toFixed(1))
          : 100;

      const totalProactiveActions = auditsCompleted + observationsLogged + safetyMeetingsCount;
      const totalLaggingEvents = recordableCount + nearMiss + environmental;
      const proactiveToReactiveRatio =
        totalLaggingEvents > 0
          ? Number((totalProactiveActions / totalLaggingEvents).toFixed(1))
          : totalProactiveActions;

      const recentIncidents = [...scopedIncidents]
        .sort((a, b) => (a.dateOccurred < b.dateOccurred ? 1 : -1))
        .slice(0, 8);
      const recentActivities = [...scopedActivities]
        .sort((a, b) => {
          const ka = `${a.recordedAt}T${a.recordedTime || '00:00'}`;
          const kb = `${b.recordedAt}T${b.recordedTime || '00:00'}`;
          return ka < kb ? 1 : -1;
        })
        .slice(0, 8);
      const recentWorkHours = [...allWorkHours]
        .filter((w) => scopedSet.has(w.projectId))
        .sort((a, b) => {
          const ka = `${a.submittedAt}T${a.submittedTime || '00:00'}`;
          const kb = `${b.submittedAt}T${b.submittedTime || '00:00'}`;
          return ka < kb ? 1 : -1;
        })
        .slice(0, 6);

      const summary: DashboardSummary = {
        kpis: {
          trir,
          ltir,
          nearMiss,
          environmental,
          qualityEvent,
          workHours: totalVisibleWorkHours,
        },
        tasks: {
          mocCount,
          workPermitCount,
          items: allScopedTasks,
        },
        capa: {
          overdueIncomplete,
          totalIncomplete,
          overduePercent,
          items: scopedCapas,
        },
        training: {
          completedCount: completedTraining,
          totalCount: scopedTraining.length,
          completedPercent,
          items: scopedTraining,
        },
        announcements: dynamicAlerts,
        sheCompliance,
        roleStats: {
          totalCompanies: user.role === 'MASTER' ? allCompanies.length : undefined,
          activeCompanies: user.role === 'MASTER' ? activeCompanies : undefined,
          totalProjects: visibleProjectIds.length,
          totalContractors: user.role !== 'CONTRACTOR' ? companyContractors : undefined,
          licensesExpiring: sheCompliance.expiredCount + sheCompliance.expiringSoonCount,
          overallCompliancePercent: sheCompliance.compliancePercent,
        },
        safetyKpis: {
          generatedAt: new Date().toISOString(),
          rollingTotalHours,
          daysSinceLastLti,
          proactiveToReactiveRatio,
          lagging: {
            trir,
            trirTarget: 2.5,
            ltir,
            ltirTarget: 0.5,
            dartRate,
            severityRate,
            incidentFrequencyRate,
            recordableCount,
            lostTimeCount,
            nearMissCount: nearMiss,
            environmentalCount: environmental,
            qualityEventCount: qualityEvent,
            overdueCapaCount: overdueIncomplete,
            totalIncompleteCapaCount: totalIncomplete,
            totalCapaCount,
            closedCapaCount,
            capaClosureRatePercent,
            capaOverduePercent: overduePercent,
            monthlyTrend: [
              { month: 'Jul', trir: 3.45, ltir: 0.62, incidents: 4, severity: 8.4 },
              { month: 'Aug', trir: 3.31, ltir: 0.58, incidents: 3, severity: 7.8 },
              { month: 'Sep', trir: 3.18, ltir: 0.51, incidents: 4, severity: 6.9 },
              { month: 'Oct', trir: 3.12, ltir: 0.49, incidents: 3, severity: 6.4 },
              { month: 'Nov', trir: 3.05, ltir: 0.45, incidents: 2, severity: 6.1 },
              {
                month: 'Dec',
                trir,
                ltir,
                incidents: recordableCount + nearMiss,
                severity: severityRate,
              },
            ],
            recentIncidents,
          },
          leading: {
            workHours: totalVisibleWorkHours,
            auditsCompleted,
            auditsTarget,
            observationsLogged,
            observationsTarget,
            safetyMeetingsCount,
            safetyMeetingsTarget,
            trainingCompletionPercent: completedPercent,
            trainingCompletedCount: completedTraining,
            trainingTotalCount: scopedTraining.length,
            sheCompliancePercent: sheCompliance.compliancePercent,
            permitsCompleted,
            permitsPending,
            permitClosureRatePercent,
            leadingIndexScore,
            monthlyTrend: [
              { month: 'Jul', audits: 2, observations: 5, meetings: 4, workHours: 18400 },
              { month: 'Aug', audits: 3, observations: 7, meetings: 5, workHours: 21200 },
              { month: 'Sep', audits: 3, observations: 8, meetings: 6, workHours: 22900 },
              { month: 'Oct', audits: 4, observations: 11, meetings: 7, workHours: 24500 },
              { month: 'Nov', audits: 4, observations: 12, meetings: 8, workHours: 25800 },
              {
                month: 'Dec',
                audits: auditsCompleted,
                observations: observationsLogged,
                meetings: safetyMeetingsCount,
                workHours: Math.round(totalVisibleWorkHours / 5),
              },
            ],
            recentActivities,
            recentWorkHours,
          },
        },
      };

      res.json(summary);
    })
  );

  app.get(
    '/api/she/items',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const [allProjects, templates, settings] = await Promise.all([
        repo.listProjects(user.role === 'ADMIN' ? user.companyId : undefined),
        repo.listTemplates(),
        repo.getSystemSettings(),
      ]);
      const visibleIds = getVisibleProjectIds(user, allProjects);
      const projectId =
        typeof req.query.projectId === 'string' && visibleIds.includes(req.query.projectId)
          ? req.query.projectId
          : visibleIds[0];

      if (!projectId) {
        res.json({
          items: [],
          summary: await computeSheSummaryForProjectsAsync({ projectIds: [] }),
          project: null,
          contractors: [],
          activeContractorId: '',
          totalMasterRequirements: templates.length,
        });
        return;
      }

      const project = allProjects.find((p) => p.id === projectId) || null;
      const assignedIds = project?.assignedContractorIds || [];
      const contractorUsers = (
        await Promise.all(assignedIds.map((cid) => repo.getUserById(cid)))
      )
        .filter((u): u is ServerUserRecord => Boolean(u))
        .map(sanitizeUser);

      const activeContractorId =
        user.role === 'CONTRACTOR'
          ? user.id
          : typeof req.query.contractorId === 'string' &&
            project?.assignedContractorIds.includes(req.query.contractorId)
          ? req.query.contractorId
          : project?.assignedContractorIds[0] || '';

      const items = await mergeProjectSheItemsAsync({
        projectId,
        contractorId: activeContractorId,
        templates,
        autoExpiryEnabled: settings.autoExpiryEnabled,
        project,
      });
      const summary = await computeSheSummaryForProjectsAsync({
        projectIds: [projectId],
        contractorId: activeContractorId,
        projectsList: allProjects,
        templates,
        autoExpiryEnabled: settings.autoExpiryEnabled,
        expiryWarningDays: settings.expiryWarningDays,
      });

      res.json({
        items,
        summary,
        project,
        contractors: user.role === 'CONTRACTOR' ? [] : contractorUsers,
        activeContractorId,
        totalMasterRequirements: templates.length,
      });
    })
  );

  app.get(
    '/api/she/template/:templateId',
    requireAuth,
    asyncHandler(async (req, res) => {
      const templates = await repo.listTemplates();
      const tpl = templates.find((t) => t.id === req.params.templateId);
      if (!tpl) {
        res.status(404).json({ error: 'Template not found' });
        return;
      }
      const content = [
        '========================================================================',
        'SOUTH AFRICA SHE FILE - LICENSE TO OPERATE TEMPLATE',
        '========================================================================',
        `Document Code       : ${tpl.code}`,
        `Requirement Name    : ${tpl.name}`,
        `Statutory Reference : ${tpl.regulationRef}`,
        `SHE File Section    : ${tpl.section}`,
        `Mandatory Item      : ${tpl.required ? 'YES' : 'OPTIONAL'}`,
        `Critical Gate Item  : ${
          tpl.critical ? 'YES (Blocks Site Access if Missing/Expired)' : 'NO'
        }`,
        `Validity Period     : ${
          tpl.defaultValidityDays ? `${tpl.defaultValidityDays} days` : 'Project Duration / Permanent'
        }`,
        '------------------------------------------------------------------------',
        'DESCRIPTION & AUDIT REQUIREMENTS:',
        tpl.description,
        '',
        '------------------------------------------------------------------------',
        'REQUIRED EVIDENCE CHECKLIST:',
        '[ ] Company Name & Registration Number clearly stated',
        '[ ] Project Name & Site Location entered',
        '[ ] Competent Person / Section 16(1) / 16(2) Signature & Date',
        '[ ] Valid Expiry / Renewal Date verified',
        '',
        '------------------------------------------------------------------------',
        'SIGN-OFF & VERIFICATION:',
        'Prepared By (Registered User) : _______________________  Date: ____________',
        'Reviewed By (SHE Officer)     : _______________________  Date: ____________',
        'Approved By (CR 8.1 Mgr)      : _______________________  Date: ____________',
        '========================================================================',
      ].join('\n');

      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${tpl.code}_Template.txt"`);
      res.send(content);
    })
  );

  function validateUploadedFileMagic(ext: string, buf: Buffer): boolean {
    if (ext === '.pdf') {
      return buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';
    }
    if (ext === '.png') {
      return (
        buf.length >= 8 &&
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a
      );
    }
    if (ext === '.jpg' || ext === '.jpeg') {
      return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    }
    if (ext === '.docx' || ext === '.xlsx') {
      const isZip = buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05) && (buf[3] === 0x04 || buf[3] === 0x06);
      const isOle = buf.length >= 8 && buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0;
      return isZip || isOle;
    }
    if (ext === '.txt' || ext === '.csv') {
      if (buf.includes(0x00)) return false;
      const head = buf.subarray(0, 256).toString('utf8').trimStart().toLowerCase();
      if (head.startsWith('<!doctype html') || head.startsWith('<html') || head.startsWith('<script')) {
        return false;
      }
      return true;
    }
    return false;
  }

  app.post(
    '/api/she/upload',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const allProjects = await repo.listProjects(
        user.role === 'ADMIN' ? user.companyId : undefined
      );
      const visibleIds = getVisibleProjectIds(user, allProjects);
      const projectId = String(req.body?.projectId || '');
      const templateId = String(req.body?.templateId || '');
      const fileName = String(req.body?.fileName || '').trim();
      const base64Data = String(req.body?.base64Data || '');
      const rawExpiryDate = req.body?.expiryDate ? String(req.body.expiryDate).trim() : null;
      const notes = req.body?.notes ? String(req.body.notes).slice(0, 500) : null;

      if (!visibleIds.includes(projectId)) {
        res.status(403).json({ error: 'Access Denied: project not assigned to your account' });
        return;
      }

      const project = allProjects.find((p) => p.id === projectId);
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      if (rawExpiryDate && !/^\d{4}-\d{2}-\d{2}$/.test(rawExpiryDate)) {
        res.status(400).json({ error: 'Expiry date must use YYYY-MM-DD format' });
        return;
      }
      const expiryDate = rawExpiryDate;

      const templates = await repo.listTemplates();
      const tpl = templates.find((t) => t.id === templateId);
      if (!tpl) {
        res.status(404).json({ error: 'Requirement template not found' });
        return;
      }

      const targetContractorId =
        user.role === 'CONTRACTOR'
          ? user.id
          : String(req.body?.contractorId || project.assignedContractorIds[0] || '').trim();

      if (!targetContractorId) {
        res.status(400).json({ error: 'Target Registered User is required for upload' });
        return;
      }
      if (user.role !== 'CONTRACTOR' && !project.assignedContractorIds.includes(targetContractorId)) {
        res.status(403).json({
          error: 'Target Registered User is not assigned to this project.',
        });
        return;
      }

      const allocatedIds = await repo.getAllocationTemplateIds(
        projectId,
        targetContractorId,
        project.companyId
      );
      if (!allocatedIds || !allocatedIds.includes(templateId)) {
        res.status(403).json({
          error:
            'This statutory requirement has not been allocated to this Registered User for this project.',
        });
        return;
      }

      const allowedExts = ['.pdf', '.jpg', '.jpeg', '.png', '.docx', '.xlsx', '.txt', '.csv'];
      const ext = path.extname(fileName).toLowerCase();
      if (!fileName || !allowedExts.includes(ext)) {
        res.status(400).json({ error: 'Allowed file types: PDF, JPG, PNG, DOCX, XLSX, TXT, CSV' });
        return;
      }

      const SAFE_MIME_BY_EXT: Record<string, string> = {
        '.pdf': 'application/pdf',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.png': 'image/png',
        '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        '.txt': 'text/plain; charset=utf-8',
        '.csv': 'text/csv; charset=utf-8',
      };
      const safeMimeType = SAFE_MIME_BY_EXT[ext] || 'application/octet-stream';

      const cleanedBase64 = base64Data.includes(',') ? base64Data.split(',')[1] : base64Data;
      const fileBuffer = Buffer.from(cleanedBase64, 'base64');
      if (fileBuffer.length === 0 || fileBuffer.length > 10 * 1024 * 1024) {
        res.status(400).json({ error: 'File must be between 1 byte and 10 MB' });
        return;
      }

      if (!validateUploadedFileMagic(ext, fileBuffer)) {
        res.status(400).json({
          error: `Uploaded file contents do not match expected ${ext.toUpperCase()} file signature.`,
        });
        return;
      }

      const existingStoredFiles = await repo.listStoredFiles(project.companyId);
      const { meta: storedMeta, deduplicated } = storeUploadedFileSafely({
        uploadsDir: UPLOADS_DIR,
        existingStoredFiles,
        originalName: fileName,
        mimeType: safeMimeType,
        ext,
        fileBuffer,
      });

      const savedFileMeta: ServerStoredFile = {
        ...storedMeta,
        companyId: project.companyId,
      };
      await repo.insertStoredFile(savedFileMeta);

      const nextStatus: SheItemStatus =
        user.role === 'CONTRACTOR' ? 'PENDING_APPROVAL' : 'COMPLETE';

      const rec = await repo.upsertSheUploadRecord({
        companyId: project.companyId,
        projectId,
        contractorId: targetContractorId,
        templateId,
        status: nextStatus,
        expiryDate:
          expiryDate || (tpl.defaultValidityDays ? addDaysIso(tpl.defaultValidityDays) : null),
        fileName: path.basename(fileName),
        fileMime: safeMimeType,
        fileSize: fileBuffer.length,
        storedFileId: savedFileMeta.id,
        uploadedBy: user.id,
        uploadedByName: user.name,
        uploadedAt: todayIso(),
        notes,
      });

      if (nextStatus === 'COMPLETE') {
        await repo.updateSheRecordById(rec.id, project.companyId, {
          approvedBy: user.name,
          approvedAt: todayIso(),
        });
        rec.approvedBy = user.name;
        rec.approvedAt = todayIso();
      }

      emitRealtimeUpdate('she-upload', project.companyId);
      res.json({
        record: rec,
        deduplicated,
        message:
          nextStatus === 'PENDING_APPROVAL'
            ? 'Uploaded for Administrator approval'
            : 'Uploaded and marked Complete',
      });
    })
  );

  app.get(
    '/api/she/file/:storedFileId',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const storedFileId = String(req.params.storedFileId || '');
      const meta = await repo.getStoredFileById(storedFileId);
      if (!meta) {
        res.status(404).json({ error: 'File not found' });
        return;
      }

      if (user.role !== 'MASTER') {
        if (user.role === 'ADMIN' && meta.companyId && meta.companyId !== user.companyId) {
          res.status(403).json({ error: 'Access Denied: file belongs to another company' });
          return;
        }
        const [allProjects, allRecords] = await Promise.all([
          repo.listProjects(user.role === 'ADMIN' ? user.companyId : undefined),
          repo.listSheRecords(
            user.role === 'ADMIN' ? { companyId: user.companyId } : { contractorId: user.id }
          ),
        ]);
        const visibleIds = getVisibleProjectIds(user, allProjects, true);
        const linkedRecords = allRecords.filter((r) => r.storedFileId === storedFileId);
        const authorized = linkedRecords.some(
          (r) =>
            visibleIds.includes(r.projectId) &&
            (user.role !== 'CONTRACTOR' || r.contractorId === user.id)
        );
        if (!authorized) {
          res
            .status(403)
            .json({ error: 'Access Denied: file belongs to another company or user' });
          return;
        }
      }

      const resolvedPath = path.resolve(UPLOADS_DIR, meta.diskName);
      if (!resolvedPath.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(resolvedPath)) {
        res.status(404).json({ error: 'File missing on disk' });
        return;
      }
      const inline = req.query.inline === '1';
      const fileExt = path.extname(meta.diskName || meta.originalName).toLowerCase();
      const SAFE_SERVE_MIME: Record<string, string> = {
        '.pdf': 'application/pdf',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.png': 'image/png',
        '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        '.txt': 'text/plain; charset=utf-8',
        '.csv': 'text/csv; charset=utf-8',
      };
      const resolvedMime = SAFE_SERVE_MIME[fileExt] || 'application/octet-stream';
      const canInline = ['.pdf', '.jpg', '.jpeg', '.png', '.txt', '.csv'].includes(fileExt);
      const safeName = path.basename(meta.originalName).replace(/["\r\n]/g, '_');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.setHeader('Content-Type', resolvedMime);
      res.setHeader(
        'Content-Disposition',
        `${inline && canInline ? 'inline' : 'attachment'}; filename="${safeName}"`
      );
      res.sendFile(resolvedPath);
    })
  );

  app.get(
    '/api/she/record-file/:recordId',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const recordId = String(req.params.recordId || '');
      const rec = await repo.getSheRecordById(recordId);
      if (!rec) {
        res.status(404).json({ error: 'SHE record not found' });
        return;
      }

      if (user.role !== 'MASTER') {
        const allProjects = await repo.listProjects(
          user.role === 'ADMIN' ? user.companyId : undefined
        );
        const visibleIds = getVisibleProjectIds(user, allProjects, true);
        if (
          !visibleIds.includes(rec.projectId) ||
          (user.role === 'CONTRACTOR' && rec.contractorId !== user.id)
        ) {
          res
            .status(403)
            .json({ error: 'Access Denied: record belongs to another company or user' });
          return;
        }
      }

      if (rec.storedFileId) {
        const meta = await repo.getStoredFileById(rec.storedFileId);
        if (meta) {
          const resolvedPath = path.resolve(UPLOADS_DIR, meta.diskName);
          if (resolvedPath.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(resolvedPath)) {
            const inline = req.query.inline === '1';
            const fileExt = path.extname(meta.diskName || meta.originalName).toLowerCase();
            const SAFE_SERVE_MIME: Record<string, string> = {
              '.pdf': 'application/pdf',
              '.jpg': 'image/jpeg',
              '.jpeg': 'image/jpeg',
              '.png': 'image/png',
              '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              '.txt': 'text/plain; charset=utf-8',
              '.csv': 'text/csv; charset=utf-8',
            };
            const resolvedMime = SAFE_SERVE_MIME[fileExt] || 'application/octet-stream';
            const canInline = ['.pdf', '.jpg', '.jpeg', '.png', '.txt', '.csv'].includes(fileExt);
            const safeName = path.basename(meta.originalName).replace(/["\r\n]/g, '_');
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
            res.setHeader('Content-Type', resolvedMime);
            res.setHeader(
              'Content-Disposition',
              `${inline && canInline ? 'inline' : 'attachment'}; filename="${safeName}"`
            );
            res.sendFile(resolvedPath);
            return;
          }
        }
      }

      if (!rec.fileName) {
        res.status(404).json({ error: 'No document has been submitted for this requirement yet' });
        return;
      }

      const [templates, project, contractor] = await Promise.all([
        repo.listTemplates(),
        repo.getProjectById(rec.projectId),
        repo.getUserById(rec.contractorId),
      ]);
      const tpl = templates.find((t) => t.id === rec.templateId);
      const summaryText = [
        '========================================================================',
        'THOR_ISO ESH COMPLIANCE — SUBMITTED REGISTERED USER EVIDENCE SUMMARY',
        '========================================================================',
        `Document File Name  : ${rec.fileName}`,
        `Requirement Code    : ${tpl?.code || rec.templateId}`,
        `Requirement Title   : ${tpl?.name || 'Statutory SHE Requirement'}`,
        `Statutory Reference : ${tpl?.regulationRef || 'OHSA / SA CR 2014'}`,
        `Project             : ${project ? `${project.code} — ${project.name}` : rec.projectId}`,
        `Registered User     : ${
          contractor ? `${contractor.name} (${contractor.companyName})` : rec.contractorId
        }`,
        `Submitted By        : ${rec.uploadedByName || 'Registered User'}`,
        `Submission Date     : ${rec.uploadedAt || 'N/A'}`,
        `Expiry Date         : ${rec.expiryDate || 'N/A'}`,
        `Current Status      : ${rec.status}`,
        `Uploader Notes      : ${rec.notes || 'None provided'}`,
        `Last Reviewed By    : ${rec.reviewedBy || rec.approvedBy || 'Pending Review'}`,
        '------------------------------------------------------------------------',
        'REVIEW COMMENTS LOG:',
        ...(rec.reviewComments && rec.reviewComments.length > 0
          ? rec.reviewComments.map(
              (c) =>
                `[${c.createdAt.slice(0, 16).replace('T', ' ')}] ${c.authorName} (${c.action}): ${
                  c.message
                }`
            )
          : ['No review comments recorded yet.']),
        '========================================================================',
      ].join('\n');

      const inline = req.query.inline === '1';
      const baseName = path
        .basename(rec.fileName, path.extname(rec.fileName))
        .replace(/["\r\n]/g, '_');
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `${inline ? 'inline' : 'attachment'}; filename="${baseName}_Submitted_Summary.txt"`
      );
      res.send(summaryText);
    })
  );

  async function applyAdminSheReviewDecision(
    req: AuthedRequest,
    res: Response,
    forcedDecision?: 'COMMENT' | 'REVIEW'
  ) {
    const user = req.authUser!;
    const allProjects = await repo.listProjects(
      user.role === 'ADMIN' ? user.companyId : undefined
    );
    const visibleIds = getVisibleProjectIds(user, allProjects, true);
    const projectId = String(req.body?.projectId || '');
    const templateId = String(req.body?.templateId || '');
    const rawDecision = forcedDecision || String(req.body?.decision || '').toUpperCase();
    const commentText = String(req.body?.comment ?? req.body?.reason ?? '')
      .trim()
      .slice(0, 1000);

    if (!visibleIds.includes(projectId)) {
      res.status(403).json({ error: 'Access Denied for this company project' });
      return;
    }

    const proj = allProjects.find((p) => p.id === projectId);
    if (!proj) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const contractorId = req.body?.contractorId
      ? String(req.body.contractorId)
      : proj.assignedContractorIds[0] || '';
    const projectRecords = await repo.listSheRecords({ projectIds: [projectId] });
    const existingRec = projectRecords.find(
      (r) => r.templateId === templateId && (!contractorId || r.contractorId === contractorId)
    );

    const nowIso = new Date().toISOString();

    if (!existingRec) {
      if ((rawDecision === 'COMMENT' || rawDecision === 'REVIEW' || rawDecision === 'REVIEWED') && contractorId) {
        const msg =
          rawDecision === 'COMMENT'
            ? commentText
            : commentText || 'Document reviewed by Administrator.';
        if (rawDecision === 'COMMENT' && !msg) {
          res.status(400).json({ error: 'Comment text is required' });
          return;
        }
        const entry: SheReviewComment = {
          id: `cmt-${crypto.randomUUID().slice(0, 8)}`,
          authorId: user.id,
          authorName: user.name,
          authorRole: user.role,
          action: rawDecision === 'COMMENT' ? 'COMMENT' : 'REVIEWED',
          message: msg,
          createdAt: nowIso,
        };
        const created = await repo.insertMissingSheRecordWithComment({
          companyId: proj.companyId,
          projectId,
          contractorId,
          templateId,
          comment: entry,
          reviewedBy: user.name,
          reviewedAt: nowIso,
        });
        emitRealtimeUpdate('she-review', proj.companyId);
        res.json({ record: created, comment: entry });
        return;
      }
      res.status(404).json({ error: 'SHE record not found' });
      return;
    }

    const existingComments = Array.isArray(existingRec.reviewComments)
      ? existingRec.reviewComments
      : [];
    const appendComment = (action: SheReviewAction, message: string): SheReviewComment => ({
      id: `cmt-${crypto.randomUUID().slice(0, 8)}`,
      authorId: user.id,
      authorName: user.name,
      authorRole: user.role,
      action,
      message,
      createdAt: nowIso,
    });

    let commentEntry: SheReviewComment;
    let updated: SheComplianceRecord | null = null;

    if (rawDecision === 'APPROVE') {
      commentEntry = appendComment(
        'APPROVE',
        commentText || 'Approved by Administrator after compliance review.'
      );
      updated = await repo.updateSheRecordById(existingRec.id, proj.companyId, {
        status: 'COMPLETE',
        approvedBy: user.name,
        approvedAt: todayIso(),
        rejectionReason: null,
        reviewedBy: user.name,
        reviewedAt: nowIso,
        reviewComments: [...existingComments, commentEntry].slice(-50),
      });
    } else if (rawDecision === 'REJECT') {
      if (!commentText) {
        res.status(400).json({ error: 'Rejection reason / comment is required' });
        return;
      }
      commentEntry = appendComment('REJECT', commentText);
      updated = await repo.updateSheRecordById(existingRec.id, proj.companyId, {
        status: 'MISSING',
        approvedBy: null,
        approvedAt: null,
        rejectionReason: commentText,
        reviewedBy: user.name,
        reviewedAt: nowIso,
        reviewComments: [...existingComments, commentEntry].slice(-50),
      });
    } else if (rawDecision === 'REVIEW' || rawDecision === 'REVIEWED') {
      commentEntry = appendComment(
        'REVIEWED',
        commentText || 'Document reviewed by Administrator.'
      );
      updated = await repo.updateSheRecordById(existingRec.id, proj.companyId, {
        reviewedBy: user.name,
        reviewedAt: nowIso,
        reviewComments: [...existingComments, commentEntry].slice(-50),
      });
    } else if (rawDecision === 'COMMENT') {
      if (!commentText) {
        res.status(400).json({ error: 'Comment text is required' });
        return;
      }
      commentEntry = appendComment('COMMENT', commentText);
      updated = await repo.updateSheRecordById(existingRec.id, proj.companyId, {
        reviewedBy: user.name,
        reviewedAt: nowIso,
        reviewComments: [...existingComments, commentEntry].slice(-50),
      });
    } else {
      res.status(400).json({ error: 'Decision must be APPROVE, REJECT, REVIEW, or COMMENT' });
      return;
    }

    emitRealtimeUpdate('she-review', proj.companyId);
    res.json({ record: updated || existingRec, comment: commentEntry });
  }

  app.post(
    '/api/admin/she/review',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    asyncHandler(async (req, res) => applyAdminSheReviewDecision(req, res))
  );

  app.post(
    '/api/admin/she/comment',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    asyncHandler(async (req, res) => applyAdminSheReviewDecision(req, res, 'COMMENT'))
  );

  // ============================================================================
  // ADMINISTRATOR CONSOLE & ALLOCATIONS
  // ============================================================================

  app.get(
    '/api/admin/overview',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const scopeCompanyId = user.role === 'MASTER' ? undefined : user.companyId;
      const [allCompanies, allProjects, allUsers, templates, settings, plans] = await Promise.all([
        repo.listCompanies(),
        repo.listProjects(scopeCompanyId),
        repo.listUsers(),
        repo.listTemplates(),
        repo.getSystemSettings(),
        billingEngine.getOrderedPlansFromDb('COMPANY'),
      ]);

      const companiesOut =
        user.role === 'MASTER'
          ? allCompanies
          : allCompanies.filter(
              (c) => c.id === user.companyId || c.registeredByUserId === user.id
            );
      const visibleIds = getVisibleProjectIds(user, allProjects, true);
      const visibleIdSet = new Set(visibleIds);
      const visibleProjectsList = allProjects.filter((p) => visibleIdSet.has(p.id));

      const projectsOut = await Promise.all(
        visibleProjectsList.map(async (p) => {
          const sum = await computeSheSummaryForProjectsAsync({
            projectIds: [p.id],
            projectsList: allProjects,
            templates,
            autoExpiryEnabled: settings.autoExpiryEnabled,
            expiryWarningDays: settings.expiryWarningDays,
          });
          return { ...p, ...sum };
        })
      );

      const usersOut = (
        user.role === 'MASTER'
          ? allUsers
          : allUsers
              .filter(
                (u) =>
                  u.companyId === user.companyId ||
                  (u.role === 'CONTRACTOR' &&
                    visibleProjectsList.some(
                      (p) =>
                        p.assignedContractorIds.includes(u.id) ||
                        u.assignedProjectIds.includes(p.id)
                    ))
              )
              .map((u) => ({
                ...u,
                assignedProjectIds: u.assignedProjectIds.filter((pid) => visibleIdSet.has(pid)),
              }))
      ).map(sanitizeUser);

      const allAllocatedItemsNested = await Promise.all(
        visibleIds.map(async (pid) => {
          const proj = visibleProjectsList.find((p) => p.id === pid);
          const contractors = proj?.assignedContractorIds || [];
          const projRecords = await repo.listSheRecords({ projectIds: [pid] });
          const perC = await Promise.all(
            contractors.map(async (cid) => {
              const cUser = allUsers.find((u) => u.id === cid);
              const items = await mergeProjectSheItemsAsync({
                projectId: pid,
                contractorId: cid,
                templates,
                autoExpiryEnabled: settings.autoExpiryEnabled,
                project: proj,
                records: projRecords,
              });
              return items.map((item) => ({
                ...item,
                projectName: `${proj?.name || pid} (${cUser?.companyName || cUser?.name || cid})`,
                contractorName: cUser?.name || 'Registered User',
                contractorCompany: cUser?.companyName || '',
              }));
            })
          );
          return perC.flat();
        })
      );
      const allAllocatedItems = allAllocatedItemsNested.flat();

      const pendingApprovals = allAllocatedItems.filter(
        (item) => item.effectiveStatus === 'PENDING_APPROVAL'
      );

      const statusRank: Record<string, number> = {
        PENDING_APPROVAL: 0,
        EXPIRED: 1,
        MISSING: 2,
        COMPLETE: 3,
      };
      const submittedDocuments = allAllocatedItems
        .filter(
          (item) =>
            item.effectiveStatus === 'PENDING_APPROVAL' ||
            Boolean(item.storedFileId || item.fileName) ||
            Boolean(item.reviewComments && item.reviewComments.length > 0) ||
            Boolean(item.rejectionReason)
        )
        .sort((a, b) => {
          const rankDiff = (statusRank[a.effectiveStatus] ?? 9) - (statusRank[b.effectiveStatus] ?? 9);
          if (rankDiff !== 0) return rankDiff;
          return (b.uploadedAt || '').localeCompare(a.uploadedAt || '');
        });

      res.json({
        companies: companiesOut,
        projects: projectsOut,
        users: usersOut,
        pendingApprovals,
        submittedDocuments,
        templates,
        settings,
        plans,
      });
    })
  );

  app.get(
    '/api/admin/allocations',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    asyncHandler(async (req, res) => {
      const actor = req.authUser!;
      const projectId = String(req.query.projectId || '');
      const contractorId = String(req.query.contractorId || '');
      const project = await repo.getProjectById(projectId);
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      if (actor.role === 'ADMIN' && project.companyId !== actor.companyId) {
        res.status(403).json({ error: 'Access Denied' });
        return;
      }
      const [allocatedTemplateIds, templates] = await Promise.all([
        repo.getAllocationTemplateIds(projectId, contractorId, project.companyId),
        repo.listTemplates(),
      ]);
      res.json({
        projectId,
        contractorId,
        allocatedTemplateIds,
        templates,
      });
    })
  );

  app.put(
    '/api/admin/allocations',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    asyncHandler(async (req, res) => {
      const actor = req.authUser!;
      const projectId = String(req.body?.projectId || '');
      const contractorId = String(req.body?.contractorId || '');
      const templateIds: string[] = Array.isArray(req.body?.templateIds)
        ? req.body.templateIds.map((id: unknown) => String(id))
        : [];

      const [project, contractor, templates] = await Promise.all([
        repo.getProjectById(projectId),
        repo.getUserById(contractorId),
        repo.listTemplates(),
      ]);
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      if (actor.role === 'ADMIN' && project.companyId !== actor.companyId) {
        res.status(403).json({ error: 'Access Denied' });
        return;
      }
      if (!contractor || contractor.role !== 'CONTRACTOR') {
        res.status(404).json({ error: 'Registered User account not found' });
        return;
      }
      const isAssignedToProject =
        project.assignedContractorIds.includes(contractor.id) ||
        contractor.assignedProjectIds.includes(projectId);
      if (
        actor.role === 'ADMIN' &&
        contractor.companyId !== actor.companyId &&
        !isAssignedToProject
      ) {
        res.status(403).json({
          error:
            'Access Denied: Registered User belongs to another company and is not assigned to this project',
        });
        return;
      }

      const validTemplateSet = new Set(templates.map((t) => t.id));
      const cleanIds = Array.from(
        new Set(templateIds.filter((id) => validTemplateSet.has(id)))
      );

      await repo.saveAllocationTemplateIds(projectId, contractorId, project.companyId, cleanIds);
      if (!isAssignedToProject) {
        await repo.assignContractorToProject(projectId, project.companyId, contractorId);
      }

      emitRealtimeUpdate('she-allocation', project.companyId);
      const summary = await computeSheSummaryForProjectsAsync({
        projectIds: [projectId],
        contractorId,
        templates,
      });
      res.json({
        projectId,
        contractorId,
        allocatedTemplateIds: cleanIds,
        summary,
      });
    })
  );

  app.post(
    '/api/admin/projects',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const companyId =
        user.role === 'MASTER' && req.body?.companyId
          ? String(req.body.companyId)
          : user.companyId;
      const name = String(req.body?.name || '').trim();
      const code = String(req.body?.code || '').trim();
      const location = String(req.body?.location || '').trim();
      const clientName = String(req.body?.clientName || '').trim();

      if (!name || !code) {
        res.status(400).json({ error: 'Project name and code are required' });
        return;
      }

      const [targetCompany, companyProjects, plansMap] = await Promise.all([
        repo.getCompanyById(companyId),
        repo.listProjects(companyId),
        billingEngine.getPlansMapFromDb(),
      ]);

      if (
        targetCompany?.billingStatus === 'TRIAL' &&
        targetCompany.trialEndsAt &&
        targetCompany.trialEndsAt < todayIso()
      ) {
        res.status(403).json({
          error: 'Your trial period has ended. Activate a paid package under Packages & Billing to add sites.',
        });
        return;
      }

      const subPlan =
        plansMap[(targetCompany?.subscriptionPlan || 'BASIC') as SubscriptionPlanId] ||
        plansMap.BASIC;
      const activeSitesCount = companyProjects.filter((p) => p.status !== 'INACTIVE').length;
      if (subPlan.maxSites !== null && activeSitesCount >= subPlan.maxSites) {
        res.status(403).json({
          error: `Site limit reached (${activeSitesCount}/${subPlan.maxSites}) on your ${subPlan.name}. Upgrade your package under Packages & Billing to add more sites.`,
        });
        return;
      }

      const requestedContractorIds: string[] = Array.isArray(req.body?.assignedContractorIds)
        ? Array.from(
            new Set<string>(
              req.body.assignedContractorIds
                .map((id: unknown) => String(id).trim())
                .filter(Boolean)
            )
          )
        : [];
      const companyUsers = await repo.listUsers(companyId);
      const validCompanyContractorIds = new Set(
        companyUsers
          .filter((u) => u.role === 'CONTRACTOR' && u.companyId === companyId)
          .map((u) => u.id)
      );
      if (requestedContractorIds.some((cid) => !validCompanyContractorIds.has(cid))) {
        res.status(403).json({
          error: 'Access Denied: assigned users must belong to the target company.',
        });
        return;
      }

      const newProj: Project = {
        id: `proj-${crypto.randomUUID().slice(0, 8)}`,
        companyId,
        name,
        code,
        location: location || 'South Africa',
        clientName: clientName || 'Principal Client',
        startDate: todayIso(),
        endDate: addDaysIso(365),
        assignedContractorIds: requestedContractorIds,
        status: 'ACTIVE',
      };
      const created = await repo.createProject(newProj);
      res.status(201).json({ project: created });
    })
  );

  app.patch(
    '/api/admin/projects/:projectId',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const project = await repo.getProjectById(String(req.params.projectId || ''));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      if (user.role === 'ADMIN' && project.companyId !== user.companyId) {
        res.status(403).json({ error: 'Access Denied: cannot modify another company project' });
        return;
      }

      const nextStatus = req.body?.status;
      if (
        nextStatus === 'ACTIVE' ||
        nextStatus === 'INACTIVE' ||
        nextStatus === 'COMPLETED' ||
        nextStatus === 'ON_HOLD'
      ) {
        if (project.status === 'INACTIVE' && nextStatus !== 'INACTIVE') {
          const [targetCompany, companyProjects, plansMap] = await Promise.all([
            repo.getCompanyById(project.companyId),
            repo.listProjects(project.companyId),
            billingEngine.getPlansMapFromDb(),
          ]);
          if (
            targetCompany?.billingStatus === 'TRIAL' &&
            targetCompany.trialEndsAt &&
            targetCompany.trialEndsAt < todayIso()
          ) {
            res.status(403).json({
              error: 'Your trial period has ended. Activate a paid package to reactivate this site.',
            });
            return;
          }
          const subPlan =
            plansMap[(targetCompany?.subscriptionPlan || 'BASIC') as SubscriptionPlanId] ||
            plansMap.BASIC;
          const activeSitesCount = companyProjects.filter((p) => p.status !== 'INACTIVE').length;
          if (subPlan.maxSites !== null && activeSitesCount >= subPlan.maxSites) {
            res.status(403).json({
              error: `Site limit reached (${activeSitesCount}/${subPlan.maxSites}) on your ${subPlan.name}. Upgrade your package to reactivate this site.`,
            });
            return;
          }
        }
        const updated = await repo.updateProjectStatus(project.id, project.companyId, nextStatus);
        res.json({ project: updated || project });
        return;
      }
      res.json({ project });
    })
  );

  app.delete(
    '/api/admin/projects/:projectId',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const projectId = String(req.params.projectId || '');
      const project = await repo.getProjectById(projectId);
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      if (user.role === 'ADMIN' && project.companyId !== user.companyId) {
        res.status(403).json({ error: 'Access Denied: cannot delete another company project' });
        return;
      }
      await repo.deleteProjectCascade(projectId, project.companyId);
      res.json({ ok: true, deletedProjectId: projectId });
    })
  );

  app.post(
    '/api/admin/projects/:projectId/assign',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const project = await repo.getProjectById(String(req.params.projectId || ''));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      if (user.role === 'ADMIN' && project.companyId !== user.companyId) {
        res.status(403).json({ error: 'Access Denied' });
        return;
      }
      const targetUserId = String(req.body?.userId || '').trim();
      const targetEmail = String(req.body?.email || '').trim().toLowerCase();
      const targetUser = targetUserId
        ? await repo.getUserById(targetUserId)
        : targetEmail
        ? await repo.getUserByEmail(targetEmail)
        : null;
      if (!targetUser) {
        res.status(404).json({ error: 'User not found' });
        return;
      }
      if (user.role === 'ADMIN' && targetUser.role !== 'CONTRACTOR') {
        res.status(403).json({
          error: 'Administrators can only grant project access to Registered User accounts.',
        });
        return;
      }

      const assigned = await repo.assignContractorToProject(
        project.id,
        project.companyId,
        targetUser.id
      );
      if (!assigned) {
        res.status(404).json({ error: 'Project or Registered User not found.' });
        return;
      }
      emitRealtimeUpdate('contractor-projects-updated', project.companyId);
      res.json({
        project: assigned.project || project,
        user: sanitizeUser(assigned.contractor || targetUser),
      });
    })
  );

  app.post(
    '/api/admin/contractors',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const name = String(req.body?.name || '').trim();
      const email = String(req.body?.email || '').trim().toLowerCase();
      const rawPassword = req.body?.password !== undefined ? String(req.body.password) : '';
      const companyName = String(req.body?.contractorCompany || '').trim();
      const singleProjectId = String(req.body?.projectId || '').trim();
      const requestedProjectIdsRaw = Array.isArray(req.body?.projectIds)
        ? req.body.projectIds.map((id: unknown) => String(id).trim()).filter(Boolean)
        : [];
      const mergedRequestedProjectIds = Array.from(
        new Set([...requestedProjectIdsRaw, ...(singleProjectId ? [singleProjectId] : [])])
      );
      const targetCompanyId =
        user.role === 'MASTER' && req.body?.companyId ? String(req.body.companyId) : user.companyId;

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        res.status(400).json({ error: 'Valid Registered User email address is required.' });
        return;
      }

      const validProjects: Project[] = [];
      for (const pid of mergedRequestedProjectIds) {
        const proj = await repo.getProjectById(pid);
        if (!proj) {
          res.status(404).json({ error: `Selected project (${pid}) was not found.` });
          return;
        }
        if (user.role === 'ADMIN' && proj.companyId !== user.companyId) {
          res.status(403).json({
            error: 'Access Denied: cannot assign Registered User to a project outside your company.',
          });
          return;
        }
        validProjects.push(proj);
      }

      const existingUser = await repo.getUserByEmail(email);
      if (existingUser) {
        if (existingUser.role !== 'CONTRACTOR') {
          res.status(409).json({
            error: `This email ("${email}") is already registered as a ${existingUser.role} account.`,
          });
          return;
        }
        if (validProjects.length === 0) {
          res.status(400).json({
            error: `Registered User "${email}" already exists. Select one or more sites to grant access.`,
          });
          return;
        }

        const newlyAddedProjectIds: string[] = [];
        for (const proj of validProjects) {
          if (!existingUser.assignedProjectIds.includes(proj.id)) {
            newlyAddedProjectIds.push(proj.id);
          }
          await repo.assignContractorToProject(proj.id, proj.companyId, existingUser.id);
        }
        const refreshed = (await repo.getUserById(existingUser.id)) || existingUser;
        const companyProjIds = new Set(
          (await repo.listProjects(user.role === 'ADMIN' ? user.companyId : undefined)).map(
            (p) => p.id
          )
        );
        const scopedRefreshed =
          user.role === 'ADMIN'
            ? {
                ...refreshed,
                assignedProjectIds: refreshed.assignedProjectIds.filter((pid) =>
                  companyProjIds.has(pid)
                ),
              }
            : refreshed;
        emitRealtimeUpdate('contractor-projects-updated', targetCompanyId);
        res.status(200).json({
          user: sanitizeUser(scopedRefreshed),
          grantedExistingUser: true,
          grantedProjectIds: validProjects.map((p) => p.id),
          newlyAddedProjectIds,
        });
        return;
      }

      if (name.length < 2) {
        res.status(400).json({ error: 'Full name is required (at least 2 characters).' });
        return;
      }
      const pwErr = validateStrongPassword(rawPassword);
      if (pwErr) {
        res.status(400).json({ error: `Password invalid: ${pwErr}` });
        return;
      }

      const parentCompany = await repo.getCompanyById(targetCompanyId);
      const inheritPermanentResidence = Boolean(
        parentCompany &&
          (parentCompany.permanentResidence ||
            parentCompany.paidAt ||
            parentCompany.billingStatus === 'ACTIVE')
      );

      const newContractor = await repo.createUser({
        id: `user-${crypto.randomUUID().slice(0, 8)}`,
        name,
        email,
        role: 'CONTRACTOR',
        contractorAccessMode: 'INVITED_FREE',
        companyId: targetCompanyId,
        companyName: companyName || 'Subcontractor Partner',
        jobTitle: 'Site Contractor',
        status: 'ACTIVE',
        assignedProjectIds: validProjects.map((p) => p.id),
        passwordHash: hashPassword(rawPassword),
        passwordClaimed: true,
        permanentResidence: inheritPermanentResidence,
        registeredAt: todayIso(),
      });

      for (const proj of validProjects) {
        await repo.assignContractorToProject(proj.id, proj.companyId, newContractor.id);
      }

      emitRealtimeUpdate('contractor-registered', targetCompanyId);
      res.status(201).json({
        user: sanitizeUser(newContractor),
        grantedExistingUser: false,
        grantedProjectIds: validProjects.map((p) => p.id),
        newlyAddedProjectIds: validProjects.map((p) => p.id),
      });
    })
  );

  app.put(
    '/api/admin/contractors/:userId/projects',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    asyncHandler(async (req, res) => {
      const actor = req.authUser!;
      const targetUser = await repo.getUserById(String(req.params.userId || ''));
      if (!targetUser || targetUser.role !== 'CONTRACTOR') {
        res.status(404).json({ error: 'Registered User account not found' });
        return;
      }

      const requestedIdsRaw: string[] = Array.isArray(req.body?.projectIds)
        ? Array.from(
            new Set(req.body.projectIds.map((id: unknown) => String(id).trim()).filter(Boolean))
          )
        : [];

      for (const pid of requestedIdsRaw) {
        const proj = await repo.getProjectById(pid);
        if (!proj) {
          res.status(404).json({ error: `Project (${pid}) not found` });
          return;
        }
        if (actor.role === 'ADMIN' && proj.companyId !== actor.companyId) {
          res.status(403).json({
            error:
              'Access Denied: Administrators can only manage site access for projects in their own company.',
          });
          return;
        }
      }

      const updated = await repo.setContractorProjectsForUser(
        targetUser.id,
        actor.role === 'ADMIN' ? actor.companyId : targetUser.companyId,
        requestedIdsRaw
      );
      emitRealtimeUpdate('contractor-projects-updated', actor.companyId);
      res.json({
        user: sanitizeUser(updated || targetUser),
        assignedProjectIds: updated?.assignedProjectIds || targetUser.assignedProjectIds,
      });
    })
  );

  app.patch(
    '/api/admin/users/:id/status',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    asyncHandler(async (req, res) => {
      const actor = req.authUser!;
      const target = await repo.getUserById(String(req.params.id || ''));
      if (!target) {
        res.status(404).json({ error: 'Account not found' });
        return;
      }
      if (target.id === actor.id || isMasterOwner(target)) {
        res
          .status(400)
          .json({ error: 'Cannot suspend the Master Owner or your own signed-in account' });
        return;
      }
      if (
        actor.role === 'ADMIN' &&
        (target.companyId !== actor.companyId || target.role !== 'CONTRACTOR')
      ) {
        res.status(403).json({
          error:
            'Access Denied: Company Administrators can only manage Registered User accounts in their own company',
        });
        return;
      }
      if (req.body?.status !== 'ACTIVE' && req.body?.status !== 'SUSPENDED') {
        res.status(400).json({ error: 'Valid status (ACTIVE or SUSPENDED) is required' });
        return;
      }

      const nextStatus = req.body.status as 'ACTIVE' | 'SUSPENDED';
      const updated =
        (await repo.updateUser(target.id, {
          status: nextStatus,
          ...(nextStatus === 'SUSPENDED'
            ? { tokenVersion: target.tokenVersion + 1 }
            : { autoSuspendedForNonPayment: false, suspendedReason: null }),
        })) || target;

      emitRealtimeUpdate('user-status-updated', target.companyId);
      res.json({ user: sanitizeUser(updated) });
    })
  );

  // ============================================================================
  // MASTER OWNER ADMINISTRATION, THOR-ISO FINANCE & TELEMETRY
  // ============================================================================

  const handleRegisterCompanyInside = asyncHandler(async (req, res) => {
    const name = String(req.body?.name || '').trim();
    const registrationNumber = String(req.body?.registrationNumber || '').trim();
    const industry = String(req.body?.industry || 'Construction & Engineering').trim();
    const requestedPlanId = String(req.body?.planId || 'BASIC').toUpperCase() as SubscriptionPlanId;
    const startFreeTrial = Boolean(req.body?.startFreeTrial);

    const adminName = String(req.body?.adminName || '').trim();
    const adminEmail = String(req.body?.adminEmail || '').trim().toLowerCase();
    const adminPassword = String(req.body?.adminPassword || '');

    if (name.length < 2) {
      res.status(400).json({ error: 'Company legal name is required.' });
      return;
    }

    if (adminEmail || adminName || adminPassword) {
      if (adminName.length < 2) {
        res.status(400).json({ error: 'Company Administrator full name is required.' });
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)) {
        res.status(400).json({ error: 'Valid Company Administrator email address is required.' });
        return;
      }
      const adminPwErr = validateStrongPassword(adminPassword);
      if (adminPwErr) {
        res.status(400).json({ error: `Company Administrator password invalid: ${adminPwErr}` });
        return;
      }
      if (await repo.getUserByEmail(adminEmail)) {
        res.status(409).json({ error: `Email "${adminEmail}" is already registered.` });
        return;
      }
    }

    const plansMap = await billingEngine.getPlansMapFromDb();
    const plan = plansMap[requestedPlanId] || plansMap.BASIC;
    const companyId = `comp-${crypto.randomUUID().slice(0, 8)}`;

    const company = await repo.createCompanyOnlyWithSubscription({
      companyId,
      name,
      registrationNumber: registrationNumber || '2026/000100/07',
      industry,
      plan,
      billingStatus: startFreeTrial ? 'TRIAL' : 'ACTIVE',
      billingEmail: adminEmail || `billing@${companyId}.co.za`,
    });

    if (startFreeTrial) {
      await repo.updateCompany(company.id, {
        trialStartedAt: todayIso(),
        trialEndsAt: addDaysIso(14),
        trialUsed: true,
      });
    }

    let createdAdmin: UserAccount | null = null;
    if (adminEmail) {
      const newAdmin = await repo.createUser({
        id: `user-${crypto.randomUUID().slice(0, 8)}`,
        name: adminName,
        email: adminEmail,
        role: 'ADMIN',
        contractorAccessMode: null,
        companyId: company.id,
        companyName: company.name,
        jobTitle: 'Company Administrator / SHE Manager',
        status: 'ACTIVE',
        assignedProjectIds: [],
        passwordHash: hashPassword(adminPassword),
        passwordClaimed: true,
        permanentResidence: !startFreeTrial,
        registeredAt: todayIso(),
      });
      createdAdmin = sanitizeUser(newAdmin);
    }

    emitRealtimeUpdate('company-registered', company.id);
    res.status(201).json({ company, adminUser: createdAdmin, plan });
  });

  app.post('/api/admin/companies', requireAuth, requireMasterOwner, handleRegisterCompanyInside);
  app.post('/api/master/companies', requireAuth, requireMasterOwner, handleRegisterCompanyInside);

  app.get(
    '/api/master/finance',
    requireAuth,
    requireMasterOwner,
    asyncHandler(async (_req, res) => {
      const data = await repo.getMasterFinanceDashboardData(MASTER_OWNER_EMAIL);
      res.json(data);
    })
  );

  app.get(
    '/api/master/bank-account',
    requireAuth,
    requireMasterOwner,
    asyncHandler(async (_req, res) => {
      const ownerBankAccount = await repo.getOwnerBankAccount();
      res.json({ ownerBankAccount });
    })
  );

  app.put(
    '/api/master/bank-account',
    requireAuth,
    requireMasterOwner,
    asyncHandler(async (req, res) => {
      const existing = await repo.getOwnerBankAccount();
      const accountHolderName = String(req.body?.accountHolderName || '').trim();
      const bankName = String(req.body?.bankName || '').trim();
      const branchCode = String(req.body?.branchCode || '').replace(/\s+/g, '');
      const accountNumberRaw = String(req.body?.accountNumber || '').replace(/\D/g, '');
      const accountTypeRaw = String(req.body?.accountType || 'BUSINESS_CURRENT').toUpperCase();
      const swiftCode = String(req.body?.swiftCode || '').trim().toUpperCase().slice(0, 16);
      const referencePrefixRaw = String(req.body?.referencePrefix || 'THOR-ISO')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9-]/g, '')
        .slice(0, 12);
      const payoutScheduleRaw = String(req.body?.payoutSchedule || 'IMMEDIATE').toUpperCase();
      const minimumPayoutRaw = Number(req.body?.minimumPayoutAmount ?? 0);
      const autoTransferEnabled = req.body?.autoTransferEnabled !== false;

      if (accountHolderName.length < 2 || accountHolderName.length > 120) {
        res.status(400).json({ error: 'Account holder name is required (2–120 characters).' });
        return;
      }
      if (bankName.length < 2 || bankName.length > 80) {
        res.status(400).json({ error: 'Bank name is required.' });
        return;
      }
      if (!['CHEQUE', 'SAVINGS', 'BUSINESS_CURRENT', 'TRANSMISSION'].includes(accountTypeRaw)) {
        res.status(400).json({ error: 'Valid account type is required.' });
        return;
      }
      if (!['IMMEDIATE', 'DAILY', 'WEEKLY', 'MONTHLY'].includes(payoutScheduleRaw)) {
        res.status(400).json({ error: 'Valid payout schedule is required.' });
        return;
      }
      if (!Number.isFinite(minimumPayoutRaw) || minimumPayoutRaw < 0 || minimumPayoutRaw > 1000000) {
        res
          .status(400)
          .json({ error: 'Minimum payout threshold must be between R0 and R1,000,000.' });
        return;
      }

      if (!existing && accountNumberRaw.length === 0) {
        res.status(400).json({ error: 'Enter a valid South African bank account number.' });
        return;
      }
      if (accountNumberRaw.length > 0) {
        const bankCheck = validateSouthAfricanBankAccount({
          bankName,
          branchCode,
          accountNumber: accountNumberRaw,
        });
        if (!bankCheck.valid) {
          res
            .status(400)
            .json({ error: bankCheck.reason || 'Invalid South African bank account details.' });
          return;
        }
      } else if (!/^\d{6}$/.test(branchCode)) {
        res.status(400).json({
          error: 'South African branch / universal routing code must be exactly 6 digits.',
        });
        return;
      }

      const saved = await repo.upsertOwnerBankAccount({
        accountHolderName,
        bankName,
        branchCode,
        accountType: accountTypeRaw as BankAccountType,
        accountNumberPlain: accountNumberRaw || undefined,
        accountNumberMasked:
          accountNumberRaw.length > 0
            ? maskAccountNumber(accountNumberRaw)
            : existing!.accountNumberMasked,
        accountLast4:
          accountNumberRaw.length > 0 ? accountNumberRaw.slice(-4) : existing!.accountLast4,
        swiftCode,
        referencePrefix: referencePrefixRaw || 'THOR-ISO',
        payoutSchedule: payoutScheduleRaw as PayoutSchedule,
        minimumPayoutAmount: Math.round(minimumPayoutRaw * 100) / 100,
        autoTransferEnabled,
        sessionSecret: SESSION_SECRET,
      });

      const settled = autoTransferEnabled
        ? await billingEngine.settlePendingPayoutsInDb()
        : { settledCount: 0, settledAmount: 0 };

      emitRealtimeUpdate('bank-account-updated');
      res.json({
        ownerBankAccount: saved,
        settledPendingCount: settled.settledCount,
        settledPendingAmount: settled.settledAmount,
      });
    })
  );

  app.post(
    '/api/master/finance/transactions/:txId/confirm',
    requireAuth,
    requireMasterOwner,
    asyncHandler(async (req, res) => {
      const actor = req.authUser!;
      const txRow = await repo.getPaymentTransactionByIdOrRef(String(req.params.txId || ''));
      if (!txRow) {
        res.status(404).json({ error: 'Transaction not found.' });
        return;
      }
      if (txRow.status !== 'PENDING_VERIFICATION') {
        res.status(400).json({ error: `Transaction is already ${txRow.status}.` });
        return;
      }

      const settled = await billingEngine.finalizePaymentTransactionAcid({
        txIdOrReference: txRow.id,
        verifiedByMaster: true,
        sessionSecret: SESSION_SECRET,
        actorUserId: actor.id,
        actorRole: 'MASTER',
      });
      const company = await repo.getCompanyById(settled.companyId);

      emitRealtimeUpdate('billing-updated', settled.companyId);
      res.json({
        ok: true,
        transaction: settled.transaction,
        company,
        payout: settled.payout,
      });
    })
  );

  app.post(
    '/api/master/finance/transactions/:txId/reject',
    requireAuth,
    requireMasterOwner,
    asyncHandler(async (req, res) => {
      const reason =
        String(req.body?.reason || '').trim() ||
        'Bank EFT deposit could not be matched/verified by Master Owner.';
      const rejected = await repo.rejectPendingTransactionByMaster(
        String(req.params.txId || ''),
        reason
      );
      if (!rejected) {
        res.status(404).json({ error: 'Transaction not found.' });
        return;
      }
      emitRealtimeUpdate('billing-updated', rejected.companyId);
      res.json({ ok: true, transaction: rejected });
    })
  );

  app.post(
    '/api/master/billing/run',
    requireAuth,
    requireMasterOwner,
    asyncHandler(async (req, res) => {
      const targetCompanyId = req.body?.companyId ? String(req.body.companyId) : undefined;
      const result = await billingEngine.runScheduledRenewalsAndDunningWorkflow({
        targetCompanyId,
        sessionSecret: SESSION_SECRET,
      });
      const settings = await repo.getSystemSettings();
      emitRealtimeUpdate('billing-updated', targetCompanyId);
      res.json({
        ok: true,
        ...result,
        lastAutomatedRunAt: settings.lastAutomatedBillingRunAt || new Date().toISOString(),
      });
    })
  );

  app.post(
    '/api/master/payouts/settle',
    requireAuth,
    requireMasterOwner,
    asyncHandler(async (_req, res) => {
      const bank = await repo.getOwnerBankAccount();
      if (!bank) {
        res
          .status(400)
          .json({ error: 'Register your settlement bank account before transferring pending funds.' });
        return;
      }
      const settled = await billingEngine.settlePendingPayoutsInDb();
      emitRealtimeUpdate('billing-updated');
      res.json({
        ok: true,
        ...settled,
        ownerBankAccount: bank,
      });
    })
  );

  app.put(
    '/api/master/plans/:planId',
    requireAuth,
    requireMasterOwner,
    asyncHandler(async (req, res) => {
      const planId = String(req.params.planId || '').toUpperCase() as SubscriptionPlanId;
      const plansMap = await billingEngine.getPlansMapFromDb();
      const existing = plansMap[planId];
      if (!existing) {
        res.status(404).json({ error: 'Valid package not found.' });
        return;
      }

      const name = String(req.body?.name ?? existing.name).trim();
      const monthlyPriceRaw = Number(req.body?.monthlyPrice);
      const annualPriceRaw =
        req.body?.annualPrice !== undefined
          ? Number(req.body.annualPrice)
          : Math.round(monthlyPriceRaw * 10);
      const isUnlimited = req.body?.maxSites === null || req.body?.maxSites === '';
      const maxSitesParsed = isUnlimited ? null : Number(req.body?.maxSites);
      const siteRangeLabelRaw = String(req.body?.siteRangeLabel ?? '').trim();
      const description = String(req.body?.description ?? existing.description).trim();
      const featuresRaw = Array.isArray(req.body?.features)
        ? req.body.features.map((f: unknown) => String(f).trim()).filter(Boolean)
        : existing.features;

      if (name.length < 2 || name.length > 80) {
        res.status(400).json({ error: 'Package name must be between 2 and 80 characters.' });
        return;
      }
      if (!Number.isFinite(monthlyPriceRaw) || monthlyPriceRaw < 0) {
        res.status(400).json({ error: 'Monthly price must be a valid non-negative number.' });
        return;
      }
      if (!isUnlimited && (!Number.isInteger(maxSitesParsed) || (maxSitesParsed ?? 0) < 1)) {
        res.status(400).json({ error: 'Site limit must be at least 1 site or set to Unlimited.' });
        return;
      }
      if (description.length < 4) {
        res.status(400).json({ error: 'Package description is required.' });
        return;
      }
      if (featuresRaw.length === 0) {
        res.status(400).json({ error: 'Include at least one feature for this package.' });
        return;
      }

      const cleanPrice = Math.round(monthlyPriceRaw * 100) / 100;
      const cleanMaxSites = isUnlimited ? null : (maxSitesParsed as number);
      const siteRangeLabel =
        siteRangeLabelRaw ||
        (cleanMaxSites === null
          ? 'Unlimited Sites'
          : cleanMaxSites === 1
          ? '1 Site'
          : `1–${cleanMaxSites} Sites`);

      const updatedPlan = await repo.updateSubscriptionPlanDefinition(planId, {
        name,
        siteRangeLabel,
        maxSites: cleanMaxSites,
        monthlyPrice: cleanPrice,
        annualPrice: Number.isFinite(annualPriceRaw) ? Math.round(annualPriceRaw * 100) / 100 : undefined,
        description,
        features: featuresRaw,
      });

      const plans = await billingEngine.getOrderedPlansFromDb('ALL');
      emitRealtimeUpdate('plans-updated');
      res.json({ plan: updatedPlan, plans });
    })
  );

  app.patch(
    '/api/master/companies/:id',
    requireAuth,
    requireMasterOwner,
    asyncHandler(async (req, res) => {
      const actor = req.authUser!;
      if (req.params.id === 'comp-master') {
        res.status(400).json({ error: 'Cannot suspend or alter the System Owner company.' });
        return;
      }
      let company = await repo.getCompanyById(String(req.params.id || ''));
      if (!company) {
        res.status(404).json({ error: 'Company not found' });
        return;
      }

      if (req.body?.subscriptionPlan) {
        const planId = String(req.body.subscriptionPlan).toUpperCase() as SubscriptionPlanId;
        const plansMap = await billingEngine.getPlansMapFromDb();
        const plan = plansMap[planId];
        if (!plan) {
          res.status(400).json({ error: 'Valid package is required' });
          return;
        }
        const targetCompanyId = company.id;
        company =
          (await repo.updateCompany(targetCompanyId, {
            subscriptionPlan: plan.id,
            maxSites: plan.maxSites,
            monthlyPrice: plan.monthlyPrice,
          })) || company;
        await withTenantTransaction(targetCompanyId, 'masterUpdateCompanyPlanSub', (tx) =>
          tx
            .update(subscriptions)
            .set({ planId: plan.id, updatedAt: new Date() })
            .where(eq(subscriptions.companyId, targetCompanyId))
        );
      }

      const requestedBilling = String(req.body?.billingStatus || '');
      if (['ACTIVE', 'TRIAL', 'PAST_DUE', 'CANCELLED', 'SUSPENDED'].includes(requestedBilling)) {
        if (requestedBilling === 'CANCELLED' || requestedBilling === 'SUSPENDED') {
          await billingEngine.suspendCompanyAccessForExpiredBilling({
            companyId: company.id,
            reason:
              String(req.body?.reason || '').trim() ||
              'Subscription canceled by Master Owner — accounts retained until reactivated.',
            targetStatus: requestedBilling === 'SUSPENDED' ? 'SUSPENDED' : 'CANCELLED',
            actorUserId: actor.id,
            actorRole: 'MASTER',
          });
        } else if (requestedBilling === 'ACTIVE') {
          await repo.updateCompany(company.id, {
            status: 'ACTIVE',
            billingStatus: 'ACTIVE',
            permanentResidence: true,
            paidAt: company.paidAt || new Date().toISOString(),
            canceledAt: null,
            autoSuspendedAt: null,
            autoSuspendedForNonPayment: false,
            suspensionReason: null,
          });
          await withTenantTransaction(company.id, 'masterActivateSubscription', (tx) =>
            tx
              .update(subscriptions)
              .set({
                status: 'ACTIVE',
                cancelAtPeriodEnd: false,
                gracePeriodEndsAt: null,
                updatedAt: new Date(),
              })
              .where(eq(subscriptions.companyId, company.id))
          );
        } else if (requestedBilling === 'TRIAL') {
          await repo.updateCompany(company.id, {
            status: 'ACTIVE',
            billingStatus: 'TRIAL',
            trialStartedAt: company.trialStartedAt || todayIso(),
            trialEndsAt: company.trialEndsAt || addDaysIso(14),
            autoSuspendedForNonPayment: false,
            suspensionReason: null,
            canceledAt: null,
          });
        } else if (requestedBilling === 'PAST_DUE') {
          await repo.updateCompany(company.id, { billingStatus: 'PAST_DUE' });
          await billingEngine.runScheduledRenewalsAndDunningWorkflow({
            targetCompanyId: company.id,
            sessionSecret: SESSION_SECRET,
          });
        }
      }

      if (req.body?.status === 'ACTIVE' || req.body?.status === 'SUSPENDED') {
        if (req.body.status === 'ACTIVE') {
          await repo.updateCompany(company.id, {
            status: 'ACTIVE',
            billingStatus: 'ACTIVE',
            autoSuspendedAt: null,
            autoSuspendedForNonPayment: false,
            suspensionReason: null,
          });
          const compUsers = await repo.listUsers(company.id);
          for (const u of compUsers) {
            if (!isMasterOwner(u) && u.autoSuspendedForNonPayment) {
              await repo.updateUser(u.id, {
                status: 'ACTIVE',
                autoSuspendedForNonPayment: false,
                suspendedReason: null,
              });
            }
          }
        } else {
          await billingEngine.suspendCompanyAccessForExpiredBilling({
            companyId: company.id,
            reason: String(req.body?.reason || '').trim() || 'Company suspended by Master Owner.',
            targetStatus: 'SUSPENDED',
            actorUserId: actor.id,
            actorRole: 'MASTER',
          });
        }
      }

      const refreshed = await repo.getCompanyById(company.id);
      emitRealtimeUpdate('company-updated', company.id);
      res.json({ company: refreshed || company });
    })
  );

  app.delete(
    '/api/master/companies/:id',
    requireAuth,
    requireMasterOwner,
    asyncHandler(async (req, res) => {
      const targetCompanyId = String(req.params.id || '');
      if (targetCompanyId === 'comp-master') {
        res.status(400).json({ error: 'Cannot delete System Owner company' });
        return;
      }
      const existing = await repo.getCompanyById(targetCompanyId);
      if (!existing) {
        res.status(404).json({ error: 'Company not found' });
        return;
      }

      const resDel = await repo.deleteCompanyIfNoImmutableFinancials(targetCompanyId);
      if (!resDel.deleted) {
        res.status(409).json({ error: resDel.reason });
        return;
      }

      emitRealtimeUpdate('company-deleted', targetCompanyId);
      res.json({ ok: true, deletedCompanyId: targetCompanyId });
    })
  );

  app.post(
    '/api/master/users',
    requireAuth,
    requireMasterOwner,
    asyncHandler(async (req, res) => {
      const name = String(req.body?.name || '').trim();
      const email = String(req.body?.email || '').trim().toLowerCase();
      const role = (req.body?.role || 'ADMIN') as UserRole;
      const companyId = String(req.body?.companyId || '').trim();
      const password = String(req.body?.password || '');

      if (!name || !email || !companyId || !['ADMIN', 'CONTRACTOR'].includes(role)) {
        res.status(400).json({
          error: 'Valid name, email, company, and subscriber role (ADMIN or CONTRACTOR) required',
        });
        return;
      }
      const userPwErr = validateStrongPassword(password);
      if (userPwErr) {
        res.status(400).json({ error: userPwErr });
        return;
      }
      if (await repo.getUserByEmail(email)) {
        res.status(409).json({ error: 'Email already exists' });
        return;
      }
      const company = await repo.getCompanyById(companyId);
      if (!company) {
        res.status(404).json({ error: 'Target company not found' });
        return;
      }

      const companyProjects = await repo.listProjects(companyId);
      const inheritPermanentResidence = Boolean(
        company.permanentResidence || company.paidAt || company.billingStatus === 'ACTIVE'
      );

      const newUser = await repo.createUser({
        id: `user-${crypto.randomUUID().slice(0, 8)}`,
        name,
        email,
        role,
        contractorAccessMode: role === 'CONTRACTOR' ? 'INVITED_FREE' : null,
        companyId,
        companyName: company.name,
        jobTitle: role === 'ADMIN' ? 'Company Administrator' : 'Registered User',
        status: company.status === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE',
        assignedProjectIds: role === 'ADMIN' ? companyProjects.map((p) => p.id) : [],
        passwordHash: hashPassword(password),
        passwordClaimed: true,
        permanentResidence: inheritPermanentResidence,
        autoSuspendedForNonPayment:
          company.status === 'SUSPENDED' ? Boolean(company.autoSuspendedForNonPayment) : false,
        suspendedReason:
          company.status === 'SUSPENDED' ? company.suspensionReason || null : null,
        registeredAt: todayIso(),
      });
      res.status(201).json({ user: sanitizeUser(newUser) });
    })
  );

  app.patch(
    '/api/master/users/:id',
    requireAuth,
    requireMasterOwner,
    asyncHandler(async (req, res) => {
      const target = await repo.getUserById(String(req.params.id || ''));
      if (!target) {
        res.status(404).json({ error: 'User not found' });
        return;
      }
      if (isMasterOwner(target)) {
        res.status(400).json({
          error: 'Cannot suspend or change role on the System Master Owner account.',
        });
        return;
      }

      const patch: Parameters<typeof repo.updateUser>[1] = {};
      if (req.body?.status === 'ACTIVE' || req.body?.status === 'SUSPENDED') {
        patch.status = req.body.status;
        if (req.body.status === 'SUSPENDED') {
          patch.tokenVersion = target.tokenVersion + 1;
        } else {
          patch.autoSuspendedForNonPayment = false;
          patch.suspendedReason = null;
        }
      }
      if (['ADMIN', 'CONTRACTOR'].includes(req.body?.role)) {
        patch.role = req.body.role as UserRole;
      } else if (req.body?.role === 'MASTER') {
        res.status(403).json({
          error: 'Access Denied: MASTER role cannot be assigned to another account.',
        });
        return;
      }

      const updated = (await repo.updateUser(target.id, patch)) || target;
      emitRealtimeUpdate('user-status-updated', target.companyId);
      res.json({ user: sanitizeUser(updated) });
    })
  );

  const handleDeleteUserAccount = asyncHandler(async (req, res) => {
    const actor = req.authUser!;
    if (!isMasterOwner(actor)) {
      res.status(403).json({
        error:
          'Permanent deletion of registered accounts is restricted strictly to the System Master Owner.',
      });
      return;
    }
    const targetId = String(req.params.id || '');
    if (targetId === actor.id) {
      res.status(400).json({ error: 'Cannot delete your own currently signed-in account' });
      return;
    }
    const target = await repo.getUserById(targetId);
    if (!target) {
      res.status(404).json({ error: 'Account not found' });
      return;
    }
    if (isMasterOwner(target)) {
      res.status(400).json({ error: 'Cannot delete the System Master Owner account.' });
      return;
    }

    await repo.deleteUserAndCleanup(targetId);
    emitRealtimeUpdate('user-deleted', target.companyId);
    res.json({ ok: true, deletedUserId: targetId });
  });

  app.delete('/api/admin/users/:id', requireAuth, requireRoles('MASTER', 'ADMIN'), handleDeleteUserAccount);
  app.delete('/api/master/users/:id', requireAuth, requireMasterOwner, handleDeleteUserAccount);

  app.post(
    '/api/master/templates',
    requireAuth,
    requireMasterOwner,
    asyncHandler(async (req, res) => {
      const code = String(req.body?.code || '').trim();
      const name = String(req.body?.name || '').trim();
      const regulationRef = String(req.body?.regulationRef || '').trim();
      const section = String(req.body?.section || '1. Company / Legal').trim();
      const required = Boolean(req.body?.required ?? true);
      const critical = Boolean(req.body?.critical ?? false);
      const defaultValidityDays =
        req.body?.defaultValidityDays !== undefined && req.body?.defaultValidityDays !== null
          ? Number(req.body.defaultValidityDays)
          : 365;
      const description = String(req.body?.description || '').trim();

      if (!code || !name || !regulationRef) {
        res.status(400).json({ error: 'Code, name, and regulation reference are required' });
        return;
      }

      const tpl = await repo.createTemplate({
        id: `she-${crypto.randomUUID().slice(0, 6)}`,
        code,
        name,
        regulationRef,
        section,
        required,
        critical,
        defaultValidityDays,
        description: description || name,
      });
      res.status(201).json({ template: tpl });
    })
  );

  app.put(
    '/api/master/settings',
    requireAuth,
    requireMasterOwner,
    asyncHandler(async (req, res) => {
      const cur = await repo.getSystemSettings();
      const settings = await repo.updateSystemSettings({
        platformName: String(req.body?.platformName || cur.platformName),
        autoExpiryEnabled: Boolean(req.body?.autoExpiryEnabled ?? cur.autoExpiryEnabled),
        requireAdminApprovalForContractors: Boolean(
          req.body?.requireAdminApprovalForContractors ?? cur.requireAdminApprovalForContractors
        ),
        expiryWarningDays: Number(req.body?.expiryWarningDays ?? cur.expiryWarningDays),
      });
      res.json({ settings });
    })
  );

  app.get(
    '/api/master/system/diagnostics',
    requireAuth,
    requireMasterOwner,
    asyncHandler(async (_req, res) => {
      const [counts, storedFiles] = await Promise.all([
        repo.getSystemDiagnosticsCounts(),
        repo.listStoredFiles(),
      ]);
      const storage = getDiskStorageMetrics({
        dataDir: DATA_DIR,
        dbFile: DB_FILE,
        uploadsDir: UPLOADS_DIR,
        backupsDir: BACKUPS_DIR,
        storedFiles,
      });
      const mem = process.memoryUsage();
      res.json({
        appVersion: APP_VERSION,
        schemaVersion: SCHEMA_VERSION,
        databaseEngine: 'Cloud SQL PostgreSQL 17',
        nodeVersion: process.version,
        uptimeSec: Math.round(process.uptime()),
        memoryRssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
        memoryHeapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
        versionHistory: VERSION_HISTORY,
        recordCounts: counts,
        storage,
      });
    })
  );

  app.post(
    '/api/master/system/backup',
    requireAuth,
    requireMasterOwner,
    asyncHandler(async (req, res) => {
      const reason =
        String(req.body?.reason || 'manual')
          .replace(/[^a-zA-Z0-9_-]/g, '-')
          .slice(0, 24) || 'manual';
      const snapshot = await repo.exportFullPlatformJsonSnapshot();
      const envelope = buildPortableBackupEnvelope(snapshot, reason);
      fs.mkdirSync(BACKUPS_DIR, { recursive: true });
      const fileName = `cloudsql-export-${new Date().toISOString().replace(/[:.]/g, '-')}-${reason}.json`;
      const targetPath = path.resolve(BACKUPS_DIR, fileName);
      if (!targetPath.startsWith(BACKUPS_DIR + path.sep)) {
        res.status(400).json({ error: 'Invalid backup destination path.' });
        return;
      }
      atomicWriteTextSync(targetPath, JSON.stringify(envelope, null, 2));
      res.status(201).json({
        ok: true,
        fileName,
        checksumSha256: envelope.checksumSha256,
        exportedAt: envelope.exportedAt,
        snapshot: {
          fileName,
          checksumSha256: envelope.checksumSha256,
          exportedAt: envelope.exportedAt,
        },
      });
    })
  );

  app.get(
    '/api/master/system/export',
    requireAuth,
    requireMasterOwner,
    asyncHandler(async (_req, res) => {
      const snapshot = await repo.exportFullPlatformJsonSnapshot();
      const envelope = buildPortableBackupEnvelope(snapshot, 'master-export');
      const stamp = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="thor_iso_backup_v${APP_VERSION}_${stamp}.json"`
      );
      res.send(JSON.stringify(envelope, null, 2));
    })
  );

  app.post(
    '/api/master/system/restore',
    requireAuth,
    requireMasterOwner,
    asyncHandler(async (req, res) => {
      const actor = req.authUser!;
      const payload = req.body?.archive ?? req.body;
      const verified = validatePortableBackupEnvelope(payload);
      if (verified.ok === false) {
        res.status(400).json({ error: verified.error });
        return;
      }
      const restored = await repo.mergeTenantCloudBackup(actor, verified.database);
      emitRealtimeUpdate('system-restored');
      res.json({
        ok: true,
        restoredFromAppVersion: verified.appVersion,
        restoredFromSchemaVersion: verified.schemaVersion,
        currentSchemaVersion: SCHEMA_VERSION,
        restored,
      });
    })
  );

  app.get('/api/master/system/ip-certificate', requireAuth, requireMasterOwner, (req, res) => {
    const attestation = buildDigitalIpAttestation(__dirname, SESSION_SECRET);
    const format = String(req.query.format || 'json').toLowerCase();
    const stamp = new Date().toISOString().slice(0, 10);
    if (format === 'txt') {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="THOR_ISO_IP_Ownership_Certificate_${stamp}.txt"`
      );
      res.send(formatIpCertificateText(attestation));
      return;
    }
    if (req.query.download === '1') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="THOR_ISO_IP_Ownership_Certificate_${stamp}.json"`
      );
      res.send(JSON.stringify(attestation, null, 2));
      return;
    }
    res.json(attestation);
  });

  // ============================================================================
  // OPERATIONAL EHS MODULES (Incidents, CAPAs, Work Hours, Activities, Tasks)
  // ============================================================================

  app.post(
    '/api/incidents',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const allProjects = await repo.listProjects(
        user.role === 'ADMIN' ? user.companyId : undefined
      );
      const visibleIds = getVisibleProjectIds(user, allProjects);
      const projectId = visibleIds.includes(String(req.body?.projectId))
        ? String(req.body.projectId)
        : visibleIds[0];
      const proj = allProjects.find((p) => p.id === projectId);
      const category = String(req.body?.category || 'NEAR_MISS') as IncidentCategory;
      const title = String(req.body?.title || '').trim();
      if (!title || !proj) {
        res.status(400).json({ error: 'Title and valid project are required' });
        return;
      }
      const item = await repo.insertIncident({
        id: `inc-${crypto.randomUUID().slice(0, 8)}`,
        companyId: proj.companyId,
        projectId: proj.id,
        category,
        title,
        description: String(req.body?.description || ''),
        location: String(req.body?.location || proj.location),
        dateOccurred: String(req.body?.dateOccurred || todayIso()),
        reportedBy: user.name,
        severity: (req.body?.severity || 'MEDIUM') as IncidentRecord['severity'],
        status: 'OPEN',
      });
      emitRealtimeUpdate('incident-created', proj.companyId);
      res.status(201).json({ incident: item });
    })
  );

  app.get(
    '/api/incidents',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const [allProjects, allIncidents] = await Promise.all([
        repo.listProjects(user.role === 'ADMIN' ? user.companyId : undefined),
        repo.listIncidents(user.role === 'ADMIN' ? user.companyId : undefined),
      ]);
      const visibleIds = new Set(getVisibleProjectIds(user, allProjects));
      res.json({ incidents: allIncidents.filter((i) => visibleIds.has(i.projectId)) });
    })
  );

  app.post(
    '/api/capas',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const allProjects = await repo.listProjects(
        user.role === 'ADMIN' ? user.companyId : undefined
      );
      const visibleIds = getVisibleProjectIds(user, allProjects);
      const projectId = visibleIds.includes(String(req.body?.projectId))
        ? String(req.body.projectId)
        : visibleIds[0];
      const proj = allProjects.find((p) => p.id === projectId);
      const title = String(req.body?.title || '').trim();
      if (!title || !proj) {
        res.status(400).json({ error: 'CAPA title and valid project required' });
        return;
      }
      const capa = await repo.insertCapa({
        id: `capa-${crypto.randomUUID().slice(0, 8)}`,
        companyId: proj.companyId,
        projectId: proj.id,
        title,
        source: String(req.body?.source || 'Site Observation'),
        assignedTo: String(req.body?.assignedTo || user.name),
        dueDate: String(req.body?.dueDate || addDaysIso(14)),
        status: 'OPEN',
        priority: (req.body?.priority || 'MEDIUM') as CapaRecord['priority'],
        createdAt: todayIso(),
      });
      emitRealtimeUpdate('capa-created', proj.companyId);
      res.status(201).json({ capa });
    })
  );

  app.patch(
    '/api/capas/:id',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const [allProjects, allCapas] = await Promise.all([
        repo.listProjects(user.role === 'ADMIN' ? user.companyId : undefined),
        repo.listCapas(user.role === 'ADMIN' ? user.companyId : undefined),
      ]);
      const visibleIds = new Set(getVisibleProjectIds(user, allProjects));
      const capa = allCapas.find(
        (c) => c.id === req.params.id && visibleIds.has(c.projectId)
      );
      if (!capa) {
        res.status(404).json({ error: 'CAPA not found' });
        return;
      }
      if (['OPEN', 'IN_PROGRESS', 'COMPLETE'].includes(req.body?.status)) {
        const updated = await repo.updateCapaStatus(
          capa.id,
          capa.companyId,
          req.body.status as CapaRecord['status']
        );
        emitRealtimeUpdate('capa-updated', capa.companyId);
        res.json({ capa: updated || capa });
        return;
      }
      res.json({ capa });
    })
  );

  app.post(
    '/api/work-hours',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const allProjects = await repo.listProjects(
        user.role === 'ADMIN' ? user.companyId : undefined
      );
      const visibleIds = getVisibleProjectIds(user, allProjects);
      const projectId = visibleIds.includes(String(req.body?.projectId))
        ? String(req.body.projectId)
        : visibleIds[0];
      const proj = allProjects.find((p) => p.id === projectId);
      const hoursWorked = Number(req.body?.hoursWorked || 0);
      const headcount = Number(req.body?.headcount || 1);
      const rawDate = String(req.body?.submittedAt || '').trim();
      const rawTime = String(req.body?.submittedTime || '').trim();
      const submittedAt = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : todayIso();
      const submittedTime = /^\d{2}:\d{2}$/.test(rawTime)
        ? rawTime
        : new Date().toISOString().slice(11, 16);
      if (
        !proj ||
        !Number.isFinite(hoursWorked) ||
        hoursWorked <= 0 ||
        hoursWorked > 1_000_000 ||
        !Number.isFinite(headcount) ||
        headcount < 1 ||
        headcount > 100_000
      ) {
        res.status(400).json({ error: 'Valid project, hours (1–1,000,000), and headcount (1–100,000) required' });
        return;
      }
      const log = await repo.insertWorkHours({
        id: `wh-${crypto.randomUUID().slice(0, 8)}`,
        companyId: proj.companyId,
        projectId: proj.id,
        periodLabel: String(req.body?.periodLabel || 'Dec 2026'),
        hoursWorked,
        headcount,
        submittedBy: user.name,
        submittedAt,
        submittedTime,
      });
      emitRealtimeUpdate('work-hours-submitted', proj.companyId);
      res.status(201).json({ log });
    })
  );

  app.post(
    '/api/activities',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const allProjects = await repo.listProjects(
        user.role === 'ADMIN' ? user.companyId : undefined
      );
      const visibleIds = getVisibleProjectIds(user, allProjects);
      const projectId = visibleIds.includes(String(req.body?.projectId))
        ? String(req.body.projectId)
        : visibleIds[0];
      const proj = allProjects.find((p) => p.id === projectId);
      const title = String(req.body?.title || '').trim();
      const rawDate = String(req.body?.recordedAt || '').trim();
      const rawTime = String(req.body?.recordedTime || '').trim();
      if (!proj || !title) {
        res.status(400).json({ error: 'Title and valid project required' });
        return;
      }
      const recordedAt = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : todayIso();
      const recordedTime = /^\d{2}:\d{2}$/.test(rawTime)
        ? rawTime
        : new Date().toISOString().slice(11, 16);
      const act = await repo.insertActivity({
        id: `act-${crypto.randomUUID().slice(0, 8)}`,
        companyId: proj.companyId,
        projectId: proj.id,
        type: (req.body?.type || 'OBSERVATION') as SafetyActivityLog['type'],
        title,
        details: String(req.body?.details || ''),
        recordedBy: user.name,
        recordedAt,
        recordedTime,
        scoreOrOutcome: String(req.body?.scoreOrOutcome || 'Recorded'),
      });
      emitRealtimeUpdate('activity-logged', proj.companyId);
      res.status(201).json({ activity: act });
    })
  );

  app.get(
    '/api/activities',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const [allProjects, allActivities, allWorkHours] = await Promise.all([
        repo.listProjects(user.role === 'ADMIN' ? user.companyId : undefined),
        repo.listActivities(user.role === 'ADMIN' ? user.companyId : undefined),
        repo.listWorkHours(user.role === 'ADMIN' ? user.companyId : undefined),
      ]);
      const visibleIds = new Set(getVisibleProjectIds(user, allProjects));
      res.json({
        activities: allActivities.filter((a) => visibleIds.has(a.projectId)),
        workHoursLogs: allWorkHours.filter((w) => visibleIds.has(w.projectId)),
      });
    })
  );

  app.patch(
    '/api/tasks/:id',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = req.authUser!;
      const [allProjects, allTasks] = await Promise.all([
        repo.listProjects(user.role === 'ADMIN' ? user.companyId : undefined),
        repo.listTasks(user.role === 'ADMIN' ? user.companyId : undefined),
      ]);
      const visibleIds = new Set(getVisibleProjectIds(user, allProjects));
      const task = allTasks.find(
        (t) => t.id === req.params.id && visibleIds.has(t.projectId)
      );
      if (!task) {
        res.status(404).json({ error: 'Task not found' });
        return;
      }
      if (req.body?.status === 'PENDING' || req.body?.status === 'COMPLETED') {
        const updated = await repo.updateTaskStatus(
          task.id,
          task.companyId,
          req.body.status as TaskItem['status']
        );
        emitRealtimeUpdate('task-updated', task.companyId);
        res.json({ task: updated || task });
        return;
      }
      res.json({ task });
    })
  );

  return app;
}

async function startServer() {
  const app = await buildApp({ deferBootstrap: true });
  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const hmrEnabled = process.env.DISABLE_HMR !== 'true';
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: hmrEnabled,
        ws: hmrEnabled ? { server: httpServer } : false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir, { maxAge: '1h' }));
    app.use((req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.status(404).json({ error: 'Endpoint not found' });
        return;
      }
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API endpoint not found' });
        return;
      }
      const indexPath = path.resolve(distDir, 'index.html');
      if (!fs.existsSync(indexPath)) {
        res.status(503).send('Production frontend build not found. Run npm run build first.');
        return;
      }
      res.sendFile(indexPath);
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[Express Error Guard]', err);
    if (res.headersSent) return;
    if (err instanceof DatabaseServiceError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    res.status(500).json({
      error: 'An internal server error occurred. Data remains safely persisted in Cloud SQL.',
    });
  });

  const safeRunBilling = async () => {
    try {
      await ensureBootstrapStarted();
      await billingEngine.runScheduledRenewalsAndDunningWorkflow({
        sessionSecret: SESSION_SECRET,
      });
      await billingEngine.settlePendingPayoutsInDb();
    } catch (err) {
      console.error('[Billing Cycle Guard]', err);
    }
  };

  let billingTimer: ReturnType<typeof setInterval> | null = null;
  let shuttingDown = false;
  const gracefulShutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Server] Received ${signal}. Closing SSE streams & Cloud SQL pool...`);
    if (billingTimer) clearInterval(billingTimer);
    for (const client of sseClients) {
      try {
        client.res.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
    httpServer.close(() => {
      void closeDbPool().finally(() => process.exit(0));
    });
    setTimeout(() => {
      void closeDbPool().finally(() => process.exit(0));
    }, 3000).unref();
  };

  process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.once('SIGINT', () => gracefulShutdown('SIGINT'));

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(
      `THOR_ISO ESH server v${APP_VERSION} (schema v${SCHEMA_VERSION}) + Cloud SQL PostgreSQL running on http://0.0.0.0:${PORT}`
    );
    void safeRunBilling();
    billingTimer = setInterval(() => {
      void safeRunBilling();
    }, 5 * 60 * 1000);
  });
}

const isMainModule =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule && process.env.DISABLE_AUTO_START !== 'true') {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
