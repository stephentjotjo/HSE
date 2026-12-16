export type UserRole = 'MASTER' | 'ADMIN' | 'CONTRACTOR';

export type UserStatus = 'ACTIVE' | 'SUSPENDED';

export type CompanyStatus = 'ACTIVE' | 'SUSPENDED';

export type SubscriptionPlanId = 'BASIC' | 'STANDARD' | 'UNLIMITED' | 'CONTRACTOR_PRO';

export type BillingInterval = 'MONTHLY' | 'ANNUAL';

export type ContractorAccessMode = 'INVITED_FREE' | 'INDEPENDENT_PAID';

export interface SubscriptionPlanInfo {
  id: SubscriptionPlanId;
  name: string;
  planScope?: 'COMPANY' | 'CONTRACTOR';
  siteRangeLabel: string;
  maxSites: number | null;
  monthlyPrice: number;
  annualPrice?: number;
  currency: string;
  description: string;
  features: string[];
}

export type SheItemStatus = 'MISSING' | 'COMPLETE' | 'EXPIRED' | 'PENDING_APPROVAL';

export type SubscriptionBillingStatus =
  | 'ACTIVE'
  | 'TRIAL'
  | 'PAST_DUE'
  | 'CANCELLED'
  | 'PENDING_PAYMENT'
  | 'SUSPENDED';

export interface Company {
  id: string;
  name: string;
  registrationNumber: string;
  industry: string;
  status: CompanyStatus;
  createdAt: string;
  subscriptionPlan?: SubscriptionPlanId;
  maxSites?: number | null;
  monthlyPrice?: number;
  billingStatus?: SubscriptionBillingStatus;
  trialStartedAt?: string | null;
  trialEndsAt?: string | null;
  trialUsed?: boolean;
  registeredByUserId?: string;
  permanentResidence?: boolean;
  paidAt?: string | null;
  canceledAt?: string | null;
  autoSuspendedAt?: string | null;
  suspensionReason?: string | null;
  autoSuspendedForNonPayment?: boolean;
}

export interface Project {
  id: string;
  companyId: string;
  name: string;
  code: string;
  location: string;
  clientName: string;
  startDate: string;
  endDate: string;
  assignedContractorIds: string[];
  status: 'ACTIVE' | 'INACTIVE' | 'COMPLETED' | 'ON_HOLD';
}

export interface UserAccount {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  contractorAccessMode?: ContractorAccessMode | null;
  companyId: string;
  companyName: string;
  jobTitle: string;
  status: UserStatus;
  assignedProjectIds: string[];
  passwordClaimed?: boolean;
  twoFactorEnabled?: boolean;
  lastLoginAt?: string | null;
  permanentResidence?: boolean;
  autoSuspendedForNonPayment?: boolean;
  suspendedReason?: string | null;
  registeredAt?: string | null;
}

export interface MasterFinanceCompanyRow extends Company {
  planId: SubscriptionPlanId;
  planName: string;
  siteRangeLabel: string;
  monthlyPrice: number;
  billingStatus: SubscriptionBillingStatus;
  activeSiteCount: number;
  totalSiteCount: number;
  totalUserCount: number;
  activeUserCount: number;
  suspendedUserCount: number;
  adminCount: number;
  contractorCount: number;
  monthlyRevenue: number;
  trialPotentialRevenue: number;
  atRiskRevenue: number;
  autoBillingEnabled?: boolean;
  nextBillingDate?: string | null;
  paymentMethodSummary?: string | null;
  bankAccountSummary?: string | null;
  legalConsentVersion?: string | null;
  legalConsentAcceptedAt?: string | null;
}

export type BankAccountType = 'CHEQUE' | 'SAVINGS' | 'BUSINESS_CURRENT' | 'TRANSMISSION';
export type PayoutSchedule = 'IMMEDIATE' | 'DAILY' | 'WEEKLY' | 'MONTHLY';

