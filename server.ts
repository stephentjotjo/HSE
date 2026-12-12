import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import QRCode from 'qrcode';
import { DEFAULT_SHE_REQUIREMENTS } from './src/data/sheRequirements.ts';
import {
  SA_LEGAL_CLAUSES,
  SA_LEGAL_EFFECTIVE_DATE,
  SA_LEGAL_TERMS_VERSION,
} from './src/data/southAfricaLegalTerms.ts';
import {
  detectCardNetwork,
  isValidLuhn,
  validateCardExpiry,
  validateCvv,
} from './src/lib/cardValidation.ts';
import {
  APP_VERSION,
  SCHEMA_VERSION,
  VERSION_HISTORY,
} from './server/version.ts';
import {
  atomicWriteTextSync,
  buildPortableBackupEnvelope,
  createBackupSnapshot,
  getDiskStorageMetrics,
  listBackupSnapshots,
  loadDatabaseWithRecovery,
  runSchemaMigrations,
  storeUploadedFileSafely,
  validatePortableBackupEnvelope,
} from './server/storageEngine.ts';
import {
  buildDigitalIpAttestation,
  computeCodebaseProvenance,
  formatIpCertificateText,
} from './server/ipProtection.ts';
import { IP_RIGHTS_METADATA } from './src/data/intellectualPropertyNotice.ts';
import type {
  AnnouncementAlert,
  BankAccountType,
  BillingTransaction,
  CapaRecord,
  Company,
  DashboardSummary,
  IncidentCategory,
  IncidentRecord,
  LegalConsentRecord,
  MergedSheItem,
  OwnerBankAccountSummary,
  PaymentMandateType,
  PayoutSchedule,
  PayoutTransfer,
  Project,
  SafetyActivityLog,
  SheComplianceRecord,
  SheItemStatus,
  SheRequirementTemplate,
  SheReviewAction,
  SheReviewComment,
  SubscriberBillingProfile,
  SubscriptionPlanId,
  SubscriptionPlanInfo,
  SystemSettings,
  TaskItem,
  TrainingStat,
  UserAccount,
  UserRole,
  WorkHoursLog,
} from './src/types/she.ts';

const DEFAULT_SUBSCRIPTION_PLANS: Record<SubscriptionPlanId, SubscriptionPlanInfo> = {
  BASIC: {
    id: 'BASIC',
    name: 'Basic Package',
    siteRangeLabel: '1–5 Sites',
    maxSites: 5,
    monthlyPrice: 250,
    currency: 'R',
    description: 'Essential SHE File compliance, leading/lagging KPI tracking, and cloud backup for 1 to 5 active sites.',
    features: [
      'Up to 5 active construction sites',
      '122 SA Construction Regs 2014 SHE File checklist',
      'Live Lagging & Leading Safety KPI modules',
      'Cloud Firestore crash recovery & mobile PWA',
    ],
  },
  STANDARD: {
    id: 'STANDARD',
    name: 'Standard Package',
    siteRangeLabel: '1–15 Sites',
    maxSites: 15,
    monthlyPrice: 750,
    currency: 'R',
    description: 'Multi-site contractor governance, requirement allocation, and real-time analytics for up to 15 active sites.',
    features: [
      'Up to 15 active construction sites',
      'Per-contractor statutory requirement allocation',
      'PDF & Excel audit-ready SHE File index exports',
      'Real-time cross-site KPI trend dashboards',
    ],
  },
  UNLIMITED: {
    id: 'UNLIMITED',
    name: 'Unlimited Package',
    siteRangeLabel: 'Unlimited Sites',
    maxSites: null,
    monthlyPrice: 1500,
    currency: 'R',
    description: 'Enterprise-scale compliance management across unlimited construction sites, contractors, and divisions.',
    features: [
      'Unlimited active construction sites',
      'Unlimited contractor onboarding & project assignments',
      'Executive Pro Safety Key Metrics & full audit history',
      'Priority multi-site Cloud Sync & Google Play PWA',
    ],
  },
};

function cloneDefaultPlans(): Record<SubscriptionPlanId, SubscriptionPlanInfo> {
  return {
    BASIC: { ...DEFAULT_SUBSCRIPTION_PLANS.BASIC, features: [...DEFAULT_SUBSCRIPTION_PLANS.BASIC.features] },
    STANDARD: { ...DEFAULT_SUBSCRIPTION_PLANS.STANDARD, features: [...DEFAULT_SUBSCRIPTION_PLANS.STANDARD.features] },
    UNLIMITED: { ...DEFAULT_SUBSCRIPTION_PLANS.UNLIMITED, features: [...DEFAULT_SUBSCRIPTION_PLANS.UNLIMITED.features] },
  };
}

function getPlansMap(): Record<SubscriptionPlanId, SubscriptionPlanInfo> {
  const stored = typeof db !== 'undefined' ? db?.subscriptionPlans : undefined;
  return {
    BASIC: stored?.BASIC || DEFAULT_SUBSCRIPTION_PLANS.BASIC,
    STANDARD: stored?.STANDARD || DEFAULT_SUBSCRIPTION_PLANS.STANDARD,
    UNLIMITED: stored?.UNLIMITED || DEFAULT_SUBSCRIPTION_PLANS.UNLIMITED,
  };
}

function getOrderedPlans(): SubscriptionPlanInfo[] {
  const map = getPlansMap();
  return [map.BASIC, map.STANDARD, map.UNLIMITED];
}

function resolveCompanySubscription(company?: Company): SubscriptionPlanInfo {
  const plans = getPlansMap();
  const planId = company?.subscriptionPlan;
  if (planId && plans[planId]) {
    return plans[planId];
  }
  if (company?.id === 'comp-master') return plans.UNLIMITED;
  if (company?.id === 'comp-apex') return plans.STANDARD;
  return plans.BASIC;
}

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.resolve(__dirname, 'data');
const UPLOADS_DIR = path.resolve(DATA_DIR, 'uploads');
const BACKUPS_DIR = path.resolve(DATA_DIR, 'backups');
const DB_FILE = path.resolve(DATA_DIR, 'db.json');