export interface OwnerBankAccountSummary {
  id: string;
  accountHolderName: string;
  bankName: string;
  branchCode: string;
  accountType: BankAccountType;
  accountNumberMasked: string;
  accountLast4: string;
  swiftCode: string;
  referencePrefix: string;
  payoutSchedule: PayoutSchedule;
  minimumPayoutAmount: number;
  autoTransferEnabled: boolean;
  verified: boolean;
  updatedAt: string;
}

export type PaymentMandateType = 'CARD' | 'DEBIT_ORDER' | 'EFT_MANDATE';

export interface LegalConsentRecord {
  version: string;
  acceptedAt: string;
  acceptedByUserId: string;
  acceptedByName: string;
  acceptedByEmail: string;
  signatoryRole: string;
  termsAccepted: boolean;
  popiaAccepted: boolean;
  debitOrderMandateAccepted: boolean;
  pciDssCardAuthAccepted?: boolean;
  ficaAuthorityConfirmed?: boolean;
  acceptedIp?: string;
}

export interface SubscriberBillingProfile {
  companyId: string;
  autoBillingEnabled: boolean;
  paymentMethodType: PaymentMandateType;
  holderName: string;
  brandOrBank: string;
  bankName?: string;
  branchCode?: string;
  accountType?: BankAccountType;
  accountNumberMasked?: string;
  bankVerified?: boolean;
  bankReverificationRequired?: boolean;
  cardVerified?: boolean;
  cardNetwork?: string;
  verificationMethod?: string;
  cardVerificationRef?: string;
  gatewayProvider?: 'PAYFAST' | 'MANUAL_EFT' | 'PAYSTACK' | 'STRIPE';
  gatewayVerified?: boolean;
  verifiedAt?: string;
  last4: string;
  expiryMonth: string;
  expiryYear: string;
  billingEmail: string;
  billingDayOfMonth: number;
  nextBillingDate: string;
  lastBilledAt: string | null;
  mandateReference: string;
  legalConsent?: LegalConsentRecord | null;
  status: 'ACTIVE' | 'PAUSED' | 'PAST_DUE' | 'CANCELLED' | 'PENDING_VERIFICATION';
  updatedAt: string;
}

export interface BillingTransaction {
  id: string;
  invoiceId?: string | null;
  invoiceNumber: string;
  companyId: string;
  companyName: string;
  planId: SubscriptionPlanId;
  planName: string;
  billingInterval?: BillingInterval;
  purpose?: string;
  amount: number;
  currency: string;
  billingDate: string;
  periodLabel: string;
  status: 'PAID' | 'FAILED' | 'TRIAL_CONVERTED' | 'PENDING_VERIFICATION' | 'REFUNDED';
  paymentMethodSummary: string;
  paymentReference?: string | null;
  gatewayProvider?: 'PAYFAST' | 'MANUAL_EFT' | 'PAYSTACK' | 'STRIPE';
  gatewayTransactionId?: string | null;
  eftProofReference?: string | null;
  verifiedByMasterAt?: string | null;
  reason?: string;
  payoutTransferId?: string | null;
  createdAt: string;
}

export interface SubscriptionRecord {
  id: string;
  companyId: string;
  planId: SubscriptionPlanId;
  billingInterval: BillingInterval;
  status: SubscriptionBillingStatus;
  autoBillingEnabled: boolean;
  gatewayProvider: 'PAYFAST' | 'MANUAL_EFT';
  hasGatewayToken: boolean;
  tokenLast4?: string | null;
  pendingPlanId?: SubscriptionPlanId | null;
  pendingInterval?: BillingInterval | null;
  currentPeriodStart?: string | null;
  currentPeriodEnd?: string | null;
  nextBillingDate?: string | null;
  lastBilledAt?: string | null;
  gracePeriodEndsAt?: string | null;
  retryCount: number;
  nextRetryAt?: string | null;
  cancelAtPeriodEnd: boolean;
  canceledAt?: string | null;
  cancellationReason?: string | null;
}

export interface InvoiceRecord {
  id: string;
  invoiceNumber: string;
  companyId: string;
  planId: SubscriptionPlanId;
  planName: string;
  billingInterval: BillingInterval;
  periodStart: string;
  periodEnd: string;
  periodLabel: string;
  subtotalCents: number;
  vatRatePercent: number;
  vatCents: number;
  totalCents: number;
  currency: string;
  status: 'OPEN' | 'PAID' | 'FAILED' | 'VOID';
  dueDate: string;
  paidAt?: string | null;
  createdAt: string;
}

export interface SubscriptionHistoryEntry {
  id: string;
  companyId: string;
  eventType: string;
  fromPlanId?: string | null;
  toPlanId?: string | null;
  fromStatus?: string | null;
  toStatus?: string | null;
  actorRole?: string | null;
  note?: string | null;
  createdAt: string;
}

export interface LedgerEntrySummary {
  id: string;
  entryGroupId: string;
  companyId: string;
  entryType: string;
  accountCode: string;
  direction: 'DEBIT' | 'CREDIT';
  amountCents: number;
  currency: string;
  description: string;
  createdAt: string;
}

export interface WebhookEventSummary {
  id: string;
  provider: string;
  externalEventId: string;
  paymentReference?: string | null;
  eventType: string;
  signatureValid: boolean;
  serverValidated: boolean;
  processingStatus: string;
  processingNote?: string | null;
  receivedAt: string;
}

export interface PayoutTransfer {
  id: string;
  reference: string;
  amount: number;
  currency: string;
  companyId: string;
  companyName: string;
  billingTransactionId: string;
  destinationBankName: string;
  destinationAccountMasked: string;
  status: 'TRANSFERRED' | 'PENDING_BANK_REGISTRATION' | 'SCHEDULED';
  initiatedAt: string;
  settledAt: string | null;
}

export interface MasterFinancePackageBreakdown {
  planId: SubscriptionPlanId;
  name: string;
  siteRangeLabel: string;
  monthlyPrice: number;
  totalSubscribers: number;
  payingCount: number;
  trialCount: number;
  suspendedOrPastDueCount: number;
  monthlyRevenue: number;
}

export interface MasterFinanceAccountRow extends UserAccount {
  companyStatus: CompanyStatus;
  companyBillingStatus: SubscriptionBillingStatus;
  companyPlanName: string;
  companyMonthlyPrice: number;
}

export interface GatewayStatusInfo {
  payfastLive: boolean;
  payfastSandbox: boolean;
  activeProvider: 'PAYFAST' | 'MANUAL_EFT';
}

export interface MasterFinanceData {
  ownerEmail: string;
  currency: string;
  summary: {
    monthlyRecurringRevenue: number;
    annualRunRate: number;
    trialPipelineMonthly: number;
    atRiskMonthly: number;
    totalCompanies: number;
    activeCompanies: number;
    suspendedCompanies: number;
    cancelledCompanies: number;
    permanentResidentCompanies: number;
    permanentResidentAccounts: number;
    payingCompanies: number;
    trialCompanies: number;
    pastDueCompanies: number;
    pendingPaymentCompanies?: number;
    totalAccounts: number;
    activeAccounts: number;
    suspendedAccounts: number;
    adminAccounts: number;
    contractorAccounts: number;
  };
  gatewayStatus?: GatewayStatusInfo;
  payoutSummary: {
    totalCollected: number;
    totalTransferredToBank: number;
    pendingSettlement: number;
    autoBillingSubscribersCount: number;
    lastAutomatedRunAt: string | null;
  };
  ownerBankAccount: OwnerBankAccountSummary | null;
  billingTransactions: BillingTransaction[];
  payoutTransfers: PayoutTransfer[];
  ledgerEntries?: LedgerEntrySummary[];
  webhookEvents?: WebhookEventSummary[];
  packageBreakdown: MasterFinancePackageBreakdown[];
  plans: SubscriptionPlanInfo[];
  companies: MasterFinanceCompanyRow[];
  accounts: MasterFinanceAccountRow[];
}