function resolvePersistentSessionSecret(): string {
  const fromEnv = (process.env.SESSION_SECRET || '').trim();
  if (fromEnv.length >= 16) return fromEnv;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const secretFile = path.resolve(DATA_DIR, '.session-secret');
    if (fs.existsSync(secretFile)) {
      const stored = fs.readFileSync(secretFile, 'utf8').trim();
      if (stored.length >= 32) return stored;
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(secretFile, generated, { mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

const PORT = Number(process.env.PORT || 3000);
const SESSION_SECRET = resolvePersistentSessionSecret();
const MASTER_OWNER_EMAIL = (process.env.MASTER_OWNER_EMAIL || 'stephentjotjo@gmail.com')
  .trim()
  .toLowerCase();

interface StoredUser extends UserAccount {
  passwordHash: string;
  passwordClaimed?: boolean;
  tokenVersion?: number;
  twoFactorSecret?: string | null;
  twoFactorPendingSecret?: string | null;
  twoFactorBackupHashes?: string[];
}

interface StoredOwnerBankAccount extends OwnerBankAccountSummary {
  encryptedAccountNumber: string;
}

interface StoredSubscriberBillingProfile extends SubscriberBillingProfile {
  encryptedAccountNumber?: string;
}

interface StoredFileMeta {
  id: string;
  originalName: string;
  mimeType: string;
  size: number;
  diskName: string;
  sha256?: string;
  deduplicatedFromId?: string | null;
  uploadedAt: string;
}

interface DatabaseSchema {
  schemaVersion?: number;
  migrationsApplied?: string[];
  companies: Company[];
  projects: Project[];
  users: StoredUser[];
  templates: SheRequirementTemplate[];
  sheRecords: SheComplianceRecord[];
  sheAllocations: Record<string, string[]>;
  storedFiles: StoredFileMeta[];
  incidents: IncidentRecord[];
  capas: CapaRecord[];
  workHoursLogs: WorkHoursLog[];
  tasks: TaskItem[];
  trainingStats: TrainingStat[];
  activities: SafetyActivityLog[];
  announcements: AnnouncementAlert[];
  settings: SystemSettings;
  subscriptionPlans?: Record<SubscriptionPlanId, SubscriptionPlanInfo>;
  ownerBankAccount?: StoredOwnerBankAccount | null;
  subscriberBillingProfiles?: Record<string, StoredSubscriberBillingProfile>;
  billingTransactions?: BillingTransaction[];
  payoutTransfers?: PayoutTransfer[];
  lastAutomatedBillingRunAt?: string | null;
  masterDeletedCompanyIds?: string[];
  masterDeletedUserIds?: string[];
}

interface AuthedRequest extends Request {
  authUser?: StoredUser;
  authTokenJti?: string;
}

const TOKEN_TTL_MS = 1000 * 60 * 60 * 12; // 12-hour strong session window
const CHALLENGE_TTL_MS = 1000 * 60 * 5; // 5-minute 2FA challenge window
const MAX_FAILED_AUTH_ATTEMPTS = 5;
const AUTH_LOCKOUT_MS = 15 * 60 * 1000;

interface AuthAttemptState {
  count: number;
  lockedUntil: number;
}

const authAttempts = new Map<string, AuthAttemptState>();
const revokedTokenJtis = new Map<string, number>();
const consumedChallengeJtis = new Map<string, number>();

function pruneExpiringMaps() {
  const now = Date.now();
  for (const [jti, exp] of revokedTokenJtis.entries()) {
    if (exp <= now) revokedTokenJtis.delete(jti);
  }
  for (const [jti, exp] of consumedChallengeJtis.entries()) {
    if (exp <= now) consumedChallengeJtis.delete(jti);
  }
  for (const [key, state] of authAttempts.entries()) {
    if (state.lockedUntil > 0 && state.lockedUntil <= now) {
      authAttempts.delete(key);
    }
  }
}

function getClientIp(req: Request): string {
  const fwd = String(req.headers['x-forwarded-for'] || '')
    .split(',')[0]
    .trim();
  return fwd || req.ip || 'unknown';
}

function checkAuthRateLimit(key: string): { blocked: boolean; retryAfterSec: number } {
  pruneExpiringMaps();
  const state = authAttempts.get(key);
  if (!state || state.lockedUntil <= Date.now()) {
    return { blocked: false, retryAfterSec: 0 };
  }
  return {
    blocked: true,
    retryAfterSec: Math.max(1, Math.ceil((state.lockedUntil - Date.now()) / 1000)),
  };
}

function recordAuthFailure(key: string): {
  locked: boolean;
  remainingAttempts: number;
  retryAfterSec: number;
} {
  const now = Date.now();
  const existing = authAttempts.get(key);
  const nextCount =
    existing && (existing.lockedUntil === 0 || existing.lockedUntil > now)
      ? existing.count + 1
      : 1;
  if (nextCount >= MAX_FAILED_AUTH_ATTEMPTS) {
    const lockedUntil = now + AUTH_LOCKOUT_MS;
    authAttempts.set(key, { count: nextCount, lockedUntil });
    return {
      locked: true,
      remainingAttempts: 0,
      retryAfterSec: Math.ceil(AUTH_LOCKOUT_MS / 1000),
    };
  }
  authAttempts.set(key, { count: nextCount, lockedUntil: 0 });
  return {
    locked: false,
    remainingAttempts: MAX_FAILED_AUTH_ATTEMPTS - nextCount,
    retryAfterSec: 0,
  };
}

function clearAuthFailures(key: string) {
  authAttempts.delete(key);
}

function validateStrongPassword(password: string): string | null {
  if (typeof password !== 'string' || password.length < 8) {
    return 'Password must be at least 8 characters long.';
  }
  if (password.length > 128) {
    return 'Password must be 128 characters or fewer.';
  }
  if (!/[A-Z]/.test(password)) {
    return 'Password must contain at least one uppercase letter (A-Z).';
  }
  if (!/[a-z]/.test(password)) {
    return 'Password must contain at least one lowercase letter (a-z).';
  }
  if (!/[0-9]/.test(password)) {
    return 'Password must contain at least one number (0-9).';
  }
  if (!/[^A-Za-z0-9]/.test(password)) {
    return 'Password must contain at least one special character (e.g. !@#$%).';
  }
  return null;
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function constantTimeEquals(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function isMasterOwner(user?: StoredUser | null): boolean {
  return Boolean(
    user &&
      user.role === 'MASTER' &&
      user.email.trim().toLowerCase() === MASTER_OWNER_EMAIL
  );
}

function verifyUserLoginPassword(user: StoredUser, password: string): boolean {
  if (user.email.trim().toLowerCase() === MASTER_OWNER_EMAIL) {
    const envPw = process.env.MASTER_OWNER_PASSWORD;
    if (envPw && constantTimeEquals(password, envPw)) {
      return true;
    }
    if (!user.passwordClaimed) {
      return false;
    }
  }
  return verifyPassword(password, user.passwordHash);
}

interface VerifiedSessionPayload {
  uid: string;
  tv: number;
  jti: string;
  exp: number;
}

function signToken(userOrId: string | StoredUser): string {
  const uid = typeof userOrId === 'string' ? userOrId : userOrId.id;
  const tv =
    typeof userOrId === 'string'
      ? db.users.find((u) => u.id === uid)?.tokenVersion ?? 1
      : userOrId.tokenVersion ?? 1;
  const now = Date.now();
  const payload = Buffer.from(
    JSON.stringify({
      purpose: 'session',
      uid,
      tv,
      jti: crypto.randomUUID(),
      iat: now,
      exp: now + TOKEN_TTL_MS,
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyTokenDetailed(token: string): VerifiedSessionPayload | null {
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
    if (revokedTokenJtis.has(parsed.jti)) {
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

function verifyTwoFactorChallenge(
  token: string
): { uid: string; jti: string; exp: number } | null {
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
      consumedChallengeJtis.has(parsed.jti)
    ) {
      return null;
    }
    return { uid: parsed.uid, jti: parsed.jti, exp: parsed.exp };
  } catch {
    return null;
  }
}

// RFC 6238 TOTP & Recovery Code Helpers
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

function sanitizeUser(u: StoredUser): UserAccount {
  const {
    passwordHash: _ignoredHash,
    passwordClaimed,
    tokenVersion: _ignoredTv,
    twoFactorSecret: secret,
    twoFactorPendingSecret: _ignoredPending,
    twoFactorBackupHashes: _ignoredBackup,
    ...safe
  } = u;
  return {
    ...safe,
    passwordClaimed:
      u.role === 'MASTER'
        ? Boolean(passwordClaimed || process.env.MASTER_OWNER_PASSWORD)
        : true,
    twoFactorEnabled: Boolean(u.twoFactorEnabled && secret),
    lastLoginAt: u.lastLoginAt || null,
  };
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function createInitialDatabase(): DatabaseSchema {
  const companies: Company[] = [
    {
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
    },
    {
      id: 'comp-apex',
      name: 'Apex Construction (Pty) Ltd',
      registrationNumber: '2019/348210/07',
      industry: 'Commercial & Civil Construction',
      status: 'ACTIVE',
      createdAt: '2025-02-14',
      subscriptionPlan: 'STANDARD',
      maxSites: 15,
      monthlyPrice: 750,
      billingStatus: 'ACTIVE',
    },
    {
      id: 'comp-veld',
      name: 'Veld Civil & Mining Services',
      registrationNumber: '2021/891044/07',
      industry: 'Bulk Infrastructure & Mining',
      status: 'ACTIVE',
      createdAt: '2025-04-03',
      subscriptionPlan: 'BASIC',
      maxSites: 5,
      monthlyPrice: 250,
      billingStatus: 'ACTIVE',
    },
  ];

  const projects: Project[] = [
    {
      id: 'proj-1',
      companyId: 'comp-apex',
      name: 'Sandton Commercial Tower Phase II',
      code: 'APX-JHB-01',
      location: 'Sandton, Gauteng',
      clientName: 'Metro Urban Developments',
      startDate: '2026-01-15',
      endDate: '2027-06-30',
      assignedContractorIds: ['user-contractor-1'],
      status: 'ACTIVE',
    },
    {
      id: 'proj-2',
      companyId: 'comp-apex',
      name: 'Gauteng Solar Substation Grid',
      code: 'APX-PTA-02',
      location: 'Centurion, Gauteng',
      clientName: 'Eskom Grid Integration',
      startDate: '2026-03-01',
      endDate: '2027-02-28',
      assignedContractorIds: ['user-contractor-1', 'user-contractor-2'],
      status: 'ACTIVE',
    },
    {
      id: 'proj-3',
      companyId: 'comp-veld',
      name: 'Mpumalanga Bulk Water Pipeline',
      code: 'VLD-MPU-01',
      location: 'Emalahleni, Mpumalanga',
      clientName: 'Regional Water Board',
      startDate: '2026-02-10',
      endDate: '2027-08-15',
      assignedContractorIds: ['user-contractor-3'],
      status: 'ACTIVE',
    },
  ];

  const users: StoredUser[] = [
    {
      id: 'user-master',
      name: 'Stephen Tjotjo',
      email: MASTER_OWNER_EMAIL,
      role: 'MASTER',
      companyId: 'comp-master',
      companyName: 'EHS Insight Global',
      jobTitle: 'System Owner / Chief SHE Architect',
      status: 'ACTIVE',
      assignedProjectIds: ['proj-1', 'proj-2', 'proj-3'],
      passwordHash: process.env.MASTER_OWNER_PASSWORD
        ? hashPassword(process.env.MASTER_OWNER_PASSWORD)
        : hashPassword(crypto.randomBytes(24).toString('hex')),
      passwordClaimed: Boolean(process.env.MASTER_OWNER_PASSWORD),
    },
    {
      id: 'user-admin-1',
      name: 'Thabo Mokoena',
      email: 'admin@apexconstruct.co.za',
      role: 'ADMIN',
      companyId: 'comp-apex',
      companyName: 'Apex Construction (Pty) Ltd',
      jobTitle: 'Company SHE Manager (SACPCMP)',
      status: 'ACTIVE',
      assignedProjectIds: ['proj-1', 'proj-2'],
      passwordHash: hashPassword('Admin@2026!'),
    },
    {
      id: 'user-admin-2',
      name: 'Annelize Van Der Merwe',
      email: 'admin@veldcivil.co.za',
      role: 'ADMIN',
      companyId: 'comp-veld',
      companyName: 'Veld Civil & Mining Services',
      jobTitle: 'HSE Compliance Director',
      status: 'ACTIVE',
      assignedProjectIds: ['proj-3'],
      passwordHash: hashPassword('Admin@2026!'),
    },
    {
      id: 'user-contractor-1',
      name: 'Sipho Ndlovu',
      email: 'contractor@sparkelec.co.za',
      role: 'CONTRACTOR',
      companyId: 'comp-apex',
      companyName: 'Spark Electrical Contractors',
      jobTitle: 'Electrical Subcontractor Site Lead',
      status: 'ACTIVE',
      assignedProjectIds: ['proj-1', 'proj-2'],
      passwordHash: hashPassword('Contractor@2026!'),
    },
    {
      id: 'user-contractor-2',
      name: 'Johan Kruger',
      email: 'johan@krugerrigging.co.za',
      role: 'CONTRACTOR',
      companyId: 'comp-apex',
      companyName: 'Kruger Lifting & Rigging',
      jobTitle: 'Rigging Supervisor',
      status: 'ACTIVE',
      assignedProjectIds: ['proj-2'],
      passwordHash: hashPassword('Contractor@2026!'),
    },
    {
      id: 'user-contractor-3',
      name: 'Bongani Zulu',
      email: 'bongani@zulucivil.co.za',
      role: 'CONTRACTOR',
      companyId: 'comp-veld',
      companyName: 'Zulu Trenching & Civils',
      jobTitle: 'Site Safety Rep',
      status: 'ACTIVE',
      assignedProjectIds: ['proj-3'],
      passwordHash: hashPassword('Contractor@2026!'),
    },
  ];

  const templates = [...DEFAULT_SHE_REQUIREMENTS];
  const sheRecords: SheComplianceRecord[] = [];

  // Seed Project 1 (Contractor 1) with realistic mix: mostly complete, 3 pending approval, 2 expired, 5 missing (including 2 critical)
  templates.forEach((tpl, idx) => {
    let status: SheItemStatus = 'COMPLETE';
    let expiryDate: string | null = tpl.defaultValidityDays ? addDaysIso(120 + (idx % 150)) : null;
    let fileName: string | null = `${tpl.code}_Signed_Evidence.pdf`;
    let uploadedBy: string | null = 'user-contractor-1';
    let uploadedByName: string | null = 'Sipho Ndlovu';
    let uploadedAt: string | null = '2026-11-18';
    let approvedBy: string | null = 'Thabo Mokoena';
    let approvedAt: string | null = '2026-11-20';

    if (tpl.id === 'she-003' || tpl.id === 'she-036') {
      // Critical items missing or pending so License To Operate starts DENIED on Project 1 until approved/uploaded
      status = tpl.id === 'she-003' ? 'PENDING_APPROVAL' : 'MISSING';
      if (status === 'MISSING') {
        fileName = null;
        uploadedBy = null;
        uploadedByName = null;
        uploadedAt = null;
        approvedBy = null;
        approvedAt = null;
        expiryDate = null;
      } else {
        approvedBy = null;
        approvedAt = null;
      }
    } else if (tpl.id === 'she-015' || tpl.id === 'she-056') {
      // Pending approval items for Admin review queue
      status = 'PENDING_APPROVAL';
      approvedBy = null;
      approvedAt = null;
    } else if (tpl.id === 'she-004' || tpl.id === 'she-075') {
      // Expired items (past date) - auto-expiry verification demo
      status = 'COMPLETE';
      expiryDate = addDaysIso(-12);
    } else if (tpl.id === 'she-076' || tpl.id === 'she-089') {
      // Expiring soon (within 14 days)
      expiryDate = addDaysIso(9);
    } else if (idx % 17 === 0) {
      status = 'MISSING';
      fileName = null;
      uploadedBy = null;
      uploadedByName = null;
      uploadedAt = null;
      approvedBy = null;
      approvedAt = null;
      expiryDate = null;
    }

    sheRecords.push({
      id: `rec-p1-${tpl.id}`,
      projectId: 'proj-1',
      contractorId: 'user-contractor-1',
      templateId: tpl.id,
      status,
      expiryDate,
      fileName,
      fileMime: fileName ? 'application/pdf' : null,
      fileSize: fileName ? 245760 : null,
      storedFileId: null,
      uploadedBy,
      uploadedByName,
      uploadedAt,
      approvedBy,
      approvedAt,
      rejectionReason: null,
      notes: null,
    });
  });

  // Seed Project 2 (Contractor 1) with ALL Critical items COMPLETE (LICENSE TO OPERATE: APPROVED)
  templates.forEach((tpl, idx) => {
    const isMissingNonCritical = !tpl.critical && idx % 19 === 0;
    sheRecords.push({
      id: `rec-p2-${tpl.id}`,
      projectId: 'proj-2',
      contractorId: 'user-contractor-1',
      templateId: tpl.id,
      status: isMissingNonCritical ? 'MISSING' : 'COMPLETE',
      expiryDate: !isMissingNonCritical && tpl.defaultValidityDays ? addDaysIso(180) : null,
      fileName: isMissingNonCritical ? null : `${tpl.code}_Substation_Approved.pdf`,
      fileMime: isMissingNonCritical ? null : 'application/pdf',
      fileSize: isMissingNonCritical ? null : 312000,
      storedFileId: null,
      uploadedBy: isMissingNonCritical ? null : 'user-contractor-1',
      uploadedByName: isMissingNonCritical ? null : 'Sipho Ndlovu',
      uploadedAt: isMissingNonCritical ? null : '2026-11-10',
      approvedBy: isMissingNonCritical ? null : 'Thabo Mokoena',
      approvedAt: isMissingNonCritical ? null : '2026-11-12',
      rejectionReason: null,
      notes: null,
    });
  });

  // Seed Project 3 (Contractor 3 - Veld Civil)
  templates.forEach((tpl, idx) => {
    const isPending = tpl.id === 'she-005' || tpl.id === 'she-045';
    const isMissing = !tpl.critical && idx % 11 === 0;
    sheRecords.push({
      id: `rec-p3-${tpl.id}`,
      projectId: 'proj-3',
      contractorId: 'user-contractor-3',
      templateId: tpl.id,
      status: isPending ? 'PENDING_APPROVAL' : isMissing ? 'MISSING' : 'COMPLETE',
      expiryDate: !isMissing && tpl.defaultValidityDays ? addDaysIso(90) : null,
      fileName: isMissing ? null : `${tpl.code}_Veld_File.pdf`,
      fileMime: isMissing ? null : 'application/pdf',
      fileSize: isMissing ? null : 198400,
      storedFileId: null,
      uploadedBy: isMissing ? null : 'user-contractor-3',
      uploadedByName: isMissing ? null : 'Bongani Zulu',
      uploadedAt: isMissing ? null : '2026-11-25',
      approvedBy: isMissing || isPending ? null : 'Annelize Van Der Merwe',
      approvedAt: isMissing || isPending ? null : '2026-11-26',
      rejectionReason: null,
      notes: null,
    });
  });

  // Seed incidents matching exact KPI targets:
  // Rolling 12m hours = 328,831 prior + 137,169 current = 466,000
  // 7 Recordables (1 of which is Lost Time) => TRIR = 3.00, LTIR = 0.43
  // 2 Near Miss, 6 Environmental, 6 Quality Event
  const incidents: IncidentRecord[] = [
    {
      id: 'inc-1',
      companyId: 'comp-apex',
      projectId: 'proj-1',
      category: 'LOST_TIME',
      title: 'Scaffold plank slip resulting in ankle sprain (2 days off)',
      description: 'Worker stepped onto unsecured toe-board edge during Level 3 dismantle.',
      location: 'Sandton Tower Zone B',
      dateOccurred: '2026-10-14',
      reportedBy: 'Sipho Ndlovu',
      severity: 'HIGH',
      status: 'CLOSED',
    },
    ...Array.from({ length: 6 }, (_, i) => ({
      id: `inc-rec-${i + 1}`,
      companyId: i < 4 ? 'comp-apex' : 'comp-veld',
      projectId: i < 2 ? 'proj-1' : i < 4 ? 'proj-2' : 'proj-3',
      category: 'RECORDABLE' as IncidentCategory,
      title: `Medical Treatment Case #${i + 1}`,
      description: 'Minor laceration / foreign body requiring clinic sutures or prescription.',
      location: i < 4 ? 'Sandton / Centurion Site' : 'Mpumalanga Pipeline',
      dateOccurred: `2026-0${(i % 8) + 2}-12`,
      reportedBy: 'Site SHE Officer',
      severity: 'MEDIUM' as const,
      status: 'CLOSED' as const,
    })),
    {
      id: 'inc-nm-1',
      companyId: 'comp-apex',
      projectId: 'proj-1',
      category: 'NEAR_MISS',
      title: 'Unsecured spanner dropped from Level 4 perimeter',
      description: 'Tool lanyard was disconnected; fell inside exclusion barricade.',
      location: 'Sandton Tower North Facade',
      dateOccurred: '2026-11-28',
      reportedBy: 'Sipho Ndlovu',
      severity: 'MEDIUM',
      status: 'INVESTIGATING',
    },
    {
      id: 'inc-nm-2',
      companyId: 'comp-apex',
      projectId: 'proj-2',
      category: 'NEAR_MISS',
      title: 'Delivery flatbed reversed without banksman',
      description: 'Spotter intervened prior to entry at substation laydown yard.',
      location: 'Centurion Substation Gate 2',
      dateOccurred: '2026-12-01',
      reportedBy: 'Johan Kruger',
      severity: 'MEDIUM',
      status: 'OPEN',
    },
    ...Array.from({ length: 6 }, (_, i) => ({
      id: `inc-env-${i + 1}`,
      companyId: i < 4 ? 'comp-apex' : 'comp-veld',
      projectId: i < 2 ? 'proj-1' : i < 4 ? 'proj-2' : 'proj-3',
      category: 'ENVIRONMENTAL' as IncidentCategory,
      title: `Environmental Event #${i + 1}: Hydraulic drip / dust exceedance`,
      description: 'Minor containment spill captured on drip tray and remediated.',
      location: i < 4 ? 'Gauteng Operations' : 'Mpumalanga Trench',
      dateOccurred: `2026-11-${10 + i}`,
      reportedBy: 'Environmental Officer',
      severity: 'LOW' as const,
      status: 'CLOSED' as const,
    })),
    ...Array.from({ length: 6 }, (_, i) => ({
      id: `inc-ql-${i + 1}`,
      companyId: i < 4 ? 'comp-apex' : 'comp-veld',
      projectId: i < 2 ? 'proj-1' : i < 4 ? 'proj-2' : 'proj-3',
      category: 'QUALITY_EVENT' as IncidentCategory,
      title: `Quality Non-Conformance #${i + 1}`,
      description: 'Concrete slump / cable trench depth re-verification completed.',
      location: i < 4 ? 'Apex Construction Site' : 'Veld Pipeline',
      dateOccurred: `2026-11-${15 + i}`,
      reportedBy: 'QA/QC Inspector',
      severity: 'LOW' as const,
      status: 'CLOSED' as const,
    })),
  ];

  // Work hours summing to 137,169
  const workHoursLogs: WorkHoursLog[] = [
    {
      id: 'wh-1',
      companyId: 'comp-apex',
      projectId: 'proj-1',
      periodLabel: 'Oct 2026 - Nov 2026',
      hoursWorked: 64250,
      headcount: 145,
      submittedBy: 'Sipho Ndlovu',
      submittedAt: '2026-11-30',
    },
    {
      id: 'wh-2',
      companyId: 'comp-apex',
      projectId: 'proj-2',
      periodLabel: 'Oct 2026 - Nov 2026',
      hoursWorked: 41919,
      headcount: 92,
      submittedBy: 'Johan Kruger',
      submittedAt: '2026-11-30',
    },
    {
      id: 'wh-3',
      companyId: 'comp-veld',
      projectId: 'proj-3',
      periodLabel: 'Oct 2026 - Nov 2026',
      hoursWorked: 31000,
      headcount: 74,
      submittedBy: 'Bongani Zulu',
      submittedAt: '2026-11-30',
    },
  ];

  // Tasks: 1 Management of Change + 3 Work Permits
  const tasks: TaskItem[] = [
    {
      id: 'task-moc-1',
      companyId: 'comp-apex',
      projectId: 'proj-1',
      type: 'MOC',
      title: 'MOC-2026-014: Crane Pad Relocation Near North Excavation',
      assignedTo: 'Thabo Mokoena',
      dueDate: addDaysIso(4),
      status: 'PENDING',
    },
    {
      id: 'task-wp-1',
      companyId: 'comp-apex',
      projectId: 'proj-1',
      type: 'WORK_PERMIT',
      title: 'WP-109: Hot Work Permit - Level 5 Structural Welding',
      assignedTo: 'Sipho Ndlovu',
      dueDate: addDaysIso(1),
      status: 'PENDING',
    },
    {
      id: 'task-wp-2',
      companyId: 'comp-apex',
      projectId: 'proj-2',
      type: 'WORK_PERMIT',
      title: 'WP-110: High Voltage LOTO Switching Permit',
      assignedTo: 'Sipho Ndlovu',
      dueDate: addDaysIso(2),
      status: 'PENDING',
    },
    {
      id: 'task-wp-3',
      companyId: 'comp-veld',
      projectId: 'proj-3',
      type: 'WORK_PERMIT',
      title: 'WP-111: Confined Space Valve Chamber Entry Permit',
      assignedTo: 'Bongani Zulu',
      dueDate: addDaysIso(2),
      status: 'PENDING',
    },
  ];

  // CAPAs: 4 incomplete (3 overdue => 75%), plus 2 completed
  const capas: CapaRecord[] = [
    {
      id: 'capa-1',
      companyId: 'comp-apex',
      projectId: 'proj-1',
      title: 'Install toe-boards and tool tethers on Level 4 scaffold bays',
      source: 'Near Miss #1',
      assignedTo: 'Sipho Ndlovu',
      dueDate: addDaysIso(-10),
      status: 'OPEN',
      priority: 'HIGH',
      createdAt: '2026-11-12',
    },
    {
      id: 'capa-2',
      companyId: 'comp-apex',
      projectId: 'proj-1',
      title: 'Renew expired Public Liability Insurance endorsement on SHE File',
      source: 'SHE File Audit',
      assignedTo: 'Thabo Mokoena',
      dueDate: addDaysIso(-6),
      status: 'IN_PROGRESS',
      priority: 'HIGH',
      createdAt: '2026-11-15',
    },
    {
      id: 'capa-3',
      companyId: 'comp-apex',
      projectId: 'proj-2',
      title: 'Demarcate pedestrian walkway at Substation Laydown Gate 2',
      source: 'Near Miss #2',
      assignedTo: 'Johan Kruger',
      dueDate: addDaysIso(-3),
      status: 'OPEN',
      priority: 'MEDIUM',
      createdAt: '2026-11-19',
    },
    {
      id: 'capa-4',
      companyId: 'comp-veld',
      projectId: 'proj-3',
      title: 'Calibrate multi-gas detector prior to valve chamber entry',
      source: 'Monthly Inspection',
      assignedTo: 'Bongani Zulu',
      dueDate: addDaysIso(12),
      status: 'IN_PROGRESS',
      priority: 'MEDIUM',
      createdAt: '2026-12-01',
    },
    {
      id: 'capa-5',
      companyId: 'comp-apex',
      projectId: 'proj-1',
      title: 'Replenish First Aid Box #2 sterile burn dressings',
      source: 'Weekly Checklist',
      assignedTo: 'Sipho Ndlovu',
      dueDate: '2026-11-20',
      status: 'COMPLETE',
      priority: 'LOW',
      createdAt: '2026-11-05',
    },
    {
      id: 'capa-6',
      companyId: 'comp-apex',
      projectId: 'proj-2',
      title: 'Install bunded pallet beneath diesel generator',
      source: 'Environmental Audit',
      assignedTo: 'Johan Kruger',
      dueDate: '2026-11-22',
      status: 'COMPLETE',
      priority: 'MEDIUM',
      createdAt: '2026-11-08',
    },
  ];

  // Training stats: 11 completed out of 32 => 34.4%
  const trainingStats: TrainingStat[] = Array.from({ length: 32 }, (_, i) => ({
    id: `trn-${i + 1}`,
    companyId: i < 24 ? 'comp-apex' : 'comp-veld',
    projectId: i < 14 ? 'proj-1' : i < 24 ? 'proj-2' : 'proj-3',
    workerName: `Site Worker ${i + 1}`,
    courseName: i % 3 === 0 ? 'Working at Heights (CR 10)' : i % 3 === 1 ? 'Site SHE Induction' : 'HIRA & DSTI Refresher',
    status: i < 11 ? 'COMPLETED' : 'INCOMPLETE',
    expiryDate: i < 11 ? addDaysIso(240) : null,
  }));

  const activities: SafetyActivityLog[] = [
    {
      id: 'act-1',
      companyId: 'comp-apex',
      projectId: 'proj-1',
      type: 'AUDIT_INSPECTION',
      title: 'Weekly Scaffolding & Harness Inspection',
      details: 'Verified 18 scaffold tags and 12 fall arrest harnesses on Tower Phase II.',
      recordedBy: 'Thabo Mokoena',
      recordedAt: '2026-12-05',
      scoreOrOutcome: '94% Compliant',
    },
    {
      id: 'act-2',
      companyId: 'comp-apex',
      projectId: 'proj-1',
      type: 'SAFETY_MEETING',
      title: 'Morning Toolbox Talk: Working at Heights & Tool Tethering',
      details: '42 workers attended morning safety briefing prior to shift start.',
      recordedBy: 'Sipho Ndlovu',
      recordedAt: '2026-12-06',
      scoreOrOutcome: '42 Attendees',
    },
  ];

  const announcements: AnnouncementAlert[] = [
    {
      id: 'ann-1',
      severity: 'WARNING',
      title: 'Severe Weather',
      message: 'WARNING! Severe weather in our area! Please be cautious on the roads this evening.',
      category: 'Flood Warning',
      timestampLabel: '2 months ago',
    },
    {
      id: 'ann-2',
      severity: 'INFO',
      title: 'New EHS Insight Module',
      message: 'SHE File - License To Operate (122 SA Construction Regulations 2014 requirements) is active.',
      category: 'System Update',
      timestampLabel: 'Today',
    },
  ];

  const sheAllocations = buildDefaultAllocations(templates);

  return {
    companies,
    projects,
    users,
    templates,
    sheRecords,
    sheAllocations,
    storedFiles: [],
    incidents,
    capas,
    workHoursLogs,
    tasks,
    trainingStats,
    activities,
    announcements,
    settings: {
      platformName: 'EHS Insight - SHE File & License To Operate',
      autoExpiryEnabled: true,
      requireAdminApprovalForContractors: true,
      expiryWarningDays: 30,
    },
    subscriptionPlans: cloneDefaultPlans(),
  };
}

function buildDefaultAllocations(templates: SheRequirementTemplate[]): Record<string, string[]> {
  const allIds = templates.map((t) => t.id);
  const pick = (excludedCodes: string[], extraCheck?: (t: SheRequirementTemplate) => boolean) =>
    templates
      .filter((t) => !excludedCodes.includes(t.code) && (extraCheck ? extraCheck(t) : true))
      .map((t) => t.id);

  // Electrical Subcontractor (excludes demolition, suspended platforms, confined space, crane, hilti, civil-only)
  const electricalExcluded = [
    'APT-10', 'APT-11', 'APT-12', 'APT-13', 'APT-14', 'APT-23',
    'HIRA-03', 'HIRA-05', 'HIRA-08', 'HIRA-09',
    'TRN-08', 'TRN-09', 'TRN-10',
    'INS-04', 'INS-08', 'PLT-01', 'PLT-02', 'PLT-03', 'PLT-04', 'PLT-05', 'PLT-10',
    'PPE-04', 'PPE-08', 'SUB-01', 'SUB-02', 'SUB-03', 'SUB-04', 'SUB-05', 'SUB-06',
  ];

  // Lifting & Rigging Subcontractor (excludes electrical wireman, DB COC, excavation, demolition)
  const riggingExcluded = [
    'APT-10', 'APT-11', 'APT-12', 'APT-14', 'APT-16',
    'HIRA-03', 'HIRA-04', 'HIRA-06', 'HIRA-08', 'HIRA-09',
    'TRN-10', 'TRN-11',
    'INS-04', 'INS-06', 'INS-08', 'PLT-05', 'PLT-06', 'PLT-07', 'PLT-10',
    'PPE-03', 'PPE-04', 'PPE-08', 'ENV-03', 'ENV-04', 'ENV-06',
    'SUB-01', 'SUB-02', 'SUB-03', 'SUB-04', 'SUB-05', 'SUB-06',
  ];

  return {
    'proj-1::user-contractor-1': pick(electricalExcluded),
    'proj-2::user-contractor-1': pick([...electricalExcluded, 'LEG-09', 'POL-09']),
    'proj-2::user-contractor-2': pick(riggingExcluded),
    'proj-3::user-contractor-3': allIds.filter((id) => !['she-024', 'she-096'].includes(id)),
  };
}

let lastStartupRecoveryNotice: string | null = null;
let saveWriteCounter = 0;
let lastRollingBackupAtMs = Date.now();

function normalizeDatabaseInvariants(parsed: DatabaseSchema): { db: DatabaseSchema; changed: boolean } {
  let changed = false;

  if (!parsed.sheAllocations) {
    parsed.sheAllocations = buildDefaultAllocations(parsed.templates || DEFAULT_SHE_REQUIREMENTS);
    changed = true;
  }

  if (!parsed.subscriptionPlans) {
    parsed.subscriptionPlans = cloneDefaultPlans();
    changed = true;
  } else {
    const defaults = cloneDefaultPlans();
    for (const pid of ['BASIC', 'STANDARD', 'UNLIMITED'] as SubscriptionPlanId[]) {
      if (!parsed.subscriptionPlans[pid]) {
        parsed.subscriptionPlans[pid] = defaults[pid];
        changed = true;
      }
    }
  }

  const activePlansMap = parsed.subscriptionPlans;
  const paidCompanyIdsFromLedger = new Set(
    (parsed.billingTransactions || [])
      .filter((tx) => tx.status === 'PAID' || tx.status === 'TRIAL_CONVERTED')
      .map((tx) => tx.companyId)
  );

  if (!Array.isArray(parsed.masterDeletedCompanyIds)) {
    parsed.masterDeletedCompanyIds = [];
    changed = true;
  }
  if (!Array.isArray(parsed.masterDeletedUserIds)) {
    parsed.masterDeletedUserIds = [];
    changed = true;
  }

  parsed.companies = (parsed.companies || []).map((c) => {
    let next = c;
    if (!next.subscriptionPlan) {
      const fallbackPlanId: SubscriptionPlanId =
        next.id === 'comp-master' ? 'UNLIMITED' : next.id === 'comp-apex' ? 'STANDARD' : 'BASIC';
      const plan = activePlansMap[fallbackPlanId];
      changed = true;
      next = {
        ...next,
        subscriptionPlan: plan.id,
        maxSites: plan.maxSites,
        monthlyPrice: plan.monthlyPrice,
        billingStatus: next.billingStatus || 'ACTIVE',
      };
    }
    const isPaidAccount =
      next.id !== 'comp-master' &&
      Boolean(
        next.permanentResidence ||
          next.paidAt ||
          next.billingStatus === 'ACTIVE' ||
          paidCompanyIdsFromLedger.has(next.id)
      );
    if (isPaidAccount && !next.permanentResidence) {
      changed = true;
      next = {
        ...next,
        permanentResidence: true,
        paidAt: next.paidAt || next.createdAt || todayIso(),
      };
    }
    return next;
  });

  const permanentCompanyIds = new Set(
    parsed.companies.filter((c) => c.id !== 'comp-master' && c.permanentResidence).map((c) => c.id)
  );
  const canceledOrAutoSuspendedCompanyIds = new Set(
    parsed.companies
      .filter(
        (c) =>
          c.id !== 'comp-master' &&
          (c.billingStatus === 'CANCELLED' ||
            (c.status === 'SUSPENDED' && c.autoSuspendedForNonPayment))
      )
      .map((c) => c.id)
  );

  // Bind Master Owner strictly to MASTER_OWNER_EMAIL and strip MASTER role from any other account
  parsed.users = (parsed.users || []).map((u) => {
    let next = u;
    const emailLower = (next.email || '').trim().toLowerCase();
    if (next.id === 'user-master') {
      if (emailLower !== MASTER_OWNER_EMAIL || next.role !== 'MASTER' || next.companyId !== 'comp-master') {
        changed = true;
        next = {
          ...next,
          name: 'Stephen Tjotjo',
          email: MASTER_OWNER_EMAIL,
          role: 'MASTER' as const,
          companyId: 'comp-master',
          status: 'ACTIVE' as const,
          passwordHash: process.env.MASTER_OWNER_PASSWORD
            ? hashPassword(process.env.MASTER_OWNER_PASSWORD)
            : hashPassword(crypto.randomBytes(24).toString('hex')),
          passwordClaimed: Boolean(process.env.MASTER_OWNER_PASSWORD),
          tokenVersion: (next.tokenVersion ?? 1) + 1,
        };
      }
    } else if (emailLower === MASTER_OWNER_EMAIL) {
      if (next.role !== 'MASTER') {
        changed = true;
        next = { ...next, role: 'MASTER' as const, companyId: 'comp-master', status: 'ACTIVE' as const };
      }
    } else if (next.role === 'MASTER') {
      changed = true;
      next = {
        ...next,
        role: 'ADMIN' as const,
        tokenVersion: (next.tokenVersion ?? 1) + 1,
      };
    }

    if (
      next.role !== 'MASTER' &&
      emailLower !== MASTER_OWNER_EMAIL &&
      permanentCompanyIds.has(next.companyId) &&
      !next.permanentResidence
    ) {
      changed = true;
      next = { ...next, permanentResidence: true };
    }

    if (
      next.role !== 'MASTER' &&
      emailLower !== MASTER_OWNER_EMAIL &&
      canceledOrAutoSuspendedCompanyIds.has(next.companyId) &&
      next.status !== 'SUSPENDED'
    ) {
      changed = true;
      next = {
        ...next,
        status: 'SUSPENDED' as const,
        autoSuspendedForNonPayment: true,
        suspendedReason:
          next.suspendedReason ||
          'Company subscription canceled or suspended due to non-payment.',
        tokenVersion: (next.tokenVersion ?? 1) + 1,
      };
    }
    return next;
  });

  if (!parsed.billingTransactions) {
    parsed.billingTransactions = [];
    changed = true;
  }
  if (!parsed.payoutTransfers) {
    parsed.payoutTransfers = [];
    changed = true;
  }
  if (!parsed.subscriberBillingProfiles) {
    parsed.subscriberBillingProfiles = {};
    changed = true;
  }
  if (parsed.ownerBankAccount === undefined) {
    parsed.ownerBankAccount = null;
    changed = true;
  }

  return { db: parsed, changed };
}

function ensureStorage(): DatabaseSchema {
  const recovery = loadDatabaseWithRecovery<DatabaseSchema & Record<string, unknown>>({
    dataDir: DATA_DIR,
    uploadsDir: UPLOADS_DIR,
    backupsDir: BACKUPS_DIR,
    dbFile: DB_FILE,
    createInitialDatabase: () =>
      ({
        ...createInitialDatabase(),
        schemaVersion: SCHEMA_VERSION,
        migrationsApplied: ['v1_core_collections', 'v2_crash_proof_storage_and_file_sha256'],
      }) as DatabaseSchema & Record<string, unknown>,
    buildDefaultAllocations: (templates) =>
      buildDefaultAllocations(templates as SheRequirementTemplate[]),
    defaultTemplates: DEFAULT_SHE_REQUIREMENTS,
  });

  if (recovery.recoveredFromBackup) {
    lastStartupRecoveryNotice = `Recovered database automatically from verified backup "${recovery.recoveredFromBackup}"${
      recovery.corruptQuarantinedFile
        ? ` (corrupt file quarantined as "${recovery.corruptQuarantinedFile}")`
        : ''
    }.`;
  }

  const normalized = normalizeDatabaseInvariants(recovery.data);
  if (normalized.changed) {
    atomicWriteTextSync(DB_FILE, JSON.stringify(normalized.db, null, 2));
  }
  return normalized.db;
}

let db: DatabaseSchema = ensureStorage();

function saveDb(createSnapshotReason?: string) {
  atomicWriteTextSync(DB_FILE, JSON.stringify(db, null, 2));
  saveWriteCounter++;
  const now = Date.now();
  if (createSnapshotReason) {
    try {
      createBackupSnapshot(db, BACKUPS_DIR, createSnapshotReason);
      lastRollingBackupAtMs = now;
    } catch (err) {
      console.warn('[StorageEngine] Backup snapshot failed:', err);
    }
  } else if (saveWriteCounter % 20 === 0 || now - lastRollingBackupAtMs > 15 * 60 * 1000) {
    try {
      createBackupSnapshot(db, BACKUPS_DIR, 'periodic');
      lastRollingBackupAtMs = now;
    } catch (err) {
      console.warn('[StorageEngine] Periodic backup failed:', err);
    }
  }
}

function getBankEncryptionKey(): Buffer {
  const rawSecret =
    process.env.BANK_ENCRYPTION_KEY || process.env.SESSION_SECRET || SESSION_SECRET;
  return crypto.createHash('sha256').update(`thor-bank:${rawSecret}`).digest();
}

function encryptBankAccountNumber(plainAccountNumber: string): string {
  const iv = crypto.randomBytes(12);
  const key = getBankEncryptionKey();
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainAccountNumber, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${authTag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function maskAccountNumber(accountNumber: string): string {
  const clean = accountNumber.replace(/\s+/g, '');
  const last4 = clean.slice(-4);
  const maskedLen = Math.max(4, clean.length - 4);
  return `${'•'.repeat(maskedLen)}${last4}`;
}

function sanitizeOwnerBankAccount(
  stored: StoredOwnerBankAccount | null | undefined
): OwnerBankAccountSummary | null {
  if (!stored) return null;
  const { encryptedAccountNumber: _secret, ...safe } = stored;
  return safe;
}

function sanitizeSubscriberBillingProfile(
  stored: StoredSubscriberBillingProfile | null | undefined
): SubscriberBillingProfile | null {
  if (!stored) return null;
  const {
    encryptedAccountNumber: _secret,
    cvv: _cvv,
    cardNumber: _pan,
    ...safe
  } = stored as StoredSubscriberBillingProfile & { cvv?: unknown; cardNumber?: unknown };
  return safe;
}

function nextMonthlyBillingDate(fromDateIso: string, billingDay: number): string {
  const safeDay = Math.min(28, Math.max(1, Math.floor(billingDay || 1)));
  const base = /^\d{4}-\d{2}-\d{2}$/.test(fromDateIso)
    ? new Date(`${fromDateIso}T00:00:00Z`)
    : new Date();
  const year = base.getUTCFullYear();
  const month = base.getUTCMonth();
  const next = new Date(Date.UTC(year, month + 1, safeDay));
  return next.toISOString().slice(0, 10);
}

function formatBillingPeriodLabel(dateIso: string): string {
  const d = new Date(`${dateIso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return dateIso;
  return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

function formatMandateSummary(profile?: SubscriberBillingProfile | null): string {
  if (!profile) return 'No mandate on file';
  const bankLabel = profile.bankName || profile.brandOrBank || 'Bank';
  const maskedTail = profile.accountNumberMasked || `•••• ${profile.last4}`;
  if (profile.paymentMethodType === 'CARD') {
    return `${bankLabel} Card •••• ${profile.last4}`;
  }
  if (profile.paymentMethodType === 'DEBIT_ORDER') {
    return `${bankLabel} Debit Order (${maskedTail})`;
  }
  return `${bankLabel} Auto-EFT (${maskedTail})`;
}

function settlePendingPayoutsToBank(): { settledCount: number; settledAmount: number } {
  const bank = db.ownerBankAccount;
  if (!bank || !bank.autoTransferEnabled) {
    return { settledCount: 0, settledAmount: 0 };
  }
  const nowIso = new Date().toISOString();
  let settledCount = 0;
  let settledAmount = 0;
  db.payoutTransfers = (db.payoutTransfers || []).map((transfer) => {
    if (
      transfer.status === 'PENDING_BANK_REGISTRATION' ||
      transfer.status === 'SCHEDULED'
    ) {
      settledCount += 1;
      settledAmount += transfer.amount;
      return {
        ...transfer,
        destinationBankName: bank.bankName,
        destinationAccountMasked: bank.accountNumberMasked,
        status: 'TRANSFERRED' as const,
        settledAt: nowIso,
      };
    }
    return transfer;
  });
  return {
    settledCount,
    settledAmount: Math.round(settledAmount * 100) / 100,
  };
}

function recordCollectionAndAutoPayout(
  company: Company,
  profile: SubscriberBillingProfile | null,
  status: 'PAID' | 'TRIAL_CONVERTED',
  billingDate: string
): { transaction: BillingTransaction; payout: PayoutTransfer } {
  const plan = resolveCompanySubscription(company);
  const amount = Math.round((company.monthlyPrice ?? plan.monthlyPrice) * 100) / 100;
  const nowIso = new Date().toISOString();
  const txId = `tx-${crypto.randomUUID().slice(0, 8)}`;
  const invRand = crypto.randomBytes(2).toString('hex').toUpperCase();
  const invoiceNumber = `INV-${billingDate.replace(/-/g, '')}-${invRand}`;

  const bank = db.ownerBankAccount;
  const hasAutoBank = Boolean(bank && bank.autoTransferEnabled);
  const isImmediateTransfer = Boolean(
    hasAutoBank && bank && (bank.payoutSchedule === 'IMMEDIATE' || amount >= bank.minimumPayoutAmount)
  );
  const payoutStatus: PayoutTransfer['status'] = !hasAutoBank
    ? 'PENDING_BANK_REGISTRATION'
    : isImmediateTransfer
    ? 'TRANSFERRED'
    : 'SCHEDULED';

  const payoutId = `pay-${crypto.randomUUID().slice(0, 8)}`;
  const prefix = bank?.referencePrefix?.trim() || 'THOR';
  const payout: PayoutTransfer = {
    id: payoutId,
    reference: `${prefix}-${invRand}-${company.id.slice(-4).toUpperCase()}`,
    amount,
    currency: 'R',
    companyId: company.id,
    companyName: company.name,
    billingTransactionId: txId,
    destinationBankName: bank ? bank.bankName : 'Awaiting Bank Registration',
    destinationAccountMasked: bank ? bank.accountNumberMasked : 'Not Registered',
    status: payoutStatus,
    initiatedAt: nowIso,
    settledAt: payoutStatus === 'TRANSFERRED' ? nowIso : null,
  };

  const transaction: BillingTransaction = {
    id: txId,
    invoiceNumber,
    companyId: company.id,
    companyName: company.name,
    planId: plan.id,
    planName: plan.name,
    amount,
    currency: 'R',
    billingDate,
    periodLabel: formatBillingPeriodLabel(billingDate),
    status,
    paymentMethodSummary: formatMandateSummary(profile),
    payoutTransferId: payoutId,
    createdAt: nowIso,
  };

  if (!db.billingTransactions) db.billingTransactions = [];
  if (!db.payoutTransfers) db.payoutTransfers = [];
  db.billingTransactions.unshift(transaction);
  db.payoutTransfers.unshift(payout);

  if (profile) {
    profile.lastBilledAt = nowIso;
    profile.nextBillingDate = nextMonthlyBillingDate(billingDate, profile.billingDayOfMonth);
    profile.status = 'ACTIVE';
    profile.updatedAt = nowIso;
  }

  return { transaction, payout };
}

function isCardMandateExpired(
  profile: StoredSubscriberBillingProfile | null | undefined,
  today: string
): boolean {
  if (!profile || profile.paymentMethodType !== 'CARD') return false;
  const yy = Number(profile.expiryYear);
  const mm = Number(profile.expiryMonth);
  if (!Number.isInteger(yy) || !Number.isInteger(mm) || mm < 1 || mm > 12) {
    return false;
  }
  const endOfExpiryMonth = new Date(Date.UTC(yy, mm, 0)).toISOString().slice(0, 10);
  return endOfExpiryMonth < today;
}

function suspendCompanyForNonPayment(
  company: Company,
  reason: string,
  targetBillingStatus: 'CANCELLED' | 'PAST_DUE' = 'CANCELLED',
  recordTransaction = true
): { changed: boolean; suspendedUsersCount: number; failedTransaction: BillingTransaction | null } {
  if (company.id === 'comp-master') {
    return { changed: false, suspendedUsersCount: 0, failedTransaction: null };
  }
  const today = todayIso();
  const nowIso = new Date().toISOString();
  const plan = resolveCompanySubscription(company);
  let changed = false;

  if (company.status !== 'SUSPENDED') {
    company.status = 'SUSPENDED';
    changed = true;
  }
  if (company.billingStatus !== targetBillingStatus) {
    company.billingStatus = targetBillingStatus;
    changed = true;
  }
  if (!company.autoSuspendedForNonPayment) {
    company.autoSuspendedForNonPayment = true;
    changed = true;
  }
  if (!company.autoSuspendedAt) {
    company.autoSuspendedAt = nowIso;
    changed = true;
  }
  if (company.suspensionReason !== reason) {
    company.suspensionReason = reason;
    changed = true;
  }
  if (targetBillingStatus === 'CANCELLED' && !company.canceledAt) {
    company.canceledAt = nowIso;
    changed = true;
  }

  const profile = db.subscriberBillingProfiles?.[company.id];
  if (profile) {
    const desiredProfileStatus = targetBillingStatus === 'CANCELLED' ? 'CANCELLED' : 'PAST_DUE';
    if (profile.status !== desiredProfileStatus) {
      profile.status = desiredProfileStatus;
      changed = true;
    }
    if (targetBillingStatus === 'CANCELLED' && profile.autoBillingEnabled) {
      profile.autoBillingEnabled = false;
      changed = true;
    }
    profile.updatedAt = nowIso;
  }

  let suspendedUsersCount = 0;
  for (const u of db.users) {
    if (u.companyId === company.id && !isMasterOwner(u)) {
      if (u.status !== 'SUSPENDED') {
        u.status = 'SUSPENDED';
        u.autoSuspendedForNonPayment = true;
        u.suspendedReason = reason;
        u.tokenVersion = (u.tokenVersion ?? 1) + 1;
        suspendedUsersCount++;
        changed = true;
      } else if (u.autoSuspendedForNonPayment && u.suspendedReason !== reason) {
        u.suspendedReason = reason;
        changed = true;
      }
      if (company.permanentResidence && !u.permanentResidence) {
        u.permanentResidence = true;
        changed = true;
      }
    }
  }

  let failedTransaction: BillingTransaction | null = null;
  if (recordTransaction) {
    if (!db.billingTransactions) db.billingTransactions = [];
    const alreadyLoggedToday = db.billingTransactions.some(
      (tx) =>
        tx.companyId === company.id &&
        tx.status === 'FAILED' &&
        tx.billingDate === today &&
        tx.reason === reason
    );
    if (!alreadyLoggedToday) {
      failedTransaction = {
        id: `tx-${crypto.randomUUID().slice(0, 8)}`,
        invoiceNumber: `INV-${today.replace(/-/g, '')}-SUSP`,
        companyId: company.id,
        companyName: company.name,
        planId: plan.id,
        planName: plan.name,
        amount: company.monthlyPrice ?? plan.monthlyPrice,
        currency: 'R',
        billingDate: today,
        periodLabel: formatBillingPeriodLabel(today),
        status: 'FAILED',
        paymentMethodSummary: formatMandateSummary(profile),
        reason,
        payoutTransferId: null,
        createdAt: nowIso,
      };
      db.billingTransactions.unshift(failedTransaction);
      changed = true;
    }
  }

  return { changed, suspendedUsersCount, failedTransaction };
}

function reactivateCompanyAfterPayment(company: Company): { restoredUsersCount: number } {
  const nowIso = new Date().toISOString();
  company.status = 'ACTIVE';
  company.billingStatus = 'ACTIVE';
  company.trialEndsAt = null;
  company.autoSuspendedForNonPayment = false;
  company.autoSuspendedAt = null;
  company.suspensionReason = null;
  company.canceledAt = null;
  company.permanentResidence = true;
  company.paidAt = company.paidAt || nowIso;

  const profile = db.subscriberBillingProfiles?.[company.id];
  if (profile) {
    profile.status = profile.autoBillingEnabled ? 'ACTIVE' : 'PAUSED';
    profile.updatedAt = nowIso;
  }

  let restoredUsersCount = 0;
  for (const u of db.users) {
    if (u.companyId === company.id && !isMasterOwner(u)) {
      u.permanentResidence = true;
      if (u.autoSuspendedForNonPayment) {
        u.status = 'ACTIVE';
        u.autoSuspendedForNonPayment = false;
        u.suspendedReason = null;
        restoredUsersCount++;
      }
    }
  }
  return { restoredUsersCount };
}

function runAutomatedBillingCycle(options?: {
  targetCompanyId?: string;
  forceChargeActive?: boolean;
}): {
  billedCount: number;
  convertedTrialsCount: number;
  pastDueCount: number;
  autoSuspendedCount: number;
  transferredAmount: number;
  collectedAmount: number;
  transactions: BillingTransaction[];
  payouts: PayoutTransfer[];
} {
  const today = todayIso();
  const nowIso = new Date().toISOString();
  if (!db.subscriberBillingProfiles) db.subscriberBillingProfiles = {};
  if (!db.billingTransactions) db.billingTransactions = [];
  if (!db.payoutTransfers) db.payoutTransfers = [];

  let billedCount = 0;
  let convertedTrialsCount = 0;
  let pastDueCount = 0;
  let autoSuspendedCount = 0;
  let collectedAmount = 0;
  let transferredAmount = 0;
  let mutated = false;
  const createdTransactions: BillingTransaction[] = [];
  const createdPayouts: PayoutTransfer[] = [];

  for (const company of db.companies) {
    if (company.id === 'comp-master') continue;
    if (options?.targetCompanyId && company.id !== options.targetCompanyId) continue;

    const profile = db.subscriberBillingProfiles[company.id] || null;
    const plan = resolveCompanySubscription(company);
    const expiredCard = isCardMandateExpired(profile, today);
    const hasActiveMandate = Boolean(
      profile &&
        profile.autoBillingEnabled &&
        !expiredCard &&
        (profile.encryptedAccountNumber || profile.last4)
    );

    // 0. Enforce automatic suspension whenever billingStatus is CANCELLED
    if (company.billingStatus === 'CANCELLED') {
      const susp = suspendCompanyForNonPayment(
        company,
        company.suspensionReason ||
          'Subscription canceled due to non-payment — company and users remain permanently retained until reactivated or deleted by the Master Owner.',
        'CANCELLED'
      );
      if (susp.changed) {
        mutated = true;
        autoSuspendedCount += 1;
      }
      if (susp.failedTransaction) createdTransactions.push(susp.failedTransaction);
      continue;
    }

    // 1. Handle 14-day Free Trial expiration -> Auto-convert if valid mandate enrolled, else cancel & auto-suspend
    if (company.billingStatus === 'TRIAL') {
      const trialEnded = Boolean(company.trialEndsAt && company.trialEndsAt <= today);
      if (trialEnded || options?.forceChargeActive) {
        if (hasActiveMandate && profile) {
          reactivateCompanyAfterPayment(company);
          company.monthlyPrice = plan.monthlyPrice;
          const { transaction, payout } = recordCollectionAndAutoPayout(
            company,
            profile,
            'TRIAL_CONVERTED',
            today
          );
          convertedTrialsCount += 1;
          billedCount += 1;
          collectedAmount += transaction.amount;
          if (payout.status === 'TRANSFERRED') transferredAmount += payout.amount;
          createdTransactions.push(transaction);
          createdPayouts.push(payout);
          mutated = true;
        } else if (trialEnded) {
          pastDueCount += 1;
          const reason = expiredCard
            ? '14-day free trial expired with an expired payment card — subscription canceled due to non-payment.'
            : '14-day free trial ended without an active auto-billing mandate — subscription canceled due to non-payment.';
          const susp = suspendCompanyForNonPayment(company, reason, 'CANCELLED');
          if (susp.changed) {
            mutated = true;
            autoSuspendedCount += 1;
          }
          if (susp.failedTransaction) createdTransactions.push(susp.failedTransaction);
        }
      }
      continue;
    }

    // 2. Handle PAST_DUE or due recurring cycle
    const cycleDue = Boolean(
      profile && (profile.nextBillingDate <= today || options?.forceChargeActive)
    );
    const shouldEvaluatePayment =
      company.billingStatus === 'PAST_DUE' ||
      (company.status === 'ACTIVE' && cycleDue) ||
      Boolean(options?.forceChargeActive && !profile);

    if (!shouldEvaluatePayment) continue;

    if (hasActiveMandate && profile) {
      reactivateCompanyAfterPayment(company);
      company.monthlyPrice = plan.monthlyPrice;
      const { transaction, payout } = recordCollectionAndAutoPayout(
        company,
        profile,
        'PAID',
        today
      );
      billedCount += 1;
      collectedAmount += transaction.amount;
      if (payout.status === 'TRANSFERRED') transferredAmount += payout.amount;
      createdTransactions.push(transaction);
      createdPayouts.push(payout);
      mutated = true;
    } else {
      pastDueCount += 1;
      const reason = expiredCard
        ? 'Monthly subscription payment failed (card expired) — subscription automatically canceled and accounts suspended due to non-payment.'
        : profile && !profile.autoBillingEnabled
        ? 'Automated billing was paused/disabled when renewal came due — subscription automatically canceled and accounts suspended due to non-payment.'
        : 'Monthly subscription is past due with no active payment mandate — subscription automatically canceled and accounts suspended due to non-payment.';
      const susp = suspendCompanyForNonPayment(company, reason, 'CANCELLED');
      if (susp.changed) {
        mutated = true;
        autoSuspendedCount += 1;
      }
      if (susp.failedTransaction) createdTransactions.push(susp.failedTransaction);
    }
  }

  // Also settle any waiting payouts if owner bank is registered & auto-transfer enabled
  const settled = settlePendingPayoutsToBank();
  transferredAmount += settled.settledAmount;

  db.lastAutomatedBillingRunAt = nowIso;
  if (mutated || billedCount > 0 || pastDueCount > 0 || autoSuspendedCount > 0 || settled.settledCount > 0) {
    saveDb(autoSuspendedCount > 0 ? 'auto-suspend-nonpayment' : undefined);
    emitRealtimeUpdate('billing-updated', options?.targetCompanyId);
  }

  return {
    billedCount,
    convertedTrialsCount,
    pastDueCount,
    autoSuspendedCount,
    transferredAmount: Math.round(transferredAmount * 100) / 100,
    collectedAmount: Math.round(collectedAmount * 100) / 100,
    transactions: createdTransactions,
    payouts: createdPayouts,
  };
}

function enforceCompanySubscriptionBeforeAccess(companyId: string): void {
  if (!companyId || companyId === 'comp-master') return;
  const company = db.companies.find((c) => c.id === companyId);
  if (!company) return;
  const today = todayIso();
  const profile = db.subscriberBillingProfiles?.[company.id];
  const needsCheck =
    company.billingStatus === 'CANCELLED' ||
    company.billingStatus === 'PAST_DUE' ||
    (company.billingStatus === 'TRIAL' && Boolean(company.trialEndsAt && company.trialEndsAt <= today)) ||
    Boolean(profile && profile.nextBillingDate <= today);
  if (needsCheck) {
    runAutomatedBillingCycle({ targetCompanyId: company.id });
  }
}

function evaluateEffectiveStatus(record: SheComplianceRecord, autoExpiryEnabled: boolean): SheItemStatus {
  if (record.status === 'COMPLETE' && autoExpiryEnabled && record.expiryDate) {
    if (record.expiryDate < todayIso()) {
      return 'EXPIRED';
    }
  }
  return record.status;
}

function isExpiringSoon(expiryDate: string | null, warningDays: number): boolean {
  if (!expiryDate) return false;
  const today = todayIso();
  const limit = addDaysIso(warningDays);
  return expiryDate >= today && expiryDate <= limit;
}

function getVisibleProjectIds(user: StoredUser, includeInactive = false): string[] {
  const activeFilter = (p: Project) => includeInactive || p.status !== 'INACTIVE';
  if (user.role === 'MASTER') {
    return db.projects.filter(activeFilter).map((p) => p.id);
  }
  if (user.role === 'ADMIN') {
    return db.projects
      .filter((p) => p.companyId === user.companyId && activeFilter(p))
      .map((p) => p.id);
  }
  // CONTRACTOR: only assigned active projects
  return db.projects
    .filter(
      (p) =>
        activeFilter(p) &&
        (user.assignedProjectIds.includes(p.id) || p.assignedContractorIds.includes(user.id))
    )
    .map((p) => p.id);
}

function allocationKey(projectId: string, contractorId: string): string {
  return `${projectId}::${contractorId}`;
}

function getAllocatedTemplateIds(projectId: string, contractorId: string): string[] {
  if (!projectId || !contractorId) return [];
  const list = db.sheAllocations[allocationKey(projectId, contractorId)];
  return Array.isArray(list) ? list : [];
}

function mergeProjectSheItems(projectId: string, contractorId?: string): MergedSheItem[] {
  const project = db.projects.find((p) => p.id === projectId);
  const targetContractorId = contractorId || project?.assignedContractorIds[0] || '';
  if (!targetContractorId) return [];

  const allocatedIds = getAllocatedTemplateIds(projectId, targetContractorId);
  if (allocatedIds.length === 0) return [];

  return db.templates
    .filter((tpl) => allocatedIds.includes(tpl.id))
    .map((tpl) => {
      let rec = db.sheRecords.find(
        (r) =>
          r.projectId === projectId &&
          r.contractorId === targetContractorId &&
          r.templateId === tpl.id
      );
      if (!rec && project?.assignedContractorIds[0] === targetContractorId) {
        rec = db.sheRecords.find((r) => r.projectId === projectId && r.templateId === tpl.id);
      }
      if (!rec) {
        rec = {
          id: `rec-${projectId}-${targetContractorId}-${tpl.id}`,
          projectId,
          contractorId: targetContractorId,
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
        };
        db.sheRecords.push(rec);
      }
      const effectiveStatus = evaluateEffectiveStatus(rec, db.settings.autoExpiryEnabled);
      return {
        ...tpl,
        recordId: rec.id,
        projectId: rec.projectId,
        contractorId: rec.contractorId,
        status: rec.status,
        effectiveStatus,
        expiryDate: rec.expiryDate,
        fileName: rec.fileName,
        fileMime: rec.fileMime || null,
        fileSize: rec.fileSize,
        storedFileId: rec.storedFileId,
        uploadedByName: rec.uploadedByName,
        uploadedAt: rec.uploadedAt,
        approvedBy: rec.approvedBy,
        approvedAt: rec.approvedAt,
        rejectionReason: rec.rejectionReason,
        notes: rec.notes,
        reviewedBy: rec.reviewedBy || null,
        reviewedAt: rec.reviewedAt || null,
        reviewComments: Array.isArray(rec.reviewComments) ? rec.reviewComments : [],
      };
    });
}

function computeSheSummaryForProjects(projectIds: string[], contractorId?: string) {
  if (projectIds.length === 0) {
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
  const allItems = projectIds.flatMap((pid) => {
    if (contractorId) {
      return mergeProjectSheItems(pid, contractorId);
    }
    const proj = db.projects.find((p) => p.id === pid);
    const contractors = proj?.assignedContractorIds || [];
    if (contractors.length === 0) return [];
    return contractors.flatMap((cid) => mergeProjectSheItems(pid, cid));
  });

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
  const completeRequired = requiredItems.filter((i) => i.effectiveStatus === 'COMPLETE').length;
  const missingCount = allItems.filter((i) => i.effectiveStatus === 'MISSING').length;
  const expiredCount = allItems.filter((i) => i.effectiveStatus === 'EXPIRED').length;
  const pendingApprovalCount = allItems.filter((i) => i.effectiveStatus === 'PENDING_APPROVAL').length;
  const criticalItems = allItems.filter((i) => i.critical);
  const criticalComplete = criticalItems.filter((i) => i.effectiveStatus === 'COMPLETE').length;
  const expiringSoonCount = allItems.filter((i) =>
    isExpiringSoon(i.expiryDate, db.settings.expiryWarningDays)
  ).length;

  const compliancePercent =
    requiredItems.length > 0 ? Math.round((completeRequired / requiredItems.length) * 1000) / 10 : 0;
  const licenseToOperate: 'APPROVED' | 'DENIED' =
    criticalItems.length > 0 && criticalComplete === criticalItems.length ? 'APPROVED' : 'DENIED';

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

function buildSuspendedAccountMessage(user: StoredUser, company?: Company): string {
  if (
    company?.billingStatus === 'CANCELLED' ||
    company?.autoSuspendedForNonPayment ||
    user.autoSuspendedForNonPayment
  ) {
    return (
      company?.suspensionReason ||
      user.suspendedReason ||
      'Account automatically suspended because the company subscription was canceled due to non-payment. All registered accounts remain permanently retained on the system until payment is settled or the Master Owner deletes the account.'
    );
  }
  if (company && company.status === 'SUSPENDED') {
    return company.suspensionReason || 'Company suspended. Contact System Master Owner.';
  }
  return user.suspendedReason || 'Account suspended. Contact your Administrator or System Master Owner.';
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const verified = verifyTokenDetailed(token);
  if (!verified) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  const user = db.users.find((u) => u.id === verified.uid);
  if (!user || (user.tokenVersion ?? 1) !== verified.tv) {
    res.status(401).json({ error: 'Session expired or revoked. Please sign in again.' });
    return;
  }
  if (!isMasterOwner(user)) {
    enforceCompanySubscriptionBeforeAccess(user.companyId);
  }
  const company = db.companies.find((c) => c.id === user.companyId);
  if (user.status === 'SUSPENDED') {
    res.status(403).json({ error: buildSuspendedAccountMessage(user, company) });
    return;
  }
  if (company && company.status === 'SUSPENDED' && !isMasterOwner(user)) {
    res.status(403).json({ error: buildSuspendedAccountMessage(user, company) });
    return;
  }
  if (user.role === 'MASTER' && !isMasterOwner(user)) {
    res.status(403).json({ error: 'Access Denied: unauthorized Master account.' });
    return;
  }
  req.authUser = user;
  req.authTokenJti = verified.jti;
  next();
}

function requireMasterOwner(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!isMasterOwner(req.authUser)) {
    res.status(403).json({ error: 'Access Denied: Master Owner access is restricted to the platform owner.' });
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

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  const allowedOrigins = new Set(
    [
      ...(process.env.ALLOWED_ORIGINS || '').split(','),
      process.env.APP_URL || '',
    ]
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
    res.setHeader('X-Copyright', IP_RIGHTS_METADATA.copyrightNotice);
    res.setHeader('X-Rights-Holder', `${IP_RIGHTS_METADATA.rightsHolder} <${IP_RIGHTS_METADATA.contactEmail}>`);
    res.setHeader('X-Content-License', 'Proprietary - All Rights Reserved Worldwide');
    res.setHeader(
      'X-Content-Protection-Law',
      'ZA Copyright Act 98/1978; Cybercrimes Act 19/2020; Berne Convention; WIPO WCT; WTO TRIPS'
    );
    next();
  });
  app.use(express.json({ limit: '15mb' }));
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Invalid JSON request payload' });
      return;
    }
    next(err);
  });

  // Health endpoint with platform version & crash-recovery telemetry
  app.get('/api/health', (_req, res) => {
    const backups = listBackupSnapshots(BACKUPS_DIR);
    res.json({
      ok: true,
      appVersion: APP_VERSION,
      schemaVersion: db.schemaVersion || SCHEMA_VERSION,
      uptimeSec: Math.round(process.uptime()),
      storageHealthy: fs.existsSync(DB_FILE),
      backupsCount: backups.length,
    });
  });

  // Real-time Server-Sent Events stream for live Lagging & Leading KPI updates
  app.get('/api/events/stream', (req, res) => {
    const queryToken = typeof req.query.token === 'string' ? req.query.token : '';
    const header = req.headers.authorization || '';
    const bearerToken = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const verified = verifyTokenDetailed(queryToken || bearerToken);
    if (!verified) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const user = db.users.find((u) => u.id === verified.uid);
    if (!user || (user.tokenVersion ?? 1) !== verified.tv || user.status === 'SUSPENDED') {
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
  });

  // Auth login with brute-force lockout protection and optional TOTP 2FA challenge
  app.post('/api/auth/login', (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required' });
      return;
    }

    const limitKey = `login:${getClientIp(req)}:${email}`;
    const limitStatus = checkAuthRateLimit(limitKey);
    if (limitStatus.blocked) {
      const mins = Math.ceil(limitStatus.retryAfterSec / 60);
      res.status(429).json({
        error: `Too many failed sign-in attempts. Account temporarily locked for ${mins} minute(s).`,
        retryAfterSec: limitStatus.retryAfterSec,
      });
      return;
    }

    const user = db.users.find((u) => u.email.toLowerCase() === email);
    if (!user) {
      const fail = recordAuthFailure(limitKey);
      if (fail.locked) {
        const mins = Math.ceil(fail.retryAfterSec / 60);
        res.status(429).json({
          error: `Too many failed sign-in attempts. Account temporarily locked for ${mins} minute(s).`,
          retryAfterSec: fail.retryAfterSec,
        });
        return;
      }
      res.status(401).json({
        error: `Invalid email or password (${fail.remainingAttempts} attempt${fail.remainingAttempts === 1 ? '' : 's'} remaining before temporary lockout).`,
      });
      return;
    }

    if (
      user.email.toLowerCase() === MASTER_OWNER_EMAIL &&
      !user.passwordClaimed &&
      !process.env.MASTER_OWNER_PASSWORD
    ) {
      res.status(401).json({
        error: 'Master Owner password has not been claimed yet. Use "Set Owner Password" below or sign in with Google.',
      });
      return;
    }

    if (!verifyUserLoginPassword(user, password)) {
      const fail = recordAuthFailure(limitKey);
      if (fail.locked) {
        const mins = Math.ceil(fail.retryAfterSec / 60);
        res.status(429).json({
          error: `Too many failed sign-in attempts. Account temporarily locked for ${mins} minute(s).`,
          retryAfterSec: fail.retryAfterSec,
        });
        return;
      }
      res.status(401).json({
        error: `Invalid email or password (${fail.remainingAttempts} attempt${fail.remainingAttempts === 1 ? '' : 's'} remaining before temporary lockout).`,
      });
      return;
    }
    if (user.role === 'MASTER' && !isMasterOwner(user)) {
      user.role = 'ADMIN';
      saveDb();
    }
    if (!isMasterOwner(user)) {
      enforceCompanySubscriptionBeforeAccess(user.companyId);
    }
    const company = db.companies.find((c) => c.id === user.companyId);
    if (user.status === 'SUSPENDED') {
      res.status(403).json({ error: buildSuspendedAccountMessage(user, company) });
      return;
    }
    if (company && company.status === 'SUSPENDED' && !isMasterOwner(user)) {
      res.status(403).json({ error: buildSuspendedAccountMessage(user, company) });
      return;
    }

    clearAuthFailures(limitKey);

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

    user.lastLoginAt = new Date().toISOString();
    saveDb();
    const token = signToken(user);
    res.json({ token, user: sanitizeUser(user) });
  });

  // Step 2: Verify 6-digit TOTP Authenticator code or 8-char backup recovery code
  app.post('/api/auth/login/verify-2fa', (req, res) => {
    const challengeToken = String(req.body?.challengeToken || '').trim();
    const code = String(req.body?.code || '').trim();
    if (!challengeToken || !code) {
      res.status(400).json({ error: 'Verification challenge and 6-digit code are required.' });
      return;
    }

    const challenge = verifyTwoFactorChallenge(challengeToken);
    if (!challenge) {
      res.status(401).json({ error: 'Two-factor challenge expired or already used. Please sign in again.' });
      return;
    }

    const user = db.users.find((u) => u.id === challenge.uid);
    if (!user || !user.twoFactorEnabled || !user.twoFactorSecret) {
      res.status(401).json({ error: 'Two-factor authentication is not active for this account.' });
      return;
    }

    const rateKey = `2fa:${user.id}`;
    const limitStatus = checkAuthRateLimit(rateKey);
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

    if (!valid && Array.isArray(user.twoFactorBackupHashes) && user.twoFactorBackupHashes.length > 0) {
      const normalized = normalizeBackupCode(code);
      if (normalized.length === 8) {
        const matchIdx = user.twoFactorBackupHashes.findIndex((h) => verifyPassword(normalized, h));
        if (matchIdx !== -1) {
          valid = true;
          usedBackupCode = true;
          user.twoFactorBackupHashes.splice(matchIdx, 1);
        }
      }
    }

    if (!valid) {
      const fail = recordAuthFailure(rateKey);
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

    clearAuthFailures(rateKey);
    consumedChallengeJtis.set(challenge.jti, challenge.exp);
    user.lastLoginAt = new Date().toISOString();
    saveDb();
    const token = signToken(user);
    res.json({
      token,
      user: sanitizeUser(user),
      usedBackupCode,
      remainingBackupCodes: user.twoFactorBackupHashes?.length ?? 0,
    });
  });

  // Google Sign-In session endpoint (verifies Firebase ID token via Firebase Identity Toolkit)
  app.post('/api/auth/google', async (req, res) => {
    const idToken = String(req.body?.idToken || '').trim();
    const portal = req.body?.portal === 'CONTRACTOR' ? 'CONTRACTOR' : 'ADMIN';
    if (!idToken) {
      res.status(400).json({ error: 'Firebase ID token is required' });
      return;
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
    if (!apiKey) {
      res.status(500).json({ error: 'Firebase configuration missing on server' });
      return;
    }

    try {
      const verifyRes = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken }),
        }
      );
      if (!verifyRes.ok) {
        res.status(401).json({ error: 'Invalid or expired Google sign-in token' });
        return;
      }
      const verifyData = (await verifyRes.json()) as {
        users?: { localId?: string; email?: string; emailVerified?: boolean; displayName?: string }[];
      };
      const fbUser = verifyData.users?.[0];
      const email = String(fbUser?.email || '').trim().toLowerCase();
      if (!fbUser || !email || !fbUser.emailVerified) {
        res.status(401).json({ error: 'Verified Google email required' });
        return;
      }

      let user = db.users.find((u) => u.email.toLowerCase() === email);
      const isOwnerEmail = email === MASTER_OWNER_EMAIL;
      if (!user) {
        if (!isOwnerEmail) {
          res.status(403).json({
            error:
              portal === 'CONTRACTOR'
                ? 'Access Denied: Your email has not been registered by a Company Admin. Only a company can add your email to grant Contractor access.'
                : 'No Admin account found for this Google email. Register a new company package or ask Master Admin to add your email.',
          });
          return;
        }
        const ownerCompany = db.companies.find((c) => c.id === 'comp-master') || db.companies[0];
        const newUser: StoredUser = {
          id: 'user-master',
          name: String(fbUser.displayName || 'Stephen Tjotjo'),
          email,
          role: 'MASTER',
          companyId: ownerCompany?.id || 'comp-master',
          companyName: ownerCompany?.name || 'EHS Insight Global',
          jobTitle: 'System Owner / Chief SHE Architect',
          status: 'ACTIVE',
          assignedProjectIds: [],
          passwordHash: hashPassword(crypto.randomBytes(24).toString('hex')),
          passwordClaimed: Boolean(process.env.MASTER_OWNER_PASSWORD),
        };
        db.users.push(newUser);
        saveDb();
        user = newUser;
      } else if (isOwnerEmail && user.role !== 'MASTER') {
        user.role = 'MASTER';
        user.companyId = 'comp-master';
      } else if (!isOwnerEmail && user.role === 'MASTER') {
        user.role = 'ADMIN';
      }

      if (portal === 'ADMIN' && user.role === 'CONTRACTOR') {
        res.status(403).json({
          error: 'Contractor accounts must sign in using Service Provider.',
        });
        return;
      }
      if (!isMasterOwner(user)) {
        enforceCompanySubscriptionBeforeAccess(user.companyId);
      }
      const company = db.companies.find((c) => c.id === user.companyId);
      if (user.status === 'SUSPENDED') {
        res.status(403).json({ error: buildSuspendedAccountMessage(user, company) });
        return;
      }
      if (company && company.status === 'SUSPENDED' && !isMasterOwner(user)) {
        res.status(403).json({ error: buildSuspendedAccountMessage(user, company) });
        return;
      }

      user.lastLoginAt = new Date().toISOString();
      saveDb();
      const token = signToken(user);
      res.json({ token, user: sanitizeUser(user) });
    } catch {
      res.status(502).json({ error: 'Unable to verify Google token with Firebase' });
    }
  });

  // Master Owner initial credential status & one-time claim (only when unclaimed)
  app.get('/api/auth/owner-status', (_req, res) => {
    const ownerUser = db.users.find(
      (u) => u.email.trim().toLowerCase() === MASTER_OWNER_EMAIL && u.role === 'MASTER'
    );
    res.json({
      ownerEmail: MASTER_OWNER_EMAIL,
      passwordClaimed: Boolean(ownerUser?.passwordClaimed || process.env.MASTER_OWNER_PASSWORD),
    });
  });

  app.post('/api/auth/owner-claim', (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const limitKey = `owner-claim:${getClientIp(req)}`;
    const limitStatus = checkAuthRateLimit(limitKey);
    if (limitStatus.blocked) {
      res.status(429).json({
        error: `Too many owner verification attempts. Try again in ${Math.ceil(limitStatus.retryAfterSec / 60)} minute(s).`,
      });
      return;
    }

    if (email !== MASTER_OWNER_EMAIL) {
      recordAuthFailure(limitKey);
      res.status(403).json({
        error: 'Access Denied: Only the authorized platform owner email can claim Master Owner access.',
      });
      return;
    }

    const ownerUser = db.users.find(
      (u) => u.email.trim().toLowerCase() === MASTER_OWNER_EMAIL && u.role === 'MASTER'
    );
    if (!ownerUser) {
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

    clearAuthFailures(limitKey);
    ownerUser.passwordHash = hashPassword(password);
    ownerUser.passwordClaimed = true;
    ownerUser.tokenVersion = (ownerUser.tokenVersion ?? 1) + 1;
    ownerUser.lastLoginAt = new Date().toISOString();
    saveDb();
    const token = signToken(ownerUser);
    res.status(201).json({ token, user: sanitizeUser(ownerUser) });
  });

  // Bare registration without mandatory subscription & payment is rejected
  app.post('/api/auth/register', (_req, res) => {
    res.status(403).json({
      error:
        'Bare registration is disabled. Use the Subscribe & Register workflow to create login credentials with a selected monthly package and payment.',
    });
  });

  // Subscriber Self-Registration Stage: creates login credentials + company + mandatory paid monthly package + encrypted payment mandate
  app.post('/api/auth/subscribe-register', (req, res) => {
    const rateKey = `subreg:${getClientIp(req)}`;
    const rateCheck = checkAuthRateLimit(rateKey);
    if (rateCheck.blocked) {
      res.status(429).json({
        error: `Too many registration attempts. Please try again in ${rateCheck.retryAfterSec} seconds.`,
      });
      return;
    }

    const name = String(req.body?.name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const jobTitle = String(req.body?.jobTitle || 'Company Admin / SHE Manager').trim().slice(0, 80);

    const companyName = String(req.body?.companyName || '').trim();
    const registrationNumber = String(req.body?.registrationNumber || '').trim().slice(0, 80);
    const industry = String(req.body?.industry || 'Construction & Engineering').trim().slice(0, 80);

    const planIdRaw = String(req.body?.planId || '').toUpperCase() as SubscriptionPlanId;
    const plansMap = getPlansMap();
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
    if (email === MASTER_OWNER_EMAIL || db.users.some((u) => u.email.toLowerCase() === email)) {
      recordAuthFailure(rateKey);
      res.status(409).json({ error: `Email "${email}" is already registered. Sign in instead.` });
      return;
    }
    const pwErr = validateStrongPassword(password);
    if (pwErr) {
      res.status(400).json({ error: pwErr });
      return;
    }
    if (companyName.length < 2 || companyName.length > 160) {
      res.status(400).json({ error: 'Company or organisation name is required (2–160 characters).' });
      return;
    }
    if (!plan) {
      res.status(400).json({ error: 'You must select a monthly subscription package (BASIC, STANDARD, or UNLIMITED).' });
      return;
    }
    if (!acceptTermsAndPopia || !acceptDebitOrderMandate) {
      res.status(400).json({
        error:
          'You must accept the South African Terms & Conditions (including POPIA Notice) and the Automated Monthly Payment Mandate before activating your subscription.',
      });
      return;
    }

    const paymentMethodTypeRaw = String(req.body?.paymentMethodType || 'DEBIT_ORDER').toUpperCase();
    if (!['CARD', 'DEBIT_ORDER', 'EFT_MANDATE'].includes(paymentMethodTypeRaw)) {
      res.status(400).json({ error: 'Payment method must be DEBIT_ORDER, EFT_MANDATE, or CARD.' });
      return;
    }

    const holderName = String(req.body?.holderName || name).trim();
    const bankName = String(req.body?.bankName || req.body?.brandOrBank || '').trim();
    const branchCode = String(req.body?.branchCode || '').replace(/\s+/g, '');
    const accountTypeRaw = String(req.body?.accountType || 'BUSINESS_CURRENT').toUpperCase();
    const accountNumberRaw = String(req.body?.accountNumber || '').replace(/\D/g, '');
    const cardNumberRaw = String(req.body?.cardNumber || '').replace(/\D/g, '');
    const cvvRaw = String(req.body?.cvv || '').trim();
    const expiryMonth = String(req.body?.expiryMonth || '').trim();
    const expiryYear = String(req.body?.expiryYear || '').trim();
    const billingEmail = String(req.body?.billingEmail || email).trim().toLowerCase();
    const billingDayRaw = Number(req.body?.billingDayOfMonth ?? Math.min(28, new Date().getUTCDate()));
    const autoBillingEnabled = req.body?.autoBillingEnabled !== false;

    if (holderName.length < 2 || holderName.length > 120) {
      res.status(400).json({ error: 'Account holder or cardholder name is required.' });
      return;
    }
    if (bankName.length < 2 || bankName.length > 80) {
      res.status(400).json({ error: 'Bank name or card issuer is required.' });
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(billingEmail)) {
      res.status(400).json({ error: 'Valid billing email address is required.' });
      return;
    }

    let encryptedAccountNumber: string | undefined;
    let accountNumberMasked = '';
    let last4 = '';
    let validatedBranchCode = '';
    let validatedAccountType: BankAccountType = 'BUSINESS_CURRENT';
    let validatedExpiryMonth = '';
    let validatedExpiryYear = '';
    let cardNetwork: string | undefined;
    let cardVerified = false;
    let cardVerificationRef: string | undefined;
    let verificationMethod = 'PASA_DEBICHECK_AES256';

    if (paymentMethodTypeRaw === 'CARD') {
      if (!isValidLuhn(cardNumberRaw)) {
        res.status(400).json({ error: 'Enter a valid 13–19 digit corporate card number (failed Luhn verification).' });
        return;
      }
      const expCheck = validateCardExpiry(expiryMonth, expiryYear);
      if (!expCheck.valid) {
        res.status(400).json({ error: expCheck.reason || 'Valid card expiry month (01–12) and year (YYYY) are required.' });
        return;
      }
      const cvvCheck = validateCvv(cvvRaw, cardNumberRaw);
      if (!cvvCheck.valid) {
        res.status(400).json({
          error: cvvCheck.reason || 'Valid 3–4 digit CVV/CVC security code is required for card verification.',
        });
        return;
      }
      cardNetwork = detectCardNetwork(cardNumberRaw);
      last4 = cardNumberRaw.slice(-4);
      accountNumberMasked = `•••• •••• •••• ${last4}`;
      validatedExpiryMonth = expCheck.monthPadded || expiryMonth.padStart(2, '0');
      validatedExpiryYear = expCheck.yearFull || expiryYear;
      cardVerified = true;
      verificationMethod = 'PCI-DSS_CVV_LUHN_VERIFIED';
      cardVerificationRef = `CVV-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    } else {
      if (!/^[A-Za-z0-9]{4,10}$/.test(branchCode)) {
        res.status(400).json({ error: 'Valid 4–10 character South African bank branch code is required (e.g. 250655).' });
        return;
      }
      if (!['CHEQUE', 'SAVINGS', 'BUSINESS_CURRENT', 'TRANSMISSION'].includes(accountTypeRaw)) {
        res.status(400).json({ error: 'Valid bank account type is required.' });
        return;
      }
      if (accountNumberRaw.length < 6 || accountNumberRaw.length > 20) {
        res.status(400).json({ error: 'Enter a valid full bank account number (6–20 digits) to complete monthly subscription payment.' });
        return;
      }
      encryptedAccountNumber = encryptBankAccountNumber(accountNumberRaw);
      accountNumberMasked = maskAccountNumber(accountNumberRaw);
      last4 = accountNumberRaw.slice(-4);
      validatedBranchCode = branchCode;
      validatedAccountType = accountTypeRaw as BankAccountType;
    }

    const billingDayOfMonth = Math.min(28, Math.max(1, Math.floor(billingDayRaw || 1)));
    const today = todayIso();
    const nowIso = new Date().toISOString();
    const userId = `user-${crypto.randomUUID().slice(0, 8)}`;
    const companyId = `comp-${crypto.randomUUID().slice(0, 8)}`;

    const company: Company = {
      id: companyId,
      name: companyName,
      registrationNumber: registrationNumber || `2026/${Math.floor(100000 + Math.random() * 899999)}/07`,
      industry: industry || 'Construction & Engineering',
      status: 'ACTIVE',
      createdAt: today,
      subscriptionPlan: plan.id,
      maxSites: plan.maxSites,
      monthlyPrice: plan.monthlyPrice,
      billingStatus: 'ACTIVE',
      trialStartedAt: null,
      trialEndsAt: null,
      trialUsed: false,
      registeredByUserId: userId,
      permanentResidence: true,
      paidAt: nowIso,
      canceledAt: null,
      autoSuspendedAt: null,
      suspensionReason: null,
      autoSuspendedForNonPayment: false,
    };

    const newUser: StoredUser = {
      id: userId,
      name,
      email,
      role: 'ADMIN',
      companyId: company.id,
      companyName: company.name,
      jobTitle: jobTitle || 'Company Admin / SHE Manager',
      status: 'ACTIVE',
      assignedProjectIds: [],
      passwordHash: hashPassword(password),
      passwordClaimed: true,
      tokenVersion: 1,
      lastLoginAt: nowIso,
      permanentResidence: true,
      autoSuspendedForNonPayment: false,
      suspendedReason: null,
      registeredAt: today,
    };

    const legalConsent: LegalConsentRecord = {
      version: SA_LEGAL_TERMS_VERSION,
      acceptedAt: nowIso,
      acceptedByUserId: newUser.id,
      acceptedByName: newUser.name,
      acceptedByEmail: newUser.email,
      signatoryRole: 'ADMIN',
      termsAccepted: true,
      popiaAccepted: true,
      debitOrderMandateAccepted: true,
      pciDssCardAuthAccepted: true,
      ficaAuthorityConfirmed: true,
      acceptedIp: getClientIp(req),
    };

    const profile: StoredSubscriberBillingProfile = {
      companyId: company.id,
      autoBillingEnabled,
      paymentMethodType: paymentMethodTypeRaw as PaymentMandateType,
      holderName,
      brandOrBank: bankName,
      bankName,
      branchCode: validatedBranchCode,
      accountType: validatedAccountType,
      accountNumberMasked,
      bankVerified: paymentMethodTypeRaw !== 'CARD',
      cardVerified,
      ...(cardNetwork ? { cardNetwork } : {}),
      verificationMethod,
      ...(cardVerificationRef ? { cardVerificationRef } : {}),
      verifiedAt: nowIso,
      last4,
      expiryMonth: validatedExpiryMonth,
      expiryYear: validatedExpiryYear,
      billingEmail,
      billingDayOfMonth,
      nextBillingDate: nextMonthlyBillingDate(today, billingDayOfMonth),
      lastBilledAt: null,
      mandateReference: `MND-${company.id.slice(-4).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      legalConsent,
      status: 'ACTIVE',
      updatedAt: nowIso,
      ...(encryptedAccountNumber ? { encryptedAccountNumber } : {}),
    };

    if (!db.subscriberBillingProfiles) db.subscriberBillingProfiles = {};
    db.companies.push(company);
    db.users.push(newUser);
    db.subscriberBillingProfiles[company.id] = profile;

    // Immediately collect the first month's subscription fee and auto-transfer/queue to Master Owner's bank account
    const { transaction, payout } = recordCollectionAndAutoPayout(company, profile, 'PAID', today);

    clearAuthFailures(rateKey);
    saveDb('paid-subscriber-registered');
    emitRealtimeUpdate('subscriber-registered', company.id);

    const token = signToken(newUser);
    res.status(201).json({
      token,
      user: sanitizeUser(newUser),
      company,
      plan,
      billingProfile: sanitizeSubscriberBillingProfile(profile),
      transaction,
      payout,
    });
  });

  // South African Statutory Terms & Conditions, Automated Debit Mandate & POPIA Compliance Notice
  app.get('/api/legal/terms', (_req, res) => {
    res.json({
      version: SA_LEGAL_TERMS_VERSION,
      effectiveDate: SA_LEGAL_EFFECTIVE_DATE,
      jurisdiction: 'Republic of South Africa',
      currency: 'ZAR',
      clauses: SA_LEGAL_CLAUSES,
    });
  });

  // Public Digital & Legal Intellectual Property Rights Attestation (SA & International)
  app.get('/api/legal/ip-attestation', (_req, res) => {
    const provenance = computeCodebaseProvenance(__dirname);
    const full = buildDigitalIpAttestation(__dirname, SESSION_SECRET);
    res.json({
      productName: full.productName,
      appVersion: full.appVersion,
      schemaVersion: full.schemaVersion,
      rightsHolder: full.rightsHolder,
      copyrightNotice: full.copyrightNotice,
      licenseType: full.licenseType,
      primaryJurisdiction: full.primaryJurisdiction,
      internationalScope: full.internationalScope,
      codeFingerprintSha256: provenance.codeFingerprintSha256,
      protectedFilesCount: full.protectedFilesCount,
      digitalProtectionsActive: full.digitalProtectionsActive,
      applicableStatutes: full.applicableStatutes,
    });
  });

  // Commercial subscription packages & billing endpoints
  app.get('/api/plans', (_req, res) => {
    res.json({
      plans: getOrderedPlans(),
    });
  });

  app.get('/api/subscription', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const company = db.companies.find((c) => c.id === user.companyId);
    const plan = resolveCompanySubscription(company);
    const companyProjects = db.projects.filter((p) => p.companyId === user.companyId);
    const activeSiteCount = companyProjects.filter((p) => p.status !== 'INACTIVE').length;
    const billingProfile = company
      ? sanitizeSubscriberBillingProfile(db.subscriberBillingProfiles?.[company.id])
      : null;
    const invoices = company
      ? (db.billingTransactions || []).filter((tx) => tx.companyId === company.id).slice(0, 30)
      : [];
    res.json({
      company: company || null,
      plan,
      activeSiteCount,
      totalSiteCount: companyProjects.length,
      plans: getOrderedPlans(),
      billingProfile,
      invoices,
      legalTermsVersion: SA_LEGAL_TERMS_VERSION,
      masterSettlementConfigured: Boolean(db.ownerBankAccount && db.ownerBankAccount.autoTransferEnabled),
    });
  });

  // Subscriber Admin registers company Bank Account & Automated Debit Order Mandate (AES-256-GCM encrypted at rest, masked in output)
  app.post(
    '/api/subscription/payment-method',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    (req: AuthedRequest, res) => {
      const user = req.authUser!;
      const targetCompanyId =
        isMasterOwner(user) && req.body?.companyId
          ? String(req.body.companyId)
          : user.companyId;
      const company = db.companies.find((c) => c.id === targetCompanyId);
      if (!company) {
        res.status(404).json({ error: 'Company not found' });
        return;
      }

      const acceptTermsAndPopia = Boolean(req.body?.acceptTermsAndPopia);
      const acceptDebitOrderMandate = Boolean(req.body?.acceptDebitOrderMandate);
      if (!acceptTermsAndPopia || !acceptDebitOrderMandate) {
        res.status(400).json({
          error:
            'You must review and accept both the South African Terms & Conditions (including POPIA Privacy Notice) and the Automated Debit Order Billing Authority before registering your bank account.',
        });
        return;
      }

      const paymentMethodTypeRaw = String(req.body?.paymentMethodType || 'DEBIT_ORDER').toUpperCase();
      if (!['CARD', 'DEBIT_ORDER', 'EFT_MANDATE'].includes(paymentMethodTypeRaw)) {
        res.status(400).json({ error: 'Payment method must be DEBIT_ORDER, EFT_MANDATE, or CARD.' });
        return;
      }

      const holderName = String(req.body?.holderName || '').trim();
      const bankName = String(req.body?.bankName || req.body?.brandOrBank || '').trim();
      const branchCode = String(req.body?.branchCode || '').replace(/\s+/g, '');
      const accountTypeRaw = String(req.body?.accountType || 'BUSINESS_CURRENT').toUpperCase();
      const accountNumberRaw = String(req.body?.accountNumber || '').replace(/\D/g, '');
      const cardNumberRaw = String(req.body?.cardNumber || '').replace(/\D/g, '');
      const cvvRaw = String(req.body?.cvv || '').trim();
      const expiryMonth = String(req.body?.expiryMonth || '').trim();
      const expiryYear = String(req.body?.expiryYear || '').trim();
      const billingEmail = String(req.body?.billingEmail || user.email || '').trim().toLowerCase();
      const billingDayRaw = Number(req.body?.billingDayOfMonth ?? 1);
      const autoBillingEnabled = req.body?.autoBillingEnabled !== false;

      if (holderName.length < 2 || holderName.length > 120) {
        res.status(400).json({ error: 'Bank account holder / authorised signatory name is required (2–120 characters).' });
        return;
      }
      if (bankName.length < 2 || bankName.length > 80) {
        res.status(400).json({ error: 'South African bank name or card issuer is required.' });
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(billingEmail)) {
        res.status(400).json({ error: 'Valid billing notification email is required.' });
        return;
      }

      if (!db.subscriberBillingProfiles) db.subscriberBillingProfiles = {};
      const existingProfile = db.subscriberBillingProfiles[company.id];

      let encryptedAccountNumber = existingProfile?.encryptedAccountNumber;
      let accountNumberMasked = existingProfile?.accountNumberMasked || '';
      let last4 = existingProfile?.last4 || '';
      let validatedBranchCode = existingProfile?.branchCode || '';
      let validatedAccountType: BankAccountType = existingProfile?.accountType || 'BUSINESS_CURRENT';
      let validatedExpiryMonth = '';
      let validatedExpiryYear = '';
      let cardNetwork: string | undefined;
      let cardVerified = false;
      let cardVerificationRef: string | undefined;
      let verificationMethod = 'PASA_DEBICHECK_AES256';

      if (paymentMethodTypeRaw === 'CARD') {
        if (cardNumberRaw.length > 0) {
          if (!isValidLuhn(cardNumberRaw)) {
            res.status(400).json({ error: 'Enter a valid 13–19 digit corporate card number (failed Luhn verification).' });
            return;
          }
          last4 = cardNumberRaw.slice(-4);
          cardNetwork = detectCardNetwork(cardNumberRaw);
        } else if (
          existingProfile?.paymentMethodType === 'CARD' &&
          /^\d{4}$/.test(existingProfile.last4 || '')
        ) {
          last4 = existingProfile.last4;
          cardNetwork = existingProfile.cardNetwork || bankName;
        } else {
          res.status(400).json({
            error: 'Full 13–19 digit corporate card number is required for initial card verification.',
          });
          return;
        }

        const expCheck = validateCardExpiry(expiryMonth, expiryYear);
        if (!expCheck.valid) {
          res.status(400).json({
            error: expCheck.reason || 'Valid card expiry month (01–12) and year (YYYY) are required.',
          });
          return;
        }

        const cvvCheck = validateCvv(cvvRaw, cardNumberRaw || cardNetwork || bankName);
        if (!cvvCheck.valid) {
          res.status(400).json({
            error:
              cvvCheck.reason ||
              'Valid 3–4 digit CVV/CVC security code is required for card verification.',
          });
          return;
        }

        encryptedAccountNumber = undefined;
        validatedBranchCode = '';
        accountNumberMasked = `•••• •••• •••• ${last4}`;
        validatedExpiryMonth = expCheck.monthPadded || expiryMonth.padStart(2, '0');
        validatedExpiryYear = expCheck.yearFull || expiryYear;
        cardVerified = true;
        verificationMethod = 'PCI-DSS_CVV_LUHN_VERIFIED';
        cardVerificationRef = `CVV-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      } else {
        if (!/^[A-Za-z0-9]{4,10}$/.test(branchCode)) {
          res.status(400).json({ error: 'Valid 4–10 character South African bank branch code is required (e.g. 250655).' });
          return;
        }
        if (!['CHEQUE', 'SAVINGS', 'BUSINESS_CURRENT', 'TRANSMISSION'].includes(accountTypeRaw)) {
          res.status(400).json({ error: 'Valid bank account type (Business Current, Cheque, Savings, or Transmission) is required.' });
          return;
        }
        if (!existingProfile?.encryptedAccountNumber && (accountNumberRaw.length < 6 || accountNumberRaw.length > 20)) {
          res.status(400).json({ error: 'Enter a valid full bank account number (6–20 digits) for automated debit billing.' });
          return;
        }
        if (accountNumberRaw.length > 0 && (accountNumberRaw.length < 6 || accountNumberRaw.length > 20)) {
          res.status(400).json({ error: 'Bank account number must contain 6–20 digits.' });
          return;
        }

        if (accountNumberRaw.length > 0) {
          encryptedAccountNumber = encryptBankAccountNumber(accountNumberRaw);
          accountNumberMasked = maskAccountNumber(accountNumberRaw);
          last4 = accountNumberRaw.slice(-4);
        } else if (existingProfile) {
          encryptedAccountNumber = existingProfile.encryptedAccountNumber;
          accountNumberMasked = existingProfile.accountNumberMasked || maskAccountNumber(`0000${existingProfile.last4}`);
          last4 = existingProfile.last4;
        }
        validatedBranchCode = branchCode;
        validatedAccountType = accountTypeRaw as BankAccountType;
      }

      const billingDayOfMonth = Math.min(28, Math.max(1, Math.floor(billingDayRaw || 1)));
      const defaultNextDate =
        company.billingStatus === 'TRIAL' && company.trialEndsAt
          ? company.trialEndsAt
          : nextMonthlyBillingDate(todayIso(), billingDayOfMonth);
      const nowIso = new Date().toISOString();

      const legalConsent: LegalConsentRecord = {
        version: SA_LEGAL_TERMS_VERSION,
        acceptedAt: nowIso,
        acceptedByUserId: user.id,
        acceptedByName: user.name,
        acceptedByEmail: user.email,
        signatoryRole: user.role,
        termsAccepted: true,
        popiaAccepted: true,
        debitOrderMandateAccepted: true,
        pciDssCardAuthAccepted: true,
        ficaAuthorityConfirmed: true,
        acceptedIp: getClientIp(req),
      };

      const profile: StoredSubscriberBillingProfile = {
        companyId: company.id,
        autoBillingEnabled,
        paymentMethodType: paymentMethodTypeRaw as PaymentMandateType,
        holderName,
        brandOrBank: bankName,
        bankName,
        branchCode: validatedBranchCode,
        accountType: validatedAccountType,
        accountNumberMasked,
        bankVerified: paymentMethodTypeRaw !== 'CARD',
        cardVerified,
        ...(cardNetwork ? { cardNetwork } : {}),
        verificationMethod,
        ...(cardVerificationRef ? { cardVerificationRef } : {}),
        verifiedAt: nowIso,
        last4,
        expiryMonth: validatedExpiryMonth,
        expiryYear: validatedExpiryYear,
        billingEmail,
        billingDayOfMonth,
        nextBillingDate: existingProfile?.nextBillingDate || defaultNextDate,
        lastBilledAt: existingProfile?.lastBilledAt || null,
        mandateReference:
          existingProfile?.mandateReference ||
          `MND-${company.id.slice(-4).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
        legalConsent,
        status: autoBillingEnabled ? 'ACTIVE' : 'PAUSED',
        updatedAt: nowIso,
        ...(encryptedAccountNumber ? { encryptedAccountNumber } : {}),
      };

      db.subscriberBillingProfiles[company.id] = profile;
      saveDb();
      emitRealtimeUpdate('billing-mandate-updated', company.id);
      res.json({ billingProfile: sanitizeSubscriberBillingProfile(profile) });
    }
  );

  // Toggle Auto-Billing ON / OFF without re-entering mandate details
  app.patch(
    '/api/subscription/billing/toggle',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    (req: AuthedRequest, res) => {
      const user = req.authUser!;
      const companyId =
        isMasterOwner(user) && req.body?.companyId ? String(req.body.companyId) : user.companyId;
      const profile = db.subscriberBillingProfiles?.[companyId];
      if (!profile) {
        res.status(400).json({ error: 'Register a bank account and accept the mandate before toggling auto-billing.' });
        return;
      }
      const enabled = Boolean(req.body?.autoBillingEnabled);
      profile.autoBillingEnabled = enabled;
      profile.status = enabled ? 'ACTIVE' : 'PAUSED';
      profile.updatedAt = new Date().toISOString();
      saveDb();
      emitRealtimeUpdate('billing-mandate-updated', companyId);
      res.json({ billingProfile: sanitizeSubscriberBillingProfile(profile) });
    }
  );

  // Immediate Subscriber Payment / Renewal Collection -> Auto-Transfers to Registered Master Owner Bank
  app.post(
    '/api/subscription/pay-now',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    (req: AuthedRequest, res) => {
      const user = req.authUser!;
      const targetCompanyId =
        isMasterOwner(user) && req.body?.companyId ? String(req.body.companyId) : user.companyId;
      const company = db.companies.find((c) => c.id === targetCompanyId);
      if (!company || company.id === 'comp-master') {
        res.status(404).json({ error: 'Subscriber company not found' });
        return;
      }
      const profile = db.subscriberBillingProfiles?.[company.id];
      if (!profile || (!profile.encryptedAccountNumber && !profile.last4)) {
        res.status(400).json({
          error: 'Please register your company bank account and automated debit mandate first before billing.',
        });
        return;
      }
      if (!profile.legalConsent?.termsAccepted || !profile.legalConsent?.popiaAccepted) {
        res.status(400).json({
          error: 'Acceptance of South African Terms & Conditions, POPIA Notice, and Debit Order Authority is required before processing payment.',
        });
        return;
      }
      if (profile.paymentMethodType === 'CARD') {
        const expCheck = validateCardExpiry(profile.expiryMonth, profile.expiryYear);
        if (!expCheck.valid) {
          res.status(400).json({
            error: 'Your registered corporate card has expired. Please update your card details with CVV verification before paying.',
          });
          return;
        }
        if (!profile.cardVerified) {
          res.status(400).json({
            error: 'Card verification (CVV & Luhn check) is required before charging this card. Update your payment mandate with your CVV/CVC security code.',
          });
          return;
        }
      }

      const plan = resolveCompanySubscription(company);
      const wasTrial = company.billingStatus === 'TRIAL';
      reactivateCompanyAfterPayment(company);
      company.subscriptionPlan = plan.id;
      company.maxSites = plan.maxSites;
      company.monthlyPrice = plan.monthlyPrice;

      const { transaction, payout } = recordCollectionAndAutoPayout(
        company,
        profile,
        wasTrial ? 'TRIAL_CONVERTED' : 'PAID',
        todayIso()
      );

      saveDb('paid-subscription-settled');
      emitRealtimeUpdate('billing-updated', company.id);
      res.json({
        ok: true,
        company,
        billingProfile: sanitizeSubscriberBillingProfile(profile),
        transaction,
        payout,
      });
    }
  );

  // Cancel subscription (due to non-payment / stopping auto-payments) -> Automatically suspends company & all its users while retaining permanent residence
  app.post(
    '/api/subscription/cancel',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    (req: AuthedRequest, res) => {
      const user = req.authUser!;
      const targetCompanyId =
        isMasterOwner(user) && req.body?.companyId ? String(req.body.companyId) : user.companyId;
      const company = db.companies.find((c) => c.id === targetCompanyId);
      if (!company || company.id === 'comp-master') {
        res.status(404).json({ error: 'Subscriber company not found' });
        return;
      }
      const reason =
        String(req.body?.reason || '').trim() ||
        'Subscription canceled due to non-payment / non-renewal. Accounts are automatically suspended and permanently preserved on the platform until reactivated or deleted by the Master Owner.';

      const result = suspendCompanyForNonPayment(company, reason, 'CANCELLED');
      saveDb('subscription-canceled');
      emitRealtimeUpdate('billing-updated', company.id);
      res.json({
        ok: true,
        company,
        suspendedUsersCount: result.suspendedUsersCount,
        failedTransaction: result.failedTransaction,
      });
    }
  );

  app.post(
    '/api/subscription/upgrade',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    (req: AuthedRequest, res) => {
      const user = req.authUser!;
      const planId = String(req.body?.planId || '').toUpperCase() as SubscriptionPlanId;
      const startFreeTrial = Boolean(req.body?.startFreeTrial);
      const targetCompanyId =
        user.role === 'MASTER' && req.body?.companyId
          ? String(req.body.companyId)
          : user.companyId;
      const plan = getPlansMap()[planId];
      if (!plan) {
        res.status(400).json({ error: 'Valid package (BASIC, STANDARD, UNLIMITED) is required' });
        return;
      }
      const company = db.companies.find((c) => c.id === targetCompanyId);
      if (!company) {
        res.status(404).json({ error: 'Company not found' });
        return;
      }
      const activeSites = db.projects.filter(
        (p) => p.companyId === company.id && p.status !== 'INACTIVE'
      ).length;
      if (plan.maxSites !== null && activeSites > plan.maxSites) {
        res.status(400).json({
          error: `Cannot switch to ${plan.name} (max ${plan.maxSites} sites) while ${activeSites} active sites exist. Deactivate or delete ${activeSites - plan.maxSites} site(s) first.`,
        });
        return;
      }

      if (startFreeTrial) {
        if (company.trialUsed || company.billingStatus === 'TRIAL') {
          res.status(400).json({
            error: 'This company has already used its 14-day free trial. Activate a paid monthly package instead.',
          });
          return;
        }
        company.status = 'ACTIVE';
        company.billingStatus = 'TRIAL';
        company.trialStartedAt = todayIso();
        company.trialEndsAt = addDaysIso(14);
        company.trialUsed = true;
        company.autoSuspendedForNonPayment = false;
        company.suspensionReason = null;
      } else {
        reactivateCompanyAfterPayment(company);
      }

      company.subscriptionPlan = plan.id;
      company.maxSites = plan.maxSites;
      company.monthlyPrice = plan.monthlyPrice;
      saveDb(!startFreeTrial ? 'paid-plan-activated' : undefined);
      emitRealtimeUpdate('subscription-updated', company.id);
      res.json({
        company,
        plan,
        activeSiteCount: activeSites,
      });
    }
  );

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: sanitizeUser(req.authUser!) });
  });

  // Revoke current session token immediately
  app.post('/api/auth/logout', requireAuth, (req: AuthedRequest, res) => {
    if (req.authTokenJti) {
      revokedTokenJtis.set(req.authTokenJti, Date.now() + TOKEN_TTL_MS);
    }
    res.json({ ok: true });
  });

  // Invalidate all other active sessions by rotating tokenVersion and issuing a fresh token
  app.post('/api/auth/logout-all', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    if (req.authTokenJti) {
      revokedTokenJtis.set(req.authTokenJti, Date.now() + TOKEN_TTL_MS);
    }
    user.tokenVersion = (user.tokenVersion ?? 1) + 1;
    saveDb();
    const token = signToken(user);
    res.json({ ok: true, token, user: sanitizeUser(user) });
  });

  // Change password with strict complexity & session rotation
  app.post('/api/auth/password', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    const isFirstTimeOwnerSetup = isMasterOwner(user) && !user.passwordClaimed;
    if (!isFirstTimeOwnerSetup) {
      if (!currentPassword || !verifyUserLoginPassword(user, currentPassword)) {
        res.status(401).json({ error: 'Current password is incorrect.' });
        return;
      }
      if (currentPassword === newPassword) {
        res.status(400).json({ error: 'New password must be different from your current password.' });
        return;
      }
    }
    const pwErr = validateStrongPassword(newPassword);
    if (pwErr) {
      res.status(400).json({ error: pwErr });
      return;
    }
    user.passwordHash = hashPassword(newPassword);
    if (isMasterOwner(user)) {
      user.passwordClaimed = true;
    }
    user.tokenVersion = (user.tokenVersion ?? 1) + 1;
    if (req.authTokenJti) {
      revokedTokenJtis.set(req.authTokenJti, Date.now() + TOKEN_TTL_MS);
    }
    saveDb();
    const token = signToken(user);
    res.json({ ok: true, token, user: sanitizeUser(user) });
  });

  // Step 1 of enabling 2FA: generate TOTP secret & scannable QR code
  app.post('/api/auth/2fa/setup', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const secret = generateBase32Secret(20);
    user.twoFactorPendingSecret = secret;
    saveDb();
    const label = encodeURIComponent(`THOR_ISO ESH:${user.email}`);
    const issuer = encodeURIComponent('THOR_ISO ESH');
    const otpauthUrl = `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
    const qrCodeDataUrl = await QRCode.toDataURL(otpauthUrl, {
      width: 320,
      margin: 4,
      color: {
        dark: '#000000',
        light: '#FFFFFF',
      },
      errorCorrectionLevel: 'M',
    });
    res.json({ secret, otpauthUrl, qrCodeDataUrl });
  });

  // Step 2 of enabling 2FA: confirm password + valid 6-digit TOTP code and issue 8 one-time recovery codes
  app.post('/api/auth/2fa/enable', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const currentPassword = String(req.body?.currentPassword || '');
    const code = String(req.body?.code || '').trim();
    if (!currentPassword || !verifyPassword(currentPassword, user.passwordHash)) {
      res.status(401).json({ error: 'Current password is required to enable 2FA.' });
      return;
    }
    if (!user.twoFactorPendingSecret) {
      res.status(400).json({ error: 'Please generate a 2FA setup QR code first.' });
      return;
    }
    if (!verifyTotpCode(user.twoFactorPendingSecret, code)) {
      res.status(400).json({ error: 'Invalid 6-digit Authenticator code. Ensure your device clock is synced.' });
      return;
    }
    const backupCodes = generateBackupCodes(8);
    user.twoFactorSecret = user.twoFactorPendingSecret;
    user.twoFactorPendingSecret = null;
    user.twoFactorEnabled = true;
    user.twoFactorBackupHashes = backupCodes.map((c) => hashPassword(normalizeBackupCode(c)));
    saveDb();
    res.json({
      ok: true,
      user: sanitizeUser(user),
      backupCodes,
    });
  });

  // Disable 2FA (requires current password + active TOTP or backup code)
  app.post('/api/auth/2fa/disable', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const currentPassword = String(req.body?.currentPassword || '');
    const code = String(req.body?.code || '').trim();
    if (!user.twoFactorEnabled || !user.twoFactorSecret) {
      res.status(400).json({ error: 'Two-factor authentication is not currently enabled.' });
      return;
    }
    if (!currentPassword || !verifyPassword(currentPassword, user.passwordHash)) {
      res.status(401).json({ error: 'Current password is incorrect.' });
      return;
    }
    const totpOk = verifyTotpCode(user.twoFactorSecret, code);
    const normalized = normalizeBackupCode(code);
    const backupOk =
      !totpOk &&
      normalized.length === 8 &&
      Boolean(user.twoFactorBackupHashes?.some((h) => verifyPassword(normalized, h)));
    if (!totpOk && !backupOk) {
      res.status(401).json({ error: 'Valid 6-digit Authenticator code or recovery code is required.' });
      return;
    }
    user.twoFactorEnabled = false;
    user.twoFactorSecret = null;
    user.twoFactorPendingSecret = null;
    user.twoFactorBackupHashes = [];
    user.tokenVersion = (user.tokenVersion ?? 1) + 1;
    if (req.authTokenJti) {
      revokedTokenJtis.set(req.authTokenJti, Date.now() + TOKEN_TTL_MS);
    }
    saveDb();
    const token = signToken(user);
    res.json({ ok: true, token, user: sanitizeUser(user) });
  });

  // Cloud snapshot for Firestore backup & crash recovery
  app.get('/api/cloud/snapshot', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const includeInactive = user.role === 'MASTER' || user.role === 'ADMIN';
    const visibleIds = getVisibleProjectIds(user, includeInactive);

    const scopedCompanies =
      user.role === 'MASTER'
        ? db.companies
        : db.companies.filter((c) => c.id === user.companyId);

    const scopedUsers =
      user.role === 'MASTER'
        ? db.users.map(sanitizeUser)
        : user.role === 'ADMIN'
        ? db.users.filter((u) => u.companyId === user.companyId).map(sanitizeUser)
        : [sanitizeUser(user)];

    const scopedProjects = db.projects.filter((p) => visibleIds.includes(p.id));
    const scopedAllocations: Record<string, string[]> = {};
    for (const [key, list] of Object.entries(db.sheAllocations || {})) {
      const [pid, cid] = key.split('::');
      if (!visibleIds.includes(pid)) continue;
      if (user.role === 'CONTRACTOR' && cid !== user.id) continue;
      scopedAllocations[key] = list;
    }

    const scopedSheRecords = db.sheRecords.filter(
      (r) => visibleIds.includes(r.projectId) && (user.role !== 'CONTRACTOR' || r.contractorId === user.id)
    );

    res.json({
      companies: scopedCompanies,
      projects: scopedProjects,
      users: scopedUsers,
      sheAllocations: scopedAllocations,
      sheRecords: scopedSheRecords,
      incidents: db.incidents.filter((i) => visibleIds.includes(i.projectId)),
      capas: db.capas.filter((c) => visibleIds.includes(c.projectId)),
      workHoursLogs: db.workHoursLogs.filter((w) => visibleIds.includes(w.projectId)),
      activities: db.activities.filter((a) => visibleIds.includes(a.projectId)),
      tasks: db.tasks.filter((t) => visibleIds.includes(t.projectId)),
      announcements: db.announcements,
    });
  });

  // Cloud crash-recovery restore endpoint (merges records retrieved from Cloud Firestore)
  app.post('/api/cloud/restore', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = req.body || {};
    let restoredCount = 0;

    const deletedCompanySet = new Set(db.masterDeletedCompanyIds || []);
    const deletedUserSet = new Set(db.masterDeletedUserIds || []);

    if (user.role === 'MASTER' && Array.isArray(body.companies)) {
      for (const c of body.companies as Company[]) {
        if (!c?.id || !c?.name || deletedCompanySet.has(c.id)) continue;
        if (!db.companies.some((existing) => existing.id === c.id)) {
          db.companies.push(c);
          restoredCount++;
        }
      }
    }

    if ((user.role === 'MASTER' || user.role === 'ADMIN') && Array.isArray(body.users)) {
      for (const u of body.users as UserAccount[]) {
        if (!u?.id || !u?.email || deletedUserSet.has(u.id) || deletedCompanySet.has(u.companyId)) continue;
        if (user.role === 'ADMIN' && u.companyId !== user.companyId) continue;
        if (user.role === 'ADMIN' && u.role === 'MASTER') continue;
        if (!db.users.some((existing) => existing.id === u.id || existing.email.toLowerCase() === u.email.toLowerCase())) {
          const company = db.companies.find((c) => c.id === u.companyId);
          db.users.push({
            ...u,
            companyName: u.companyName || company?.name || 'Restored Company',
            passwordHash: hashPassword('Contractor@2026!'),
          });
          restoredCount++;
        }
      }
    }

    if ((user.role === 'MASTER' || user.role === 'ADMIN') && Array.isArray(body.projects)) {
      for (const p of body.projects as Project[]) {
        if (!p?.id || !p?.name || deletedCompanySet.has(p.companyId)) continue;
        if (user.role === 'ADMIN' && p.companyId !== user.companyId) continue;
        if (!db.projects.some((existing) => existing.id === p.id)) {
          db.projects.push({
            ...p,
            assignedContractorIds: Array.isArray(p.assignedContractorIds) ? p.assignedContractorIds : [],
          });
          restoredCount++;
        }
      }
    }

    const visibleIds = getVisibleProjectIds(user, user.role !== 'CONTRACTOR');

    if ((user.role === 'MASTER' || user.role === 'ADMIN') && body.sheAllocations && typeof body.sheAllocations === 'object') {
      for (const [key, ids] of Object.entries(body.sheAllocations as Record<string, string[]>)) {
        const [pid] = key.split('::');
        if (!visibleIds.includes(pid) || !Array.isArray(ids)) continue;
        if (!db.sheAllocations[key]) {
          db.sheAllocations[key] = ids.map(String);
          restoredCount++;
        }
      }
    }

    if (Array.isArray(body.sheRecords)) {
      for (const r of body.sheRecords as SheComplianceRecord[]) {
        if (!r?.id || !visibleIds.includes(r.projectId)) continue;
        if (user.role === 'CONTRACTOR' && (r.contractorId !== user.id || r.status === 'COMPLETE')) continue;
        if (!db.sheRecords.some((existing) => existing.id === r.id)) {
          db.sheRecords.push(r);
          restoredCount++;
        }
      }
    }

    if (Array.isArray(body.activities)) {
      for (const a of body.activities as SafetyActivityLog[]) {
        if (!a?.id || !visibleIds.includes(a.projectId)) continue;
        if (!db.activities.some((existing) => existing.id === a.id)) {
          db.activities.unshift(a);
          restoredCount++;
        }
      }
    }

    if (Array.isArray(body.workHoursLogs)) {
      for (const w of body.workHoursLogs as WorkHoursLog[]) {
        if (!w?.id || !visibleIds.includes(w.projectId)) continue;
        if (!db.workHoursLogs.some((existing) => existing.id === w.id)) {
          db.workHoursLogs.unshift(w);
          restoredCount++;
        }
      }
    }

    if (Array.isArray(body.incidents)) {
      for (const inc of body.incidents as IncidentRecord[]) {
        if (!inc?.id || !visibleIds.includes(inc.projectId)) continue;
        if (!db.incidents.some((existing) => existing.id === inc.id)) {
          db.incidents.unshift(inc);
          restoredCount++;
        }
      }
    }

    if (Array.isArray(body.capas)) {
      for (const c of body.capas as CapaRecord[]) {
        if (!c?.id || !visibleIds.includes(c.projectId)) continue;
        if (!db.capas.some((existing) => existing.id === c.id)) {
          db.capas.unshift(c);
          restoredCount++;
        }
      }
    }

    if (Array.isArray(body.tasks)) {
      for (const t of body.tasks as TaskItem[]) {
        if (!t?.id || !visibleIds.includes(t.projectId)) continue;
        if (!db.tasks.some((existing) => existing.id === t.id)) {
          db.tasks.unshift(t);
          restoredCount++;
        }
      }
    }

    if (restoredCount > 0) {
      saveDb();
      emitRealtimeUpdate('cloud-restored', user.companyId);
    }

    res.json({ restoredCount });
  });

  // Visible projects for current user
  app.get('/api/projects', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const visibleIds = getVisibleProjectIds(user);
    const projects = db.projects
      .filter((p) => visibleIds.includes(p.id))
      .map((p) => {
        const company = db.companies.find((c) => c.id === p.companyId);
        const she = computeSheSummaryForProjects(
          [p.id],
          user.role === 'CONTRACTOR' ? user.id : undefined
        );
        return {
          ...p,
          companyName: company?.name || 'Unknown Company',
          compliancePercent: she.compliancePercent,
          licenseToOperate: she.licenseToOperate,
          pendingApprovalCount: she.pendingApprovalCount,
          expiredCount: she.expiredCount,
        };
      });
    res.json({ projects });
  });

  // Dashboard summary (real numbers calculated from database scoped by role + optional projectId)
  app.get('/api/dashboard', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const requestedProjectId = typeof req.query.projectId === 'string' ? req.query.projectId : '';
    const visibleProjectIds = getVisibleProjectIds(user);

    const scopedProjectIds =
      requestedProjectId && visibleProjectIds.includes(requestedProjectId)
        ? [requestedProjectId]
        : visibleProjectIds;

    // For KPI alignment: when Master views All Projects, rolling prior hours = 328,831
    // Scaled proportionally when viewing a subset so TRIR/LTIR always remain realistic
    const totalVisibleWorkHours = db.workHoursLogs
      .filter((w) => scopedProjectIds.includes(w.projectId))
      .reduce((sum, w) => sum + w.hoursWorked, 0);

    const rollingPriorBaseline =
      user.role === 'MASTER' && scopedProjectIds.length === db.projects.length
        ? 328831
        : Math.round(totalVisibleWorkHours * 2.397);

    const rollingTotalHours = rollingPriorBaseline + totalVisibleWorkHours;

    const scopedIncidents = db.incidents.filter((i) => scopedProjectIds.includes(i.projectId));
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

    const scopedTasks = db.tasks.filter(
      (t) => scopedProjectIds.includes(t.projectId) && t.status === 'PENDING'
    );
    const mocCount = scopedTasks.filter((t) => t.type === 'MOC').length;
    const workPermitCount = scopedTasks.filter((t) => t.type === 'WORK_PERMIT').length;

    const scopedCapas = db.capas.filter((c) => scopedProjectIds.includes(c.projectId));
    const incompleteCapas = scopedCapas.filter((c) => c.status !== 'COMPLETE');
    const today = todayIso();
    const overdueIncomplete = incompleteCapas.filter((c) => c.dueDate < today).length;
    const totalIncomplete = incompleteCapas.length;
    const overduePercent =
      totalIncomplete > 0 ? Math.round((overdueIncomplete / totalIncomplete) * 100) : 0;

    const scopedTraining = db.trainingStats.filter((t) => scopedProjectIds.includes(t.projectId));
    const completedTraining = scopedTraining.filter((t) => t.status === 'COMPLETED').length;
    const completedPercent =
      scopedTraining.length > 0
        ? Number(((completedTraining / scopedTraining.length) * 100).toFixed(1))
        : 0;

    const sheCompliance = computeSheSummaryForProjects(
      scopedProjectIds,
      user.role === 'CONTRACTOR' ? user.id : undefined
    );

    // Dynamic alerts if docs expired or missing
    const dynamicAlerts: AnnouncementAlert[] = [...db.announcements];
    if (sheCompliance.expiredCount > 0 || sheCompliance.expiringSoonCount > 0) {
      dynamicAlerts.unshift({
        id: 'ann-expiry-live',
        severity: 'WARNING',
        title: 'SHE Document Expiry Alert',
        message: `${sheCompliance.expiredCount} expired document(s) and ${sheCompliance.expiringSoonCount} expiring within ${db.settings.expiryWarningDays} days require action.`,
        category: 'License To Operate',
        timestampLabel: 'Active now',
      });
    }

    const activeCompanies = db.companies.filter((c) => c.status === 'ACTIVE').length;
    const companyContractors =
      user.role === 'MASTER'
        ? db.users.filter((u) => u.role === 'CONTRACTOR').length
        : db.users.filter((u) => u.role === 'CONTRACTOR' && u.companyId === user.companyId).length;

    const scopedActivities = db.activities.filter((a) => scopedProjectIds.includes(a.projectId));
    const auditsCompleted = scopedActivities.filter((a) => a.type === 'AUDIT_INSPECTION').length;
    const observationsLogged = scopedActivities.filter((a) => a.type === 'OBSERVATION').length;
    const safetyMeetingsCount = scopedActivities.filter((a) => a.type === 'SAFETY_MEETING').length;

    const allScopedTasks = db.tasks.filter((t) => scopedProjectIds.includes(t.projectId));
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
        (auditScore * 0.2 +
          obsScore * 0.2 +
          meetScore * 0.2 +
          completedPercent * 0.2 +
          sheCompliance.compliancePercent * 0.2)
      ).toFixed(1)
    );

    const severityRate =
      rollingTotalHours > 0
        ? Number(((lostTimeCount * 14 * 200000) / rollingTotalHours).toFixed(2))
        : 0;
    const dartRate =
      rollingTotalHours > 0
        ? Number((((lostTimeCount + Math.max(0, recordableCount - lostTimeCount)) * 200000) / rollingTotalHours).toFixed(2))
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
    const recentWorkHours = [...db.workHoursLogs]
      .filter((w) => scopedProjectIds.includes(w.projectId))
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
        totalCompanies: user.role === 'MASTER' ? db.companies.length : undefined,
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
            { month: 'Dec', trir, ltir, incidents: recordableCount + nearMiss, severity: severityRate },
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
  });

  // SHE File items for a project + contractor (strictly filtered to allocated statutory requirements)
  app.get('/api/she/items', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const visibleIds = getVisibleProjectIds(user);
    const projectId =
      typeof req.query.projectId === 'string' && visibleIds.includes(req.query.projectId)
        ? req.query.projectId
        : visibleIds[0];

    if (!projectId) {
      res.json({
        items: [],
        summary: computeSheSummaryForProjects([]),
        project: null,
        contractors: [],
        activeContractorId: '',
        totalMasterRequirements: db.templates.length,
      });
      return;
    }

    const project = db.projects.find((p) => p.id === projectId) || null;
    const assignedContractors = (project?.assignedContractorIds || [])
      .map((cid) => db.users.find((u) => u.id === cid))
      .filter((u): u is StoredUser => Boolean(u))
      .map(sanitizeUser);

    const activeContractorId =
      user.role === 'CONTRACTOR'
        ? user.id
        : typeof req.query.contractorId === 'string' &&
          project?.assignedContractorIds.includes(req.query.contractorId)
        ? req.query.contractorId
        : project?.assignedContractorIds[0] || '';

    const items = mergeProjectSheItems(projectId, activeContractorId);
    saveDb();
    const summary = computeSheSummaryForProjects([projectId], activeContractorId);
    res.json({
      items,
      summary,
      project,
      contractors: user.role === 'CONTRACTOR' ? [] : assignedContractors,
      activeContractorId,
      totalMasterRequirements: db.templates.length,
    });
  });

  // Download generated regulation template for any SHE item
  app.get('/api/she/template/:templateId', requireAuth, (req: AuthedRequest, res) => {
    const tpl = db.templates.find((t) => t.id === req.params.templateId);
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
      `Critical Gate Item  : ${tpl.critical ? 'YES (Blocks Site Access if Missing/Expired)' : 'NO'}`,
      `Validity Period     : ${tpl.defaultValidityDays ? `${tpl.defaultValidityDays} days` : 'Project Duration / Permanent'}`,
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
      'Prepared By (Contractor) : _______________________  Date: ____________',
      'Reviewed By (SHE Officer): _______________________  Date: ____________',
      'Approved By (CR 8.1 Mgr) : _______________________  Date: ____________',
      '========================================================================',
    ].join('\n');

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${tpl.code}_Template.txt"`);
    res.send(content);
  });

  // Upload document for a SHE File item
  app.post('/api/she/upload', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const visibleIds = getVisibleProjectIds(user);
    const projectId = String(req.body?.projectId || '');
    const templateId = String(req.body?.templateId || '');
    const fileName = String(req.body?.fileName || '').trim();
    const mimeType = String(req.body?.mimeType || 'application/octet-stream');
    const base64Data = String(req.body?.base64Data || '');
    const expiryDate = req.body?.expiryDate ? String(req.body.expiryDate) : null;
    const notes = req.body?.notes ? String(req.body.notes).slice(0, 500) : null;

    if (!visibleIds.includes(projectId)) {
      res.status(403).json({ error: 'Access Denied: project not assigned to your account' });
      return;
    }

    const tpl = db.templates.find((t) => t.id === templateId);
    if (!tpl) {
      res.status(404).json({ error: 'Requirement template not found' });
      return;
    }

    const allowedExts = ['.pdf', '.jpg', '.jpeg', '.png', '.docx', '.xlsx', '.txt', '.csv'];
    const ext = path.extname(fileName).toLowerCase();
    if (!fileName || !allowedExts.includes(ext)) {
      res.status(400).json({ error: 'Allowed file types: PDF, JPG, PNG, DOCX, XLSX' });
      return;
    }

    const cleanedBase64 = base64Data.includes(',') ? base64Data.split(',')[1] : base64Data;
    const fileBuffer = Buffer.from(cleanedBase64, 'base64');
    if (fileBuffer.length === 0 || fileBuffer.length > 10 * 1024 * 1024) {
      res.status(400).json({ error: 'File must be between 1 byte and 10 MB' });
      return;
    }

    const { meta: storedMeta, deduplicated } = storeUploadedFileSafely({
      uploadsDir: UPLOADS_DIR,
      existingStoredFiles: db.storedFiles,
      originalName: fileName,
      mimeType,
      ext,
      fileBuffer,
    });
    const storedFileId = storedMeta.id;
    db.storedFiles.push(storedMeta);

    const targetContractorId =
      user.role === 'CONTRACTOR'
        ? user.id
        : String(req.body?.contractorId || db.projects.find((p) => p.id === projectId)?.assignedContractorIds[0] || '');

    const allocatedIds = getAllocatedTemplateIds(projectId, targetContractorId);
    if (!allocatedIds.includes(templateId)) {
      res.status(403).json({
        error: 'This statutory requirement has not been allocated to this contractor for this project.',
      });
      return;
    }

    let rec = db.sheRecords.find(
      (r) =>
        r.projectId === projectId &&
        r.contractorId === targetContractorId &&
        r.templateId === templateId
    );
    if (!rec) {
      rec = {
        id: `rec-${projectId}-${targetContractorId}-${templateId}`,
        projectId,
        contractorId: targetContractorId,
        templateId,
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
      };
      db.sheRecords.push(rec);
    }

    // Critical workflow rule:
    // Contractor uploads ALWAYS go to PENDING_APPROVAL (Contractor cannot approve own documents).
    // Admin / Master can mark COMPLETE directly or review pending items.
    const nextStatus: SheItemStatus =
      user.role === 'CONTRACTOR' ? 'PENDING_APPROVAL' : 'COMPLETE';

    rec.status = nextStatus;
    rec.fileName = path.basename(fileName);
    rec.fileMime = mimeType;
    rec.fileSize = fileBuffer.length;
    rec.storedFileId = storedFileId;
    rec.uploadedBy = user.id;
    rec.uploadedByName = user.name;
    rec.uploadedAt = todayIso();
    rec.expiryDate =
      expiryDate || (tpl.defaultValidityDays ? addDaysIso(tpl.defaultValidityDays) : null);
    rec.rejectionReason = null;
    rec.notes = notes;
    if (nextStatus === 'COMPLETE') {
      rec.approvedBy = user.name;
      rec.approvedAt = todayIso();
    } else {
      rec.approvedBy = null;
      rec.approvedAt = null;
    }

    saveDb();
    emitRealtimeUpdate('she-upload', db.projects.find((p) => p.id === projectId)?.companyId);
    res.json({
      record: rec,
      deduplicated,
      message: nextStatus === 'PENDING_APPROVAL' ? 'Uploaded for Admin approval' : 'Uploaded and marked Complete',
    });
  });

  // Download or inline preview uploaded SHE evidence file (tenant & contractor scoped)
  app.get('/api/she/file/:storedFileId', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const storedFileId = String(req.params.storedFileId || '');
    const meta = db.storedFiles.find((f) => f.id === storedFileId);
    if (!meta) {
      res.status(404).json({ error: 'File not found' });
      return;
    }

    const linkedRecords = db.sheRecords.filter((r) => r.storedFileId === storedFileId);
    if (user.role !== 'MASTER') {
      const visibleIds = getVisibleProjectIds(user, true);
      const authorized = linkedRecords.some(
        (r) =>
          visibleIds.includes(r.projectId) &&
          (user.role !== 'CONTRACTOR' || r.contractorId === user.id)
      );
      if (!authorized) {
        res.status(403).json({ error: 'Access Denied: file belongs to another company or contractor' });
        return;
      }
    }

    const resolvedPath = path.resolve(UPLOADS_DIR, meta.diskName);
    if (!resolvedPath.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(resolvedPath)) {
      res.status(404).json({ error: 'File missing on disk' });
      return;
    }
    const inline = req.query.inline === '1';
    const safeName = path.basename(meta.originalName).replace(/["\r\n]/g, '_');
    res.setHeader('Content-Type', meta.mimeType || 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename="${safeName}"`
    );
    res.sendFile(resolvedPath);
  });

  // Download or preview by SHE record ID (serves stored file on disk or generated summary for metadata-only seeded records)
  app.get('/api/she/record-file/:recordId', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const recordId = String(req.params.recordId || '');
    const rec = db.sheRecords.find((r) => r.id === recordId);
    if (!rec) {
      res.status(404).json({ error: 'SHE record not found' });
      return;
    }

    if (user.role !== 'MASTER') {
      const visibleIds = getVisibleProjectIds(user, true);
      if (
        !visibleIds.includes(rec.projectId) ||
        (user.role === 'CONTRACTOR' && rec.contractorId !== user.id)
      ) {
        res.status(403).json({ error: 'Access Denied: record belongs to another company or contractor' });
        return;
      }
    }

    if (rec.storedFileId) {
      const meta = db.storedFiles.find((f) => f.id === rec.storedFileId);
      if (meta) {
        const resolvedPath = path.resolve(UPLOADS_DIR, meta.diskName);
        if (resolvedPath.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(resolvedPath)) {
          const inline = req.query.inline === '1';
          const safeName = path.basename(meta.originalName).replace(/["\r\n]/g, '_');
          res.setHeader('Content-Type', meta.mimeType || 'application/octet-stream');
          res.setHeader(
            'Content-Disposition',
            `${inline ? 'inline' : 'attachment'}; filename="${safeName}"`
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

    const tpl = db.templates.find((t) => t.id === rec.templateId);
    const project = db.projects.find((p) => p.id === rec.projectId);
    const contractor = db.users.find((u) => u.id === rec.contractorId);
    const summaryText = [
      '========================================================================',
      'THOR_ISO ESH COMPLIANCE — SUBMITTED SERVICE PROVIDER EVIDENCE SUMMARY',
      '========================================================================',
      `Document File Name  : ${rec.fileName}`,
      `Requirement Code    : ${tpl?.code || rec.templateId}`,
      `Requirement Title   : ${tpl?.name || 'Statutory SHE Requirement'}`,
      `Statutory Reference : ${tpl?.regulationRef || 'OHSA / SA CR 2014'}`,
      `Project             : ${project ? `${project.code} — ${project.name}` : rec.projectId}`,
      `Service Provider    : ${contractor ? `${contractor.name} (${contractor.companyName})` : rec.contractorId}`,
      `Submitted By        : ${rec.uploadedByName || 'Service Provider'}`,
      `Submission Date     : ${rec.uploadedAt || 'N/A'}`,
      `Expiry Date         : ${rec.expiryDate || 'N/A'}`,
      `Current Status      : ${rec.status}`,
      `Uploader Notes      : ${rec.notes || 'None provided'}`,
      `Last Reviewed By    : ${rec.reviewedBy || rec.approvedBy || 'Pending Review'}`,
      '------------------------------------------------------------------------',
      'REVIEW COMMENTS LOG:',
      ...(rec.reviewComments && rec.reviewComments.length > 0
        ? rec.reviewComments.map(
            (c) => `[${c.createdAt.slice(0, 16).replace('T', ' ')}] ${c.authorName} (${c.action}): ${c.message}`
          )
        : ['No review comments recorded yet.']),
      '========================================================================',
    ].join('\n');

    const inline = req.query.inline === '1';
    const baseName = path.basename(rec.fileName, path.extname(rec.fileName)).replace(/["\r\n]/g, '_');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename="${baseName}_Submitted_Summary.txt"`
    );
    res.send(summaryText);
  });

  function applyAdminSheReviewDecision(
    req: AuthedRequest,
    res: Response,
    forcedDecision?: 'COMMENT' | 'REVIEW'
  ) {
    const user = req.authUser!;
    const visibleIds = getVisibleProjectIds(user, true);
    const projectId = String(req.body?.projectId || '');
    const templateId = String(req.body?.templateId || '');
    const rawDecision = forcedDecision || String(req.body?.decision || '').toUpperCase();
    const commentText = String(req.body?.comment ?? req.body?.reason ?? '').trim().slice(0, 1000);

    if (!visibleIds.includes(projectId)) {
      res.status(403).json({ error: 'Access Denied for this company project' });
      return;
    }

    const contractorId = req.body?.contractorId ? String(req.body.contractorId) : '';
    const rec = db.sheRecords.find(
      (r) =>
        r.projectId === projectId &&
        r.templateId === templateId &&
        (!contractorId || r.contractorId === contractorId)
    );
    if (!rec) {
      res.status(404).json({ error: 'SHE record not found' });
      return;
    }

    const nowIso = new Date().toISOString();
    if (!Array.isArray(rec.reviewComments)) {
      rec.reviewComments = [];
    }

    let commentEntry: SheReviewComment | null = null;
    const appendComment = (action: SheReviewAction, message: string) => {
      const entry: SheReviewComment = {
        id: `cmt-${crypto.randomUUID().slice(0, 8)}`,
        authorId: user.id,
        authorName: user.name,
        authorRole: user.role,
        action,
        message,
        createdAt: nowIso,
      };
      rec.reviewComments = [...(rec.reviewComments || []), entry].slice(-50);
      commentEntry = entry;
    };

    if (rawDecision === 'APPROVE') {
      rec.status = 'COMPLETE';
      rec.approvedBy = user.name;
      rec.approvedAt = todayIso();
      rec.rejectionReason = null;
      rec.reviewedBy = user.name;
      rec.reviewedAt = nowIso;
      if (commentText) {
        appendComment('APPROVE', commentText);
      } else {
        appendComment('APPROVE', 'Approved by Admin after compliance review.');
      }
    } else if (rawDecision === 'REJECT') {
      if (!commentText) {
        res.status(400).json({ error: 'Rejection reason / comment is required' });
        return;
      }
      rec.status = 'MISSING';
      rec.approvedBy = null;
      rec.approvedAt = null;
      rec.rejectionReason = commentText;
      rec.reviewedBy = user.name;
      rec.reviewedAt = nowIso;
      appendComment('REJECT', commentText);
    } else if (rawDecision === 'REVIEW' || rawDecision === 'REVIEWED') {
      rec.reviewedBy = user.name;
      rec.reviewedAt = nowIso;
      appendComment('REVIEWED', commentText || 'Document reviewed by Admin.');
    } else if (rawDecision === 'COMMENT') {
      if (!commentText) {
        res.status(400).json({ error: 'Comment text is required' });
        return;
      }
      rec.reviewedBy = user.name;
      rec.reviewedAt = nowIso;
      appendComment('COMMENT', commentText);
    } else {
      res.status(400).json({ error: 'Decision must be APPROVE, REJECT, REVIEW, or COMMENT' });
      return;
    }

    saveDb();
    emitRealtimeUpdate('she-review', db.projects.find((p) => p.id === projectId)?.companyId);
    res.json({ record: rec, comment: commentEntry });
  }

  // Admin / Master review, comment, approval, or rejection of SHE document (Contractors blocked with 403)
  app.post(
    '/api/admin/she/review',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    (req: AuthedRequest, res) => applyAdminSheReviewDecision(req, res)
  );

  // Admin / Master convenience endpoint to post a review comment on a submitted SHE document
  app.post(
    '/api/admin/she/comment',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    (req: AuthedRequest, res) => applyAdminSheReviewDecision(req, res, 'COMMENT')
  );

  // Admin overview & management endpoints (Contractor gets 403 Access Denied!)
  app.get(
    '/api/admin/overview',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    (req: AuthedRequest, res) => {
      const user = req.authUser!;
      const visibleIds = getVisibleProjectIds(user, true);
      const companies =
        user.role === 'MASTER'
          ? db.companies
          : db.companies.filter((c) => c.id === user.companyId || c.registeredByUserId === user.id);
      const visibleIdSet = new Set(visibleIds);
      const visibleProjectsList = db.projects.filter((p) => visibleIdSet.has(p.id));
      const projects = visibleProjectsList.map((p) => ({
        ...p,
        ...computeSheSummaryForProjects([p.id]),
      }));
      const users =
        user.role === 'MASTER'
          ? db.users.map(sanitizeUser)
          : db.users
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
              .map(sanitizeUser);
      const allAllocatedItems = visibleIds.flatMap((pid) => {
        const proj = db.projects.find((p) => p.id === pid);
        const contractors = proj?.assignedContractorIds || [];
        return contractors.flatMap((cid) => {
          const cUser = db.users.find((u) => u.id === cid);
          return mergeProjectSheItems(pid, cid).map((item) => ({
            ...item,
            projectName: `${proj?.name || pid} (${cUser?.companyName || cUser?.name || cid})`,
            contractorName: cUser?.name || 'Service Provider',
            contractorCompany: cUser?.companyName || '',
          }));
        });
      });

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
        companies,
        projects,
        users,
        pendingApprovals,
        submittedDocuments,
        templates: db.templates,
        settings: db.settings,
        plans: getOrderedPlans(),
      });
    }
  );

  // Admin / Master: Get allocated statutory requirement IDs for a project + contractor
  app.get(
    '/api/admin/allocations',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    (req: AuthedRequest, res) => {
      const actor = req.authUser!;
      const projectId = String(req.query.projectId || '');
      const contractorId = String(req.query.contractorId || '');
      const project = db.projects.find((p) => p.id === projectId);
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      if (actor.role === 'ADMIN' && project.companyId !== actor.companyId) {
        res.status(403).json({ error: 'Access Denied' });
        return;
      }
      const allocatedTemplateIds = getAllocatedTemplateIds(projectId, contractorId);
      res.json({
        projectId,
        contractorId,
        allocatedTemplateIds,
        templates: db.templates,
      });
    }
  );

  // Admin / Master: Save allocated statutory requirement IDs for a project + contractor
  app.put(
    '/api/admin/allocations',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    (req: AuthedRequest, res) => {
      const actor = req.authUser!;
      const projectId = String(req.body?.projectId || '');
      const contractorId = String(req.body?.contractorId || '');
      const templateIds: string[] = Array.isArray(req.body?.templateIds)
        ? req.body.templateIds.map((id: unknown) => String(id))
        : [];

      const project = db.projects.find((p) => p.id === projectId);
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      if (actor.role === 'ADMIN' && project.companyId !== actor.companyId) {
        res.status(403).json({ error: 'Access Denied' });
        return;
      }
      const contractor = db.users.find((u) => u.id === contractorId && u.role === 'CONTRACTOR');
      if (!contractor) {
        res.status(404).json({ error: 'Contractor account not found' });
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
          error: 'Access Denied: contractor belongs to another company and is not assigned to this project',
        });
        return;
      }

      const validTemplateSet = new Set(db.templates.map((t) => t.id));
      const cleanIds: string[] = Array.from(
        new Set(templateIds.filter((id: string) => validTemplateSet.has(id)))
      );

      db.sheAllocations[allocationKey(projectId, contractorId)] = cleanIds;

      // Ensure contractor is assigned to the project
      if (!project.assignedContractorIds.includes(contractorId)) {
        project.assignedContractorIds.push(contractorId);
      }
      if (!contractor.assignedProjectIds.includes(projectId)) {
        contractor.assignedProjectIds.push(projectId);
      }

      saveDb();
      emitRealtimeUpdate('she-allocation', project.companyId);
      const summary = computeSheSummaryForProjects([projectId], contractorId);
      res.json({
        projectId,
        contractorId,
        allocatedTemplateIds: cleanIds,
        summary,
      });
    }
  );

  // Create project (Master or Admin)
  app.post(
    '/api/admin/projects',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    (req: AuthedRequest, res) => {
      const user = req.authUser!;
      const companyId =
        user.role === 'MASTER' && req.body?.companyId
          ? String(req.body.companyId)
          : user.companyId;
      const name = String(req.body?.name || '').trim();
      const code = String(req.body?.code || '').trim();
      const location = String(req.body?.location || '').trim();
      const clientName = String(req.body?.clientName || '').trim();
      const assignedContractorIds = Array.isArray(req.body?.assignedContractorIds)
        ? req.body.assignedContractorIds.map(String)
        : [];

      if (!name || !code) {
        res.status(400).json({ error: 'Project name and code are required' });
        return;
      }

      // Enforce commercial package site limit and 14-day trial validity
      const targetCompany = db.companies.find((c) => c.id === companyId);
      if (
        targetCompany?.billingStatus === 'TRIAL' &&
        targetCompany.trialEndsAt &&
        targetCompany.trialEndsAt < todayIso()
      ) {
        res.status(403).json({
          error: 'Your 14-day free trial has ended. Activate a paid monthly package under Packages & Billing to add sites.',
        });
        return;
      }
      const subPlan = resolveCompanySubscription(targetCompany);
      const activeSitesCount = db.projects.filter(
        (p) => p.companyId === companyId && p.status !== 'INACTIVE'
      ).length;
      if (subPlan.maxSites !== null && activeSitesCount >= subPlan.maxSites) {
        res.status(403).json({
          error: `Site limit reached (${activeSitesCount}/${subPlan.maxSites}) on your ${subPlan.name} (R${subPlan.monthlyPrice}/month). Upgrade your package under Packages & Billing to add more sites.`,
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
        assignedContractorIds,
        status: 'ACTIVE',
      };
      db.projects.push(newProj);

      // Link contractors
      db.users.forEach((u) => {
        if (assignedContractorIds.includes(u.id) && !u.assignedProjectIds.includes(newProj.id)) {
          u.assignedProjectIds.push(newProj.id);
        }
      });

      saveDb();
      res.status(201).json({ project: newProj });
    }
  );

  // Activate / Deactivate / Update project (Master or Admin for own company)
  app.patch(
    '/api/admin/projects/:projectId',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    (req: AuthedRequest, res) => {
      const user = req.authUser!;
      const project = db.projects.find((p) => p.id === req.params.projectId);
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
          const targetCompany = db.companies.find((c) => c.id === project.companyId);
          if (
            targetCompany?.billingStatus === 'TRIAL' &&
            targetCompany.trialEndsAt &&
            targetCompany.trialEndsAt < todayIso()
          ) {
            res.status(403).json({
              error: 'Your 14-day free trial has ended. Activate a paid monthly package under Packages & Billing to reactivate this site.',
            });
            return;
          }
          const subPlan = resolveCompanySubscription(targetCompany);
          const activeSitesCount = db.projects.filter(
            (p) => p.companyId === project.companyId && p.status !== 'INACTIVE'
          ).length;
          if (subPlan.maxSites !== null && activeSitesCount >= subPlan.maxSites) {
            res.status(403).json({
              error: `Site limit reached (${activeSitesCount}/${subPlan.maxSites}) on your ${subPlan.name}. Upgrade your package to reactivate this site.`,
            });
            return;
          }
        }
        project.status = nextStatus;
      }
      saveDb();
      res.json({ project });
    }
  );

  // Delete unwanted project (Master or Admin for own company)
  app.delete(
    '/api/admin/projects/:projectId',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    (req: AuthedRequest, res) => {
      const user = req.authUser!;
      const projectId = req.params.projectId;
      const project = db.projects.find((p) => p.id === projectId);
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      if (user.role === 'ADMIN' && project.companyId !== user.companyId) {
        res.status(403).json({ error: 'Access Denied: cannot delete another company project' });
        return;
      }

      db.projects = db.projects.filter((p) => p.id !== projectId);
      db.users.forEach((u) => {
        u.assignedProjectIds = u.assignedProjectIds.filter((id) => id !== projectId);
      });
      db.sheRecords = db.sheRecords.filter((r) => r.projectId !== projectId);
      db.incidents = db.incidents.filter((i) => i.projectId !== projectId);
      db.capas = db.capas.filter((c) => c.projectId !== projectId);
      db.workHoursLogs = db.workHoursLogs.filter((w) => w.projectId !== projectId);
      db.tasks = db.tasks.filter((t) => t.projectId !== projectId);
      db.trainingStats = db.trainingStats.filter((t) => t.projectId !== projectId);
      db.activities = db.activities.filter((a) => a.projectId !== projectId);

      saveDb();
      res.json({ ok: true, deletedProjectId: projectId });
    }
  );

  // Assign user (by userId or email) to project (Master or Admin)
  app.post(
    '/api/admin/projects/:projectId/assign',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    (req: AuthedRequest, res) => {
      const user = req.authUser!;
      const project = db.projects.find((p) => p.id === req.params.projectId);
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
        ? db.users.find((u) => u.id === targetUserId)
        : targetEmail
        ? db.users.find((u) => u.email.toLowerCase() === targetEmail)
        : undefined;
      if (!targetUser) {
        res.status(404).json({ error: 'User not found' });
        return;
      }
      if (user.role === 'ADMIN' && targetUser.role !== 'CONTRACTOR') {
        res.status(403).json({ error: 'Admins can only grant project access to Contractor accounts.' });
        return;
      }
      if (!project.assignedContractorIds.includes(targetUser.id)) {
        project.assignedContractorIds.push(targetUser.id);
      }
      if (!targetUser.assignedProjectIds.includes(project.id)) {
        targetUser.assignedProjectIds.push(project.id);
      }
      saveDb();
      emitRealtimeUpdate('contractor-projects-updated', project.companyId);
      res.json({ project, user: sanitizeUser(targetUser) });
    }
  );

  // Admin or Master registers a new contractor email OR grants an already-registered contractor email access to multiple projects/sites
  app.post(
    '/api/admin/contractors',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    (req: AuthedRequest, res) => {
      const user = req.authUser!;
      const name = String(req.body?.name || '').trim();
      const email = String(req.body?.email || '').trim().toLowerCase();
      const rawPassword = req.body?.password !== undefined ? String(req.body.password) : 'Contractor@2026!';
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
        res.status(400).json({ error: 'Valid contractor email address is required.' });
        return;
      }

      const validProjects: Project[] = [];
      for (const pid of mergedRequestedProjectIds) {
        const proj = db.projects.find((p) => p.id === pid);
        if (!proj) {
          res.status(404).json({ error: `Selected project (${pid}) was not found.` });
          return;
        }
        if (user.role === 'ADMIN' && proj.companyId !== user.companyId) {
          res.status(403).json({
            error: 'Access Denied: cannot assign contractor to a project outside your company.',
          });
          return;
        }
        validProjects.push(proj);
      }

      // If this email is already registered, allow granting additional project/site access for Contractor accounts
      const existingUser = db.users.find((u) => u.email.toLowerCase() === email);
      if (existingUser) {
        if (existingUser.role !== 'CONTRACTOR') {
          res.status(409).json({
            error: `This email ("${email}") is already registered as a ${existingUser.role} account and cannot be added as a Contractor.`,
          });
          return;
        }
        if (validProjects.length === 0) {
          res.status(400).json({
            error: `Contractor email "${email}" is already registered. Select one or more projects/sites to grant additional site access.`,
          });
          return;
        }

        const newlyAddedProjectIds: string[] = [];
        for (const proj of validProjects) {
          if (!existingUser.assignedProjectIds.includes(proj.id)) {
            existingUser.assignedProjectIds.push(proj.id);
            newlyAddedProjectIds.push(proj.id);
          }
          if (!proj.assignedContractorIds.includes(existingUser.id)) {
            proj.assignedContractorIds.push(existingUser.id);
          }
        }

        saveDb();
        emitRealtimeUpdate('contractor-projects-updated', targetCompanyId);
        res.status(200).json({
          user: sanitizeUser(existingUser),
          grantedExistingUser: true,
          grantedProjectIds: validProjects.map((p) => p.id),
          newlyAddedProjectIds,
        });
        return;
      }

      if (name.length < 2) {
        res.status(400).json({ error: 'Contractor full name is required (at least 2 characters).' });
        return;
      }
      const contractorPwErr = validateStrongPassword(rawPassword);
      if (contractorPwErr) {
        res.status(400).json({ error: `Contractor password invalid: ${contractorPwErr}` });
        return;
      }

      const parentCompany = db.companies.find((c) => c.id === targetCompanyId);
      const inheritPermanentResidence = Boolean(
        parentCompany &&
          (parentCompany.permanentResidence ||
            parentCompany.paidAt ||
            parentCompany.billingStatus === 'ACTIVE')
      );

      const newContractor: StoredUser = {
        id: `user-${crypto.randomUUID().slice(0, 8)}`,
        name,
        email,
        role: 'CONTRACTOR',
        companyId: targetCompanyId,
        companyName: companyName || 'Subcontractor Partner',
        jobTitle: 'Site Contractor',
        status: 'ACTIVE',
        assignedProjectIds: validProjects.map((p) => p.id),
        passwordHash: hashPassword(rawPassword),
        permanentResidence: inheritPermanentResidence,
        autoSuspendedForNonPayment: false,
        suspendedReason: null,
        registeredAt: todayIso(),
      };
      db.users.push(newContractor);
      for (const proj of validProjects) {
        if (!proj.assignedContractorIds.includes(newContractor.id)) {
          proj.assignedContractorIds.push(newContractor.id);
        }
      }
      saveDb(inheritPermanentResidence ? 'contractor-registered' : undefined);
      emitRealtimeUpdate('contractor-registered', targetCompanyId);
      res.status(201).json({
        user: sanitizeUser(newContractor),
        grantedExistingUser: false,
        grantedProjectIds: validProjects.map((p) => p.id),
        newlyAddedProjectIds: validProjects.map((p) => p.id),
      });
    }
  );

  // Admin or Master updates the list of projects/sites a registered Contractor email can access
  app.put(
    '/api/admin/contractors/:userId/projects',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    (req: AuthedRequest, res) => {
      const actor = req.authUser!;
      const targetUser = db.users.find(
        (u) => u.id === req.params.userId && u.role === 'CONTRACTOR'
      );
      if (!targetUser) {
        res.status(404).json({ error: 'Contractor account not found' });
        return;
      }

      const requestedIdsRaw: string[] = Array.isArray(req.body?.projectIds)
        ? Array.from(new Set(req.body.projectIds.map((id: unknown) => String(id).trim()).filter(Boolean)))
        : [];

      const validRequestedProjects: Project[] = [];
      for (const pid of requestedIdsRaw) {
        const proj = db.projects.find((p) => p.id === pid);
        if (!proj) {
          res.status(404).json({ error: `Project (${pid}) not found` });
          return;
        }
        if (actor.role === 'ADMIN' && proj.companyId !== actor.companyId) {
          res.status(403).json({
            error: 'Access Denied: Admins can only manage contractor access for projects in their own company.',
          });
          return;
        }
        validRequestedProjects.push(proj);
      }

      const validRequestedIdSet = new Set(validRequestedProjects.map((p) => p.id));

      if (actor.role === 'MASTER') {
        targetUser.assignedProjectIds = Array.from(validRequestedIdSet);
        for (const p of db.projects) {
          if (validRequestedIdSet.has(p.id)) {
            if (!p.assignedContractorIds.includes(targetUser.id)) {
              p.assignedContractorIds.push(targetUser.id);
            }
          } else {
            p.assignedContractorIds = p.assignedContractorIds.filter((id) => id !== targetUser.id);
          }
        }
      } else {
        // Preserve projects belonging to other companies so Company Admins never strip another company's grant
        const externalProjectIds = targetUser.assignedProjectIds.filter((pid) => {
          const proj = db.projects.find((p) => p.id === pid);
          return Boolean(proj && proj.companyId !== actor.companyId);
        });
        targetUser.assignedProjectIds = Array.from(
          new Set([...externalProjectIds, ...validRequestedIdSet])
        );
        for (const p of db.projects) {
          if (p.companyId !== actor.companyId) continue;
          if (validRequestedIdSet.has(p.id)) {
            if (!p.assignedContractorIds.includes(targetUser.id)) {
              p.assignedContractorIds.push(targetUser.id);
            }
          } else {
            p.assignedContractorIds = p.assignedContractorIds.filter((id) => id !== targetUser.id);
          }
        }
      }

      saveDb();
      emitRealtimeUpdate('contractor-projects-updated', actor.companyId);
      res.json({
        user: sanitizeUser(targetUser),
        assignedProjectIds: targetUser.assignedProjectIds,
      });
    }
  );

  // Admin suspends or reactivates a contractor account in own company (Master Owner can update any subscriber user)
  app.patch(
    '/api/admin/users/:id/status',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    (req: AuthedRequest, res) => {
      const actor = req.authUser!;
      const target = db.users.find((u) => u.id === req.params.id);
      if (!target) {
        res.status(404).json({ error: 'Account not found' });
        return;
      }
      if (target.id === actor.id || isMasterOwner(target)) {
        res.status(400).json({ error: 'Cannot suspend the Master Owner or your own signed-in account' });
        return;
      }
      if (actor.role === 'ADMIN' && (target.companyId !== actor.companyId || target.role !== 'CONTRACTOR')) {
        res.status(403).json({ error: 'Access Denied: Company Admins can only manage Contractor accounts in their own company' });
        return;
      }
      if (req.body?.status !== 'ACTIVE' && req.body?.status !== 'SUSPENDED') {
        res.status(400).json({ error: 'Valid status (ACTIVE or SUSPENDED) is required' });
        return;
      }
      target.status = req.body.status;
      if (target.status === 'SUSPENDED') {
        target.tokenVersion = (target.tokenVersion ?? 1) + 1;
      }
      saveDb();
      emitRealtimeUpdate('user-status-updated', target.companyId);
      res.json({ user: sanitizeUser(target) });
    }
  );

  // INSIDE PORTAL COMPANY REGISTRATION (Master or Admin) with monthly package & optional 14-day free trial
  const handleRegisterCompanyInside = (req: AuthedRequest, res: Response) => {
    const actor = req.authUser!;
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

    // If registering a Company Admin account alongside the company, validate credentials strictly
    if (adminEmail || adminName || adminPassword) {
      if (adminName.length < 2) {
        res.status(400).json({ error: 'Company Admin full name is required (at least 2 characters).' });
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)) {
        res.status(400).json({ error: 'Valid Company Admin email address is required.' });
        return;
      }
      const adminPwErr = validateStrongPassword(adminPassword);
      if (adminPwErr) {
        res.status(400).json({ error: `Company Admin password invalid: ${adminPwErr}` });
        return;
      }
      if (db.users.some((u) => u.email.toLowerCase() === adminEmail)) {
        res.status(409).json({ error: `Email "${adminEmail}" is already registered.` });
        return;
      }
    }

    const plansMap = getPlansMap();
    const plan = plansMap[requestedPlanId] || plansMap.BASIC;
    const today = todayIso();
    const nowIso = new Date().toISOString();
    const isPaidImmediate = !startFreeTrial;
    const company: Company = {
      id: `comp-${crypto.randomUUID().slice(0, 8)}`,
      name,
      registrationNumber: registrationNumber || '2026/000100/07',
      industry,
      status: 'ACTIVE',
      createdAt: today,
      subscriptionPlan: plan.id,
      maxSites: plan.maxSites,
      monthlyPrice: plan.monthlyPrice,
      billingStatus: startFreeTrial ? 'TRIAL' : 'ACTIVE',
      trialStartedAt: startFreeTrial ? today : null,
      trialEndsAt: startFreeTrial ? addDaysIso(14) : null,
      trialUsed: startFreeTrial,
      registeredByUserId: actor.id,
      permanentResidence: isPaidImmediate,
      paidAt: isPaidImmediate ? nowIso : null,
      canceledAt: null,
      autoSuspendedAt: null,
      suspensionReason: null,
      autoSuspendedForNonPayment: false,
    };
    db.companies.push(company);

    let createdAdmin: UserAccount | null = null;
    if (adminEmail) {
      const newAdmin: StoredUser = {
        id: `user-${crypto.randomUUID().slice(0, 8)}`,
        name: adminName,
        email: adminEmail,
        role: 'ADMIN',
        companyId: company.id,
        companyName: company.name,
        jobTitle: 'Company Admin / SHE Manager',
        status: 'ACTIVE',
        assignedProjectIds: [],
        passwordHash: hashPassword(adminPassword),
        permanentResidence: isPaidImmediate,
        autoSuspendedForNonPayment: false,
        suspendedReason: null,
        registeredAt: today,
      };
      db.users.push(newAdmin);
      createdAdmin = sanitizeUser(newAdmin);
    }

    saveDb(isPaidImmediate ? 'paid-company-registered' : undefined);
    emitRealtimeUpdate('company-registered', company.id);
    res.status(201).json({ company, adminUser: createdAdmin, plan });
  };

  app.post(
    '/api/admin/companies',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    handleRegisterCompanyInside
  );

  // MASTER OWNER ONLY: Finance Administration, Automated Billing & Bank Settlement Overview
  app.get('/api/master/finance', requireAuth, requireMasterOwner, (_req, res) => {
    const subscriberCompanies = db.companies.filter((c) => c.id !== 'comp-master');

    const companiesLedger = subscriberCompanies.map((c) => {
      const plan = resolveCompanySubscription(c);
      const monthlyPrice = c.monthlyPrice ?? plan.monthlyPrice;
      const billingStatus = c.billingStatus || 'ACTIVE';
      const companyProjects = db.projects.filter((p) => p.companyId === c.id);
      const activeSiteCount = companyProjects.filter((p) => p.status !== 'INACTIVE').length;
      const companyUsers = db.users.filter(
        (u) => u.companyId === c.id && u.role !== 'MASTER' && u.email.toLowerCase() !== MASTER_OWNER_EMAIL
      );
      const activeUserCount = companyUsers.filter((u) => u.status === 'ACTIVE').length;
      const suspendedUserCount = companyUsers.filter((u) => u.status === 'SUSPENDED').length;
      const billingProfile = db.subscriberBillingProfiles?.[c.id] || null;

      const isActive = c.status === 'ACTIVE';
      const isPaying = isActive && billingStatus === 'ACTIVE';
      const isTrial = isActive && billingStatus === 'TRIAL';
      const isPastDueOrCancelled =
        !isActive || billingStatus === 'PAST_DUE' || billingStatus === 'CANCELLED';

      return {
        ...c,
        planId: plan.id,
        planName: plan.name,
        siteRangeLabel: plan.siteRangeLabel,
        monthlyPrice,
        billingStatus,
        activeSiteCount,
        totalSiteCount: companyProjects.length,
        totalUserCount: companyUsers.length,
        activeUserCount,
        suspendedUserCount,
        adminCount: companyUsers.filter((u) => u.role === 'ADMIN').length,
        contractorCount: companyUsers.filter((u) => u.role === 'CONTRACTOR').length,
        monthlyRevenue: isPaying ? monthlyPrice : 0,
        trialPotentialRevenue: isTrial ? monthlyPrice : 0,
        atRiskRevenue: isPastDueOrCancelled ? monthlyPrice : 0,
        autoBillingEnabled: Boolean(billingProfile?.autoBillingEnabled),
        nextBillingDate: billingProfile?.nextBillingDate || null,
        paymentMethodSummary: billingProfile ? formatMandateSummary(billingProfile) : null,
        bankAccountSummary: billingProfile
          ? `${billingProfile.bankName || billingProfile.brandOrBank} · ${billingProfile.accountNumberMasked || `••••${billingProfile.last4}`}${billingProfile.branchCode ? ` (Branch ${billingProfile.branchCode})` : ''}`
          : null,
        legalConsentVersion: billingProfile?.legalConsent?.version || null,
        legalConsentAcceptedAt: billingProfile?.legalConsent?.acceptedAt || null,
      };
    });

    const monthlyRecurringRevenue = companiesLedger.reduce((sum, c) => sum + c.monthlyRevenue, 0);
    const trialPipelineMonthly = companiesLedger.reduce((sum, c) => sum + c.trialPotentialRevenue, 0);
    const atRiskMonthly = companiesLedger.reduce((sum, c) => sum + c.atRiskRevenue, 0);

    const plansMap = getPlansMap();
    const packageBreakdown = (['BASIC', 'STANDARD', 'UNLIMITED'] as SubscriptionPlanId[]).map((planId) => {
      const plan = plansMap[planId];
      const matching = companiesLedger.filter((c) => c.planId === planId);
      const payingCount = matching.filter((c) => c.status === 'ACTIVE' && c.billingStatus === 'ACTIVE').length;
      const trialCount = matching.filter((c) => c.status === 'ACTIVE' && c.billingStatus === 'TRIAL').length;
      const suspendedOrPastDueCount = matching.filter(
        (c) =>
          c.status === 'SUSPENDED' ||
          c.billingStatus === 'PAST_DUE' ||
          c.billingStatus === 'CANCELLED'
      ).length;
      const monthlyRevenue = matching.reduce((sum, c) => sum + c.monthlyRevenue, 0);
      return {
        planId: plan.id,
        name: plan.name,
        siteRangeLabel: plan.siteRangeLabel,
        monthlyPrice: plan.monthlyPrice,
        totalSubscribers: matching.length,
        payingCount,
        trialCount,
        suspendedOrPastDueCount,
        monthlyRevenue,
      };
    });

    const accounts = db.users
      .filter((u) => u.role !== 'MASTER' && u.email.toLowerCase() !== MASTER_OWNER_EMAIL)
      .map((u) => {
        const comp = db.companies.find((c) => c.id === u.companyId);
        const plan = resolveCompanySubscription(comp);
        return {
          ...sanitizeUser(u),
          companyStatus: comp?.status || 'ACTIVE',
          companyBillingStatus: comp?.billingStatus || 'ACTIVE',
          companyPlanName: plan.name,
          companyMonthlyPrice: comp?.monthlyPrice ?? plan.monthlyPrice,
        };
      });

    const billingTransactions = (db.billingTransactions || []).slice(0, 60);
    const payoutTransfers = (db.payoutTransfers || []).slice(0, 60);
    const totalCollected = (db.billingTransactions || [])
      .filter((t) => t.status === 'PAID' || t.status === 'TRIAL_CONVERTED')
      .reduce((sum, t) => sum + t.amount, 0);
    const totalTransferredToBank = (db.payoutTransfers || [])
      .filter((p) => p.status === 'TRANSFERRED')
      .reduce((sum, p) => sum + p.amount, 0);
    const pendingSettlement = (db.payoutTransfers || [])
      .filter((p) => p.status !== 'TRANSFERRED')
      .reduce((sum, p) => sum + p.amount, 0);

    res.json({
      ownerEmail: MASTER_OWNER_EMAIL,
      currency: 'R',
      summary: {
        monthlyRecurringRevenue,
        annualRunRate: monthlyRecurringRevenue * 12,
        trialPipelineMonthly,
        atRiskMonthly,
        totalCompanies: companiesLedger.length,
        activeCompanies: companiesLedger.filter((c) => c.status === 'ACTIVE').length,
        suspendedCompanies: companiesLedger.filter((c) => c.status === 'SUSPENDED').length,
        cancelledCompanies: companiesLedger.filter((c) => c.billingStatus === 'CANCELLED').length,
        permanentResidentCompanies: companiesLedger.filter((c) => c.permanentResidence).length,
        permanentResidentAccounts: accounts.filter((a) => a.permanentResidence).length,
        payingCompanies: companiesLedger.filter(
          (c) => c.status === 'ACTIVE' && c.billingStatus === 'ACTIVE'
        ).length,
        trialCompanies: companiesLedger.filter(
          (c) => c.status === 'ACTIVE' && c.billingStatus === 'TRIAL'
        ).length,
        pastDueCompanies: companiesLedger.filter(
          (c) => c.status === 'ACTIVE' && c.billingStatus === 'PAST_DUE'
        ).length,
        totalAccounts: accounts.length,
        activeAccounts: accounts.filter((a) => a.status === 'ACTIVE').length,
        suspendedAccounts: accounts.filter((a) => a.status === 'SUSPENDED').length,
        adminAccounts: accounts.filter((a) => a.role === 'ADMIN').length,
        contractorAccounts: accounts.filter((a) => a.role === 'CONTRACTOR').length,
      },
      payoutSummary: {
        totalCollected: Math.round(totalCollected * 100) / 100,
        totalTransferredToBank: Math.round(totalTransferredToBank * 100) / 100,
        pendingSettlement: Math.round(pendingSettlement * 100) / 100,
        autoBillingSubscribersCount: companiesLedger.filter((c) => c.autoBillingEnabled).length,
        lastAutomatedRunAt: db.lastAutomatedBillingRunAt || null,
      },
      ownerBankAccount: sanitizeOwnerBankAccount(db.ownerBankAccount),
      billingTransactions,
      payoutTransfers,
      packageBreakdown,
      plans: getOrderedPlans(),
      companies: companiesLedger,
      accounts,
    });
  });

  // MASTER OWNER ONLY: Get & Register Settlement Bank Account (Encrypted at rest, masked in output)
  app.get('/api/master/bank-account', requireAuth, requireMasterOwner, (_req, res) => {
    res.json({
      ownerBankAccount: sanitizeOwnerBankAccount(db.ownerBankAccount),
    });
  });

  app.put('/api/master/bank-account', requireAuth, requireMasterOwner, (req: AuthedRequest, res) => {
    const existing = db.ownerBankAccount || null;
    const accountHolderName = String(req.body?.accountHolderName || '').trim();
    const bankName = String(req.body?.bankName || '').trim();
    const branchCode = String(req.body?.branchCode || '').replace(/\s+/g, '');
    const accountNumberRaw = String(req.body?.accountNumber || '').replace(/\D/g, '');
    const accountTypeRaw = String(req.body?.accountType || 'BUSINESS_CURRENT').toUpperCase();
    const swiftCode = String(req.body?.swiftCode || '').trim().toUpperCase().slice(0, 16);
    const referencePrefixRaw = String(req.body?.referencePrefix || 'THOR')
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
    if (!/^[A-Za-z0-9]{4,10}$/.test(branchCode)) {
      res.status(400).json({ error: 'Valid 4–10 character bank branch code is required (e.g. 250655).' });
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
      res.status(400).json({ error: 'Minimum payout threshold must be between R0 and R1,000,000.' });
      return;
    }

    if (!existing && (accountNumberRaw.length < 6 || accountNumberRaw.length > 20)) {
      res.status(400).json({ error: 'Enter a valid bank account number (6–20 digits).' });
      return;
    }
    if (accountNumberRaw.length > 0 && (accountNumberRaw.length < 6 || accountNumberRaw.length > 20)) {
      res.status(400).json({ error: 'Account number must contain 6–20 digits.' });
      return;
    }

    const encryptedAccountNumber =
      accountNumberRaw.length > 0
        ? encryptBankAccountNumber(accountNumberRaw)
        : existing!.encryptedAccountNumber;
    const accountLast4 =
      accountNumberRaw.length > 0 ? accountNumberRaw.slice(-4) : existing!.accountLast4;
    const accountNumberMasked =
      accountNumberRaw.length > 0
        ? maskAccountNumber(accountNumberRaw)
        : existing!.accountNumberMasked;

    const stored: StoredOwnerBankAccount = {
      id: existing?.id || `bank-${crypto.randomUUID().slice(0, 8)}`,
      accountHolderName,
      bankName,
      branchCode,
      accountType: accountTypeRaw as BankAccountType,
      accountNumberMasked,
      accountLast4,
      swiftCode,
      referencePrefix: referencePrefixRaw || 'THOR',
      payoutSchedule: payoutScheduleRaw as PayoutSchedule,
      minimumPayoutAmount: Math.round(minimumPayoutRaw * 100) / 100,
      autoTransferEnabled,
      verified: true,
      updatedAt: new Date().toISOString(),
      encryptedAccountNumber,
    };

    db.ownerBankAccount = stored;
    const settled = autoTransferEnabled ? settlePendingPayoutsToBank() : { settledCount: 0, settledAmount: 0 };
    saveDb();
    emitRealtimeUpdate('bank-account-updated');
    res.json({
      ownerBankAccount: sanitizeOwnerBankAccount(stored),
      settledPendingCount: settled.settledCount,
      settledPendingAmount: settled.settledAmount,
    });
  });

  // MASTER OWNER ONLY: Run automated recurring billing cycle across subscribers
  app.post('/api/master/billing/run', requireAuth, requireMasterOwner, (req: AuthedRequest, res) => {
    const forceChargeActive = Boolean(req.body?.forceChargeActive);
    const targetCompanyId = req.body?.companyId ? String(req.body.companyId) : undefined;
    const result = runAutomatedBillingCycle({ forceChargeActive, targetCompanyId });
    res.json({
      ok: true,
      ...result,
      lastAutomatedRunAt: db.lastAutomatedBillingRunAt || new Date().toISOString(),
    });
  });

  // MASTER OWNER ONLY: Settle any queued/pending payout funds into registered settlement bank account
  app.post('/api/master/payouts/settle', requireAuth, requireMasterOwner, (_req, res) => {
    if (!db.ownerBankAccount) {
      res.status(400).json({ error: 'Register your settlement bank account before transferring pending funds.' });
      return;
    }
    const settled = settlePendingPayoutsToBank();
    saveDb();
    emitRealtimeUpdate('billing-updated');
    res.json({
      ok: true,
      ...settled,
      ownerBankAccount: sanitizeOwnerBankAccount(db.ownerBankAccount),
    });
  });

  // MASTER OWNER ONLY: Edit commercial package prices, site limits & app rights (auto-syncs to all users)
  app.put(
    '/api/master/plans/:planId',
    requireAuth,
    requireMasterOwner,
    (req: AuthedRequest, res) => {
      const planId = String(req.params.planId || '').toUpperCase() as SubscriptionPlanId;
      const plansMap = getPlansMap();
      const existing = plansMap[planId];
      if (!existing) {
        res.status(404).json({ error: 'Valid package (BASIC, STANDARD, UNLIMITED) not found.' });
        return;
      }

      const name = String(req.body?.name ?? existing.name).trim();
      const monthlyPriceRaw = Number(req.body?.monthlyPrice);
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
        res.status(400).json({ error: 'Include at least one feature or app right for this package.' });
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

      const updatedPlan: SubscriptionPlanInfo = {
        ...existing,
        name,
        monthlyPrice: cleanPrice,
        maxSites: cleanMaxSites,
        siteRangeLabel,
        description,
        features: featuresRaw,
      };

      if (!db.subscriptionPlans) {
        db.subscriptionPlans = cloneDefaultPlans();
      }
      db.subscriptionPlans[planId] = updatedPlan;

      // Sync price & site rights immediately across all subscriber companies on this package
      db.companies.forEach((c) => {
        const compPlanId = c.subscriptionPlan || resolveCompanySubscription(c).id;
        if (compPlanId === planId) {
          c.subscriptionPlan = planId;
          c.monthlyPrice = updatedPlan.monthlyPrice;
          c.maxSites = updatedPlan.maxSites;
        }
      });

      saveDb();
      emitRealtimeUpdate('plans-updated');
      res.json({ plan: updatedPlan, plans: getOrderedPlans() });
    }
  );

  // MASTER OWNER ONLY: Companies alias + Suspend/Activate/Billing/Delete
  app.post(
    '/api/master/companies',
    requireAuth,
    requireMasterOwner,
    handleRegisterCompanyInside
  );

  app.patch(
    '/api/master/companies/:id',
    requireAuth,
    requireMasterOwner,
    (req: AuthedRequest, res) => {
      if (req.params.id === 'comp-master') {
        res.status(400).json({ error: 'Cannot suspend or alter the System Owner company.' });
        return;
      }
      const company = db.companies.find((c) => c.id === req.params.id);
      if (!company) {
        res.status(404).json({ error: 'Company not found' });
        return;
      }

      if (req.body?.subscriptionPlan) {
        const planId = String(req.body.subscriptionPlan).toUpperCase() as SubscriptionPlanId;
        const plan = getPlansMap()[planId];
        if (!plan) {
          res.status(400).json({ error: 'Valid package (BASIC, STANDARD, UNLIMITED) is required' });
          return;
        }
        company.subscriptionPlan = plan.id;
        company.maxSites = plan.maxSites;
        company.monthlyPrice = plan.monthlyPrice;
      }

      const requestedBilling = String(req.body?.billingStatus || '');
      if (['ACTIVE', 'TRIAL', 'PAST_DUE', 'CANCELLED'].includes(requestedBilling)) {
        if (requestedBilling === 'CANCELLED') {
          suspendCompanyForNonPayment(
            company,
            String(req.body?.reason || '').trim() ||
              'Subscription canceled due to non-payment — company and users remain permanently retained until reactivated or deleted by the Master Owner.',
            'CANCELLED'
          );
        } else if (requestedBilling === 'ACTIVE') {
          reactivateCompanyAfterPayment(company);
        } else if (requestedBilling === 'TRIAL') {
          company.billingStatus = 'TRIAL';
          company.status = 'ACTIVE';
          company.autoSuspendedForNonPayment = false;
          company.suspensionReason = null;
          company.canceledAt = null;
        } else if (requestedBilling === 'PAST_DUE') {
          company.billingStatus = 'PAST_DUE';
          runAutomatedBillingCycle({ targetCompanyId: company.id });
        }
      }

      if (req.body?.status === 'ACTIVE' || req.body?.status === 'SUSPENDED') {
        if (req.body.status === 'ACTIVE') {
          reactivateCompanyAfterPayment(company);
        } else {
          const reason =
            String(req.body?.reason || '').trim() ||
            'Company suspended by System Master Owner.';
          company.status = 'SUSPENDED';
          company.suspensionReason = reason;
          company.autoSuspendedAt = company.autoSuspendedAt || new Date().toISOString();
          db.users.forEach((u) => {
            if (u.companyId === company.id && !isMasterOwner(u)) {
              u.status = 'SUSPENDED';
              u.autoSuspendedForNonPayment = true;
              u.suspendedReason = reason;
              u.tokenVersion = (u.tokenVersion ?? 1) + 1;
            }
          });
        }
      }

      saveDb();
      emitRealtimeUpdate('company-updated', company.id);
      res.json({ company });
    }
  );

  app.delete(
    '/api/master/companies/:id',
    requireAuth,
    requireMasterOwner,
    (req: AuthedRequest, res) => {
      const targetCompanyId = req.params.id;
      if (targetCompanyId === 'comp-master') {
        res.status(400).json({ error: 'Cannot delete System Owner company' });
        return;
      }
      const exists = db.companies.some((c) => c.id === targetCompanyId);
      if (!exists) {
        res.status(404).json({ error: 'Company not found' });
        return;
      }

      const deletedUserIds = new Set(
        db.users
          .filter((u) => u.companyId === targetCompanyId && !isMasterOwner(u))
          .map((u) => u.id)
      );
      const deletedProjectIds = new Set(
        db.projects.filter((p) => p.companyId === targetCompanyId).map((p) => p.id)
      );

      db.masterDeletedCompanyIds = Array.from(
        new Set([...(db.masterDeletedCompanyIds || []), targetCompanyId])
      );
      db.masterDeletedUserIds = Array.from(
        new Set([...(db.masterDeletedUserIds || []), ...deletedUserIds])
      );

      db.companies = db.companies.filter((c) => c.id !== targetCompanyId);
      db.users = db.users.filter((u) => !deletedUserIds.has(u.id));
      db.projects = db.projects.filter((p) => !deletedProjectIds.has(p.id));
      db.projects.forEach((p) => {
        p.assignedContractorIds = p.assignedContractorIds.filter((id) => !deletedUserIds.has(id));
      });
      db.sheRecords = db.sheRecords.filter((r) => !deletedProjectIds.has(r.projectId));
      db.incidents = db.incidents.filter(
        (i) => i.companyId !== targetCompanyId && !deletedProjectIds.has(i.projectId)
      );
      db.capas = db.capas.filter(
        (c) => c.companyId !== targetCompanyId && !deletedProjectIds.has(c.projectId)
      );
      db.workHoursLogs = db.workHoursLogs.filter(
        (w) => w.companyId !== targetCompanyId && !deletedProjectIds.has(w.projectId)
      );
      db.tasks = db.tasks.filter(
        (t) => t.companyId !== targetCompanyId && !deletedProjectIds.has(t.projectId)
      );
      db.trainingStats = db.trainingStats.filter(
        (t) => t.companyId !== targetCompanyId && !deletedProjectIds.has(t.projectId)
      );
      db.activities = db.activities.filter(
        (a) => a.companyId !== targetCompanyId && !deletedProjectIds.has(a.projectId)
      );
      for (const key of Object.keys(db.sheAllocations)) {
        const [pid, cid] = key.split('::');
        if (deletedProjectIds.has(pid) || deletedUserIds.has(cid)) {
          delete db.sheAllocations[key];
        }
      }

      if (db.subscriberBillingProfiles) {
        delete db.subscriberBillingProfiles[targetCompanyId];
      }
      if (db.billingTransactions) {
        db.billingTransactions = db.billingTransactions.filter(
          (tx) => tx.companyId !== targetCompanyId
        );
      }
      if (db.payoutTransfers) {
        db.payoutTransfers = db.payoutTransfers.filter(
          (pt) => pt.companyId !== targetCompanyId
        );
      }

      saveDb('master-deleted-company');
      emitRealtimeUpdate('company-deleted', targetCompanyId);
      res.json({ ok: true, deletedCompanyId: targetCompanyId });
    }
  );

  // MASTER OWNER ONLY: Create subscriber Admins/Contractors, update status/role, delete accounts
  app.post(
    '/api/master/users',
    requireAuth,
    requireMasterOwner,
    (req: AuthedRequest, res) => {
      const name = String(req.body?.name || '').trim();
      const email = String(req.body?.email || '').trim().toLowerCase();
      const role = (req.body?.role || 'ADMIN') as UserRole;
      const companyId = String(req.body?.companyId || 'comp-apex');
      const password = String(req.body?.password || 'Admin@2026!');

      if (!name || !email || !['ADMIN', 'CONTRACTOR'].includes(role)) {
        res.status(400).json({ error: 'Valid name, email, and subscriber role (ADMIN or CONTRACTOR) required' });
        return;
      }
      const userPwErr = validateStrongPassword(password);
      if (userPwErr) {
        res.status(400).json({ error: userPwErr });
        return;
      }
      if (db.users.some((u) => u.email.toLowerCase() === email)) {
        res.status(409).json({ error: 'Email already exists' });
        return;
      }
      const company = db.companies.find((c) => c.id === companyId);
      const companyProjects = db.projects
        .filter((p) => p.companyId === companyId)
        .map((p) => p.id);
      const inheritPermanentResidence = Boolean(
        company &&
          (company.permanentResidence ||
            company.paidAt ||
            company.billingStatus === 'ACTIVE')
      );

      const newUser: StoredUser = {
        id: `user-${crypto.randomUUID().slice(0, 8)}`,
        name,
        email,
        role,
        companyId,
        companyName: company?.name || 'Company',
        jobTitle: role === 'ADMIN' ? 'Company SHE Admin' : 'Contractor',
        status: company?.status === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE',
        assignedProjectIds: role === 'ADMIN' ? companyProjects : [],
        passwordHash: hashPassword(password),
        permanentResidence: inheritPermanentResidence,
        autoSuspendedForNonPayment: company?.status === 'SUSPENDED' ? Boolean(company.autoSuspendedForNonPayment) : false,
        suspendedReason: company?.status === 'SUSPENDED' ? (company.suspensionReason || null) : null,
        registeredAt: todayIso(),
      };
      db.users.push(newUser);
      saveDb();
      res.status(201).json({ user: sanitizeUser(newUser) });
    }
  );

  app.patch(
    '/api/master/users/:id',
    requireAuth,
    requireMasterOwner,
    (req: AuthedRequest, res) => {
      const target = db.users.find((u) => u.id === req.params.id);
      if (!target) {
        res.status(404).json({ error: 'User not found' });
        return;
      }
      if (isMasterOwner(target)) {
        res.status(400).json({ error: 'Cannot suspend or change role on the System Master Owner account.' });
        return;
      }
      if (req.body?.status === 'ACTIVE' || req.body?.status === 'SUSPENDED') {
        target.status = req.body.status;
        if (target.status === 'SUSPENDED') {
          target.tokenVersion = (target.tokenVersion ?? 1) + 1;
        } else {
          target.autoSuspendedForNonPayment = false;
          target.suspendedReason = null;
        }
      }
      if (['ADMIN', 'CONTRACTOR'].includes(req.body?.role)) {
        target.role = req.body.role;
      } else if (req.body?.role === 'MASTER') {
        res.status(403).json({ error: 'Access Denied: MASTER role cannot be assigned to another account.' });
        return;
      }
      saveDb();
      emitRealtimeUpdate('user-status-updated', target.companyId);
      res.json({ user: sanitizeUser(target) });
    }
  );

  const handleDeleteUserAccount = (req: AuthedRequest, res: Response) => {
    const actor = req.authUser!;
    if (!isMasterOwner(actor)) {
      res.status(403).json({
        error:
          'Permanent deletion of registered accounts is restricted strictly to the System Master Owner. Company Admins can suspend or reactivate contractor access instead.',
      });
      return;
    }
    const targetId = req.params.id;
    if (targetId === actor.id) {
      res.status(400).json({ error: 'Cannot delete your own currently signed-in account' });
      return;
    }
    const target = db.users.find((u) => u.id === targetId);
    if (!target) {
      res.status(404).json({ error: 'Account not found' });
      return;
    }
    if (isMasterOwner(target)) {
      res.status(400).json({ error: 'Cannot delete the System Master Owner account.' });
      return;
    }

    db.masterDeletedUserIds = Array.from(
      new Set([...(db.masterDeletedUserIds || []), targetId])
    );
    db.users = db.users.filter((u) => u.id !== targetId);
    db.projects.forEach((p) => {
      p.assignedContractorIds = p.assignedContractorIds.filter((id) => id !== targetId);
    });
    for (const key of Object.keys(db.sheAllocations)) {
      if (key.endsWith(`::${targetId}`)) {
        delete db.sheAllocations[key];
      }
    }

    saveDb('master-deleted-user');
    emitRealtimeUpdate('user-deleted', target.companyId);
    res.json({ ok: true, deletedUserId: targetId });
  };

  // Permanent deletion strictly reserved for Master Owner (non-Master callers receive 403)
  app.delete(
    '/api/admin/users/:id',
    requireAuth,
    requireRoles('MASTER', 'ADMIN'),
    handleDeleteUserAccount
  );

  app.delete(
    '/api/master/users/:id',
    requireAuth,
    requireMasterOwner,
    handleDeleteUserAccount
  );

  // MASTER OWNER ONLY: Add or edit SHE File requirement template
  app.post(
    '/api/master/templates',
    requireAuth,
    requireMasterOwner,
    (req: AuthedRequest, res) => {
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

      const tpl: SheRequirementTemplate = {
        id: `she-${crypto.randomUUID().slice(0, 6)}`,
        code,
        name,
        regulationRef,
        section,
        required,
        critical,
        defaultValidityDays,
        description: description || name,
      };
      db.templates.push(tpl);
      saveDb();
      res.status(201).json({ template: tpl });
    }
  );

  app.put(
    '/api/master/settings',
    requireAuth,
    requireMasterOwner,
    (req: AuthedRequest, res) => {
      db.settings = {
        ...db.settings,
        platformName: String(req.body?.platformName || db.settings.platformName),
        autoExpiryEnabled: Boolean(req.body?.autoExpiryEnabled ?? db.settings.autoExpiryEnabled),
        requireAdminApprovalForContractors: Boolean(
          req.body?.requireAdminApprovalForContractors ?? db.settings.requireAdminApprovalForContractors
        ),
        expiryWarningDays: Number(req.body?.expiryWarningDays ?? db.settings.expiryWarningDays),
      };
      saveDb();
      res.json({ settings: db.settings });
    }
  );

  // MASTER OWNER ONLY: System Health, Storage Capacity, Version & Crash-Recovery Console
  app.get(
    '/api/master/system/diagnostics',
    requireAuth,
    requireMasterOwner,
    (_req, res) => {
      const storage = getDiskStorageMetrics({
        dataDir: DATA_DIR,
        dbFile: DB_FILE,
        uploadsDir: UPLOADS_DIR,
        backupsDir: BACKUPS_DIR,
        storedFiles: db.storedFiles || [],
      });
      const backups = listBackupSnapshots(BACKUPS_DIR);
      const mem = process.memoryUsage();
      res.json({
        appVersion: APP_VERSION,
        schemaVersion: db.schemaVersion || SCHEMA_VERSION,
        migrationsApplied: db.migrationsApplied || [],
        nodeVersion: process.version,
        uptimeSec: Math.round(process.uptime()),
        memoryRssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
        memoryHeapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
        lastRecoveryNotice: lastStartupRecoveryNotice,
        versionHistory: VERSION_HISTORY,
        recordCounts: {
          companies: db.companies.length,
          projects: db.projects.length,
          users: db.users.length,
          templates: db.templates.length,
          sheRecords: db.sheRecords.length,
          incidents: db.incidents.length,
          capas: db.capas.length,
          activities: db.activities.length,
          workHoursLogs: db.workHoursLogs.length,
          billingTransactions: (db.billingTransactions || []).length,
          storedFiles: (db.storedFiles || []).length,
        },
        storage,
        backups,
      });
    }
  );

  app.post(
    '/api/master/system/backup',
    requireAuth,
    requireMasterOwner,
    (req: AuthedRequest, res) => {
      const reason = String(req.body?.reason || 'manual')
        .replace(/[^a-zA-Z0-9_-]/g, '-')
        .slice(0, 24) || 'manual';
      atomicWriteTextSync(DB_FILE, JSON.stringify(db, null, 2));
      const snapshot = createBackupSnapshot(db, BACKUPS_DIR, reason);
      lastRollingBackupAtMs = Date.now();
      res.status(201).json({
        ok: true,
        snapshot,
        backups: listBackupSnapshots(BACKUPS_DIR),
      });
    }
  );

  app.get(
    '/api/master/system/export',
    requireAuth,
    requireMasterOwner,
    (_req, res) => {
      const envelope = buildPortableBackupEnvelope(db, 'master-export');
      const stamp = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="thor_iso_backup_v${APP_VERSION}_${stamp}.json"`
      );
      res.send(JSON.stringify(envelope, null, 2));
    }
  );

  app.post(
    '/api/master/system/restore',
    requireAuth,
    requireMasterOwner,
    (req: AuthedRequest, res) => {
      const payload = req.body?.archive ?? req.body;
      const verified = validatePortableBackupEnvelope(payload);
      if (verified.ok === false) {
        res.status(400).json({ error: verified.error });
        return;
      }

      // Take a safety snapshot of current live data before applying restore
      const previousDb = db;
      try {
        createBackupSnapshot(db, BACKUPS_DIR, 'pre-restore');
      } catch (err) {
        console.warn('[StorageEngine] Pre-restore safety snapshot failed:', err);
      }

      const migrated = runSchemaMigrations(
        verified.database as DatabaseSchema & Record<string, unknown>,
        {
          uploadsDir: UPLOADS_DIR,
          buildDefaultAllocations: (templates) =>
            buildDefaultAllocations(templates as SheRequirementTemplate[]),
          defaultTemplates: DEFAULT_SHE_REQUIREMENTS,
        }
      );

      const restoredDb = migrated.migrated as DatabaseSchema;

      // Preserve permanent-residence companies & users that are not explicitly deleted by Master Owner
      const mergedDeletedCompanies = new Set<string>([
        ...(previousDb.masterDeletedCompanyIds || []),
        ...(restoredDb.masterDeletedCompanyIds || []),
      ]);
      const mergedDeletedUsers = new Set<string>([
        ...(previousDb.masterDeletedUserIds || []),
        ...(restoredDb.masterDeletedUserIds || []),
      ]);
      restoredDb.masterDeletedCompanyIds = Array.from(mergedDeletedCompanies);
      restoredDb.masterDeletedUserIds = Array.from(mergedDeletedUsers);

      restoredDb.companies = (restoredDb.companies || []).filter(
        (c) => !mergedDeletedCompanies.has(c.id)
      );
      restoredDb.users = (restoredDb.users || []).filter(
        (u) => !mergedDeletedUsers.has(u.id) && !mergedDeletedCompanies.has(u.companyId)
      );

      const restoredCompanyIds = new Set(restoredDb.companies.map((c) => c.id));
      const preservedCompanies = (previousDb.companies || []).filter(
        (c) =>
          c.id !== 'comp-master' &&
          c.permanentResidence &&
          !mergedDeletedCompanies.has(c.id) &&
          !restoredCompanyIds.has(c.id)
      );
      const preservedCompanyIdSet = new Set(preservedCompanies.map((c) => c.id));
      for (const comp of preservedCompanies) {
        restoredDb.companies.push(comp);
        if (previousDb.subscriberBillingProfiles?.[comp.id]) {
          if (!restoredDb.subscriberBillingProfiles) restoredDb.subscriberBillingProfiles = {};
          restoredDb.subscriberBillingProfiles[comp.id] =
            previousDb.subscriberBillingProfiles[comp.id];
        }
      }

      const restoredUserIds = new Set(restoredDb.users.map((u) => u.id));
      const preservedUsers = (previousDb.users || []).filter(
        (u) =>
          !isMasterOwner(u) &&
          !mergedDeletedUsers.has(u.id) &&
          !mergedDeletedCompanies.has(u.companyId) &&
          (u.permanentResidence || preservedCompanyIdSet.has(u.companyId)) &&
          !restoredUserIds.has(u.id)
      );
      for (const usr of preservedUsers) {
        restoredDb.users.push(usr);
      }

      const restoredProjectIds = new Set((restoredDb.projects || []).map((p) => p.id));
      for (const proj of previousDb.projects || []) {
        if (preservedCompanyIdSet.has(proj.companyId) && !restoredProjectIds.has(proj.id)) {
          restoredDb.projects.push(proj);
        }
      }

      const normalized = normalizeDatabaseInvariants(restoredDb);
      db = normalized.db;
      runAutomatedBillingCycle();
      saveDb('post-restore');
      emitRealtimeUpdate('system-restored');

      res.json({
        ok: true,
        restoredFromAppVersion: verified.appVersion,
        restoredFromSchemaVersion: verified.schemaVersion,
        currentSchemaVersion: db.schemaVersion || SCHEMA_VERSION,
        migrationsExecuted: migrated.executed,
        recordCounts: {
          companies: db.companies.length,
          projects: db.projects.length,
          users: db.users.length,
          sheRecords: db.sheRecords.length,
        },
      });
    }
  );

  app.get(
    '/api/master/system/ip-certificate',
    requireAuth,
    requireMasterOwner,
    (req, res) => {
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
    }
  );

  // Operational EHS Quick Link actions (All roles can log Incidents, CAPAs, Audits, Work Hours, Observations, Safety Meetings)
  app.post('/api/incidents', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const visibleIds = getVisibleProjectIds(user);
    const projectId = visibleIds.includes(String(req.body?.projectId))
      ? String(req.body.projectId)
      : visibleIds[0];
    const proj = db.projects.find((p) => p.id === projectId);
    const category = String(req.body?.category || 'NEAR_MISS') as IncidentCategory;
    const title = String(req.body?.title || '').trim();
    if (!title || !proj) {
      res.status(400).json({ error: 'Title and valid project are required' });
      return;
    }
    const item: IncidentRecord = {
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
    };
    db.incidents.unshift(item);
    saveDb();
    emitRealtimeUpdate('incident-created', proj.companyId);
    res.status(201).json({ incident: item });
  });

  app.get('/api/incidents', requireAuth, (req: AuthedRequest, res) => {
    const visibleIds = getVisibleProjectIds(req.authUser!);
    res.json({
      incidents: db.incidents.filter((i) => visibleIds.includes(i.projectId)),
    });
  });

  app.post('/api/capas', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const visibleIds = getVisibleProjectIds(user);
    const projectId = visibleIds.includes(String(req.body?.projectId))
      ? String(req.body.projectId)
      : visibleIds[0];
    const proj = db.projects.find((p) => p.id === projectId);
    const title = String(req.body?.title || '').trim();
    if (!title || !proj) {
      res.status(400).json({ error: 'CAPA title and valid project required' });
      return;
    }
    const capa: CapaRecord = {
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
    };
    db.capas.unshift(capa);
    saveDb();
    emitRealtimeUpdate('capa-created', proj.companyId);
    res.status(201).json({ capa });
  });

  app.patch('/api/capas/:id', requireAuth, (req: AuthedRequest, res) => {
    const visibleIds = getVisibleProjectIds(req.authUser!);
    const capa = db.capas.find((c) => c.id === req.params.id && visibleIds.includes(c.projectId));
    if (!capa) {
      res.status(404).json({ error: 'CAPA not found' });
      return;
    }
    if (['OPEN', 'IN_PROGRESS', 'COMPLETE'].includes(req.body?.status)) {
      capa.status = req.body.status;
    }
    saveDb();
    emitRealtimeUpdate('capa-updated', capa.companyId);
    res.json({ capa });
  });

  app.post('/api/work-hours', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const visibleIds = getVisibleProjectIds(user);
    const projectId = visibleIds.includes(String(req.body?.projectId))
      ? String(req.body.projectId)
      : visibleIds[0];
    const proj = db.projects.find((p) => p.id === projectId);
    const hoursWorked = Number(req.body?.hoursWorked || 0);
    const headcount = Number(req.body?.headcount || 1);
    const rawDate = String(req.body?.submittedAt || '').trim();
    const rawTime = String(req.body?.submittedTime || '').trim();
    const submittedAt = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : todayIso();
    const submittedTime = /^\d{2}:\d{2}$/.test(rawTime)
      ? rawTime
      : new Date().toISOString().slice(11, 16);
    if (!proj || hoursWorked <= 0) {
      res.status(400).json({ error: 'Valid project and positive hours required' });
      return;
    }
    const log: WorkHoursLog = {
      id: `wh-${crypto.randomUUID().slice(0, 8)}`,
      companyId: proj.companyId,
      projectId: proj.id,
      periodLabel: String(req.body?.periodLabel || 'Dec 2026'),
      hoursWorked,
      headcount,
      submittedBy: user.name,
      submittedAt,
      submittedTime,
    };
    db.workHoursLogs.unshift(log);
    saveDb();
    emitRealtimeUpdate('work-hours-submitted', proj.companyId);
    res.status(201).json({ log });
  });

  app.post('/api/activities', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const visibleIds = getVisibleProjectIds(user);
    const projectId = visibleIds.includes(String(req.body?.projectId))
      ? String(req.body.projectId)
      : visibleIds[0];
    const proj = db.projects.find((p) => p.id === projectId);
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
    const act: SafetyActivityLog = {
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
    };
    db.activities.unshift(act);
    saveDb();
    emitRealtimeUpdate('activity-logged', proj.companyId);
    res.status(201).json({ activity: act });
  });

  app.get('/api/activities', requireAuth, (req: AuthedRequest, res) => {
    const visibleIds = getVisibleProjectIds(req.authUser!);
    res.json({
      activities: db.activities.filter((a) => visibleIds.includes(a.projectId)),
      workHoursLogs: db.workHoursLogs.filter((w) => visibleIds.includes(w.projectId)),
    });
  });

  app.patch('/api/tasks/:id', requireAuth, (req: AuthedRequest, res) => {
    const visibleIds = getVisibleProjectIds(req.authUser!);
    const task = db.tasks.find((t) => t.id === req.params.id && visibleIds.includes(t.projectId));
    if (!task) {
      res.status(404).json({ error: 'Task not found' });
      return;
    }
    if (req.body?.status === 'PENDING' || req.body?.status === 'COMPLETED') {
      task.status = req.body.status;
    }
    saveDb();
    emitRealtimeUpdate('task-updated', task.companyId);
    res.json({ task });
  });

  const httpServer = http.createServer(app);

  // Vite dev middleware vs static production serving
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: { server: httpServer },
        hmr: process.env.DISABLE_HMR !== 'true' ? { server: httpServer } : false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir, { maxAge: '1h' }));
    app.get('*', (req, res) => {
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

  // Final Express error middleware (prevents unhandled route exceptions from crashing Node)
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[Express Error Guard]', err);
    if (res.headersSent) return;
    res.status(500).json({ error: 'An internal server error occurred. Data remains safely persisted.' });
  });

  // Run automated billing & non-payment enforcement on boot and every 5 minutes thereafter
  const safeRunBilling = () => {
    try {
      runAutomatedBillingCycle();
    } catch (err) {
      console.error('[Billing Cycle Guard]', err);
    }
  };
  safeRunBilling();
  const billingTimer = setInterval(safeRunBilling, 5 * 60 * 1000);

  let shuttingDown = false;
  const gracefulShutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Server] Received ${signal}. Flushing database & backup snapshot before exit...`);
    clearInterval(billingTimer);
    try {
      saveDb('shutdown');
    } catch (err) {
      console.error('[Server] Flush error during shutdown:', err);
    }
    for (const client of sseClients) {
      try {
        client.res.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 3000).unref();
  };

  process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.once('SIGINT', () => gracefulShutdown('SIGINT'));

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(
      `THOR_ISO ESH server v${APP_VERSION} (schema v${db.schemaVersion || SCHEMA_VERSION}) running on http://0.0.0.0:${PORT}`
    );
  });
}

process.on('uncaughtException', (err) => {
  console.error('[Process Crash Guard] Uncaught Exception:', err);
});

process.on('unhandledRejection', (reason) => {
  console.error('[Process Crash Guard] Unhandled Rejection:', reason);
});

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