export interface SheRequirementTemplate {
  id: string;
  code: string;
  name: string;
  regulationRef: string;
  section: string;
  required: boolean;
  critical: boolean;
  defaultValidityDays: number | null;
  description: string;
}

export type SheReviewAction = 'COMMENT' | 'REVIEWED' | 'APPROVE' | 'REJECT';

export interface SheReviewComment {
  id: string;
  authorId: string;
  authorName: string;
  authorRole: UserRole;
  action: SheReviewAction;
  message: string;
  createdAt: string;
}

export interface SheComplianceRecord {
  id: string;
  projectId: string;
  contractorId: string; // company/contractor user or contractor org scope
  templateId: string;
  status: SheItemStatus;
  expiryDate: string | null;
  fileName: string | null;
  fileMime: string | null;
  fileSize: number | null;
  storedFileId: string | null;
  uploadedBy: string | null;
  uploadedByName: string | null;
  uploadedAt: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  rejectionReason: string | null;
  notes: string | null;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  reviewComments?: SheReviewComment[];
}

export interface MergedSheItem extends SheRequirementTemplate {
  recordId: string;
  projectId: string;
  contractorId: string;
  status: SheItemStatus;
  effectiveStatus: SheItemStatus;
  expiryDate: string | null;
  fileName: string | null;
  fileMime?: string | null;
  fileSize: number | null;
  storedFileId: string | null;
  uploadedByName: string | null;
  uploadedAt: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  rejectionReason: string | null;
  notes: string | null;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  reviewComments?: SheReviewComment[];
}

export type IncidentCategory = 'RECORDABLE' | 'LOST_TIME' | 'NEAR_MISS' | 'ENVIRONMENTAL' | 'QUALITY_EVENT';

export interface IncidentRecord {
  id: string;
  companyId: string;
  projectId: string;
  category: IncidentCategory;
  title: string;
  description: string;
  location: string;
  dateOccurred: string;
  reportedBy: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  status: 'OPEN' | 'INVESTIGATING' | 'CLOSED';
}

export interface CapaRecord {
  id: string;
  companyId: string;
  projectId: string;
  title: string;
  source: string;
  assignedTo: string;
  dueDate: string;
  status: 'OPEN' | 'IN_PROGRESS' | 'COMPLETE';
  priority: 'LOW' | 'MEDIUM' | 'HIGH';
  createdAt: string;
}

export interface WorkHoursLog {
  id: string;
  companyId: string;
  projectId: string;
  periodLabel: string;
  hoursWorked: number;
  headcount: number;
  submittedBy: string;
  submittedAt: string;
  submittedTime?: string;
}

export interface TaskItem {
  id: string;
  companyId: string;
  projectId: string;
  type: 'MOC' | 'WORK_PERMIT';
  title: string;
  assignedTo: string;
  dueDate: string;
  status: 'PENDING' | 'COMPLETED';
}

export interface TrainingStat {
  id: string;
  companyId: string;
  projectId: string;
  workerName: string;
  courseName: string;
  status: 'COMPLETED' | 'INCOMPLETE';
  expiryDate: string | null;
}

export interface SafetyActivityLog {
  id: string;
  companyId: string;
  projectId: string;
  type: 'AUDIT_INSPECTION' | 'OBSERVATION' | 'SAFETY_MEETING';
  title: string;
  details: string;
  recordedBy: string;
  recordedAt: string;
  recordedTime?: string;
  scoreOrOutcome: string;
}

export interface AnnouncementAlert {
  id: string;
  severity: 'WARNING' | 'INFO';
  title: string;
  message: string;
  category: string;
  timestampLabel: string;
}

export interface SystemSettings {
  platformName: string;
  autoExpiryEnabled: boolean;
  requireAdminApprovalForContractors: boolean;
  expiryWarningDays: number;
}

export interface DashboardSummary {
  kpis: {
    trir: number;
    ltir: number;
    nearMiss: number;
    environmental: number;
    qualityEvent: number;
    workHours: number;
  };
  tasks: {
    mocCount: number;
    workPermitCount: number;
    items: TaskItem[];
  };
  capa: {
    overdueIncomplete: number;
    totalIncomplete: number;
    overduePercent: number;
    items: CapaRecord[];
  };
  training: {
    completedCount: number;
    totalCount: number;
    completedPercent: number;
    items: TrainingStat[];
  };
  announcements: AnnouncementAlert[];
  sheCompliance: {
    totalRequired: number;
    completeCount: number;
    missingCount: number;
    expiredCount: number;
    pendingApprovalCount: number;
    compliancePercent: number;
    criticalTotal: number;
    criticalComplete: number;
    licenseToOperate: 'APPROVED' | 'DENIED';
    expiringSoonCount: number;
  };
  roleStats: {
    totalCompanies?: number;
    activeCompanies?: number;
    totalProjects: number;
    totalContractors?: number;
    licensesExpiring?: number;
    overallCompliancePercent: number;
  };
  safetyKpis: {
    generatedAt: string;
    rollingTotalHours: number;
    daysSinceLastLti: number;
    proactiveToReactiveRatio: number;
    lagging: {
      trir: number;
      trirTarget: number;
      ltir: number;
      ltirTarget: number;
      dartRate: number;
      severityRate: number;
      incidentFrequencyRate: number;
      recordableCount: number;
      lostTimeCount: number;
      nearMissCount: number;
      environmentalCount: number;
      qualityEventCount: number;
      overdueCapaCount: number;
      totalIncompleteCapaCount: number;
      totalCapaCount: number;
      closedCapaCount: number;
      capaClosureRatePercent: number;
      capaOverduePercent: number;
      monthlyTrend: { month: string; trir: number; ltir: number; incidents: number; severity: number }[];
      recentIncidents: IncidentRecord[];
    };
    leading: {
      workHours: number;
      auditsCompleted: number;
      auditsTarget: number;
      observationsLogged: number;
      observationsTarget: number;
      safetyMeetingsCount: number;
      safetyMeetingsTarget: number;
      trainingCompletionPercent: number;
      trainingCompletedCount: number;
      trainingTotalCount: number;
      sheCompliancePercent: number;
      permitsCompleted: number;
      permitsPending: number;
      permitClosureRatePercent: number;
      leadingIndexScore: number;
      monthlyTrend: {
        month: string;
        audits: number;
        observations: number;
        meetings: number;
        workHours: number;
      }[];
      recentActivities: SafetyActivityLog[];
      recentWorkHours: WorkHoursLog[];
    };
  };
}

export interface BackupSnapshotMeta {
  fileName: string;
  createdAt: string;
  reason: string;
  appVersion: string;
  schemaVersion: number;
  sizeBytes: number;
  checksumSha256: string;
  checksumValid: boolean;
}

export interface VersionReleaseNote {
  version: string;
  schemaVersion: number;
  releasedAt: string;
  highlights: string[];
}

export interface MasterSystemDiagnostics {
  appVersion: string;
  schemaVersion: number;
  migrationsApplied: string[];
  nodeVersion: string;
  uptimeSec: number;
  memoryRssMb: number;
  memoryHeapUsedMb: number;
  lastRecoveryNotice: string | null;
  versionHistory: VersionReleaseNote[];
  recordCounts: {
    companies: number;
    projects: number;
    users: number;
    templates: number;
    sheRecords: number;
    incidents: number;
    capas: number;
    activities: number;
    workHoursLogs: number;
    billingTransactions: number;
    storedFiles: number;
  };
  storage: {
    dbFileBytes: number;
    uploadsCount: number;
    uniqueDiskFilesCount: number;
    uploadsDiskBytes: number;
    uploadsLogicalBytes: number;
    deduplicatedBytesSaved: number;
    backupsCount: number;
    backupsTotalBytes: number;
    diskTotalBytes: number | null;
    diskFreeBytes: number | null;
  };
  backups: BackupSnapshotMeta[];
}
