import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  Clock,
  CreditCard,
  ExternalLink,
  FileText,
  KeyRound,
  Landmark,
  Lock,
  Mail,
  Receipt,
  RefreshCw,
  Scale,
  ShieldCheck,
  UserCheck,
  Wrench,
} from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api';
import {
  validateEftReference,
  validateSouthAfricanBankAccount,
} from '../lib/cardValidation';
import { SA_BANK_PRESETS, SA_LEGAL_TERMS_VERSION } from '../data/southAfricaLegalTerms';
import { LegalTermsModal } from './LegalTermsModal';
import { BrandLogo } from './BrandLogo';
import type {
  BankAccountType,
  BillingInterval,
  BillingTransaction,
  Company,
  InvoiceRecord,
  PaymentMandateType,
  PayoutTransfer,
  SubscriberBillingProfile,
  SubscriptionPlanId,
  SubscriptionPlanInfo,
  UserAccount,
} from '../types/she';

interface SubscriberRegistrationStageProps {
  onEnterPortal: (user: UserAccount) => void;
  onSwitchToSignIn: (prefillEmail?: string) => void;
}

interface MasterSettlementBankInfo {
  accountHolderName: string;
  bankName: string;
  branchCode: string;
  accountType: BankAccountType;
  accountNumberMasked: string;
  referencePrefix: string;
}

interface GatewayStatusResponse {
  payfastLive: boolean;
  payfastSandbox?: boolean;
  activeProvider: 'PAYFAST' | 'MANUAL_EFT';
  masterSettlementBank: MasterSettlementBankInfo | null;
}

interface SubscribeRegisterResponse {
  requiresPaymentVerification: boolean;
  gatewayAvailable: boolean;
  provider: 'PAYFAST' | 'MANUAL_EFT';
  checkoutUrl: string | null;
  paymentReference: string;
  claimToken: string;
  pendingMasterVerification?: boolean;
  token?: string;
  user: UserAccount;
  company: Company;
  plan: SubscriptionPlanInfo;
  billingInterval: BillingInterval;
  billingProfile?: SubscriberBillingProfile | null;
  invoice?: InvoiceRecord | null;
  transaction: BillingTransaction;
  payout?: PayoutTransfer | null;
  masterSettlementBank?: MasterSettlementBankInfo | null;
}

type AccountMode = 'COMPANY' | 'INDEPENDENT_CONTRACTOR';
type StageStep = 1 | 2 | 3 | 4;

const PENDING_CLAIM_KEY = 'thor_pending_reg_claim';
const PENDING_RECEIPT_KEY = 'thor_pending_reg_receipt';

export const SubscriberRegistrationStage: React.FC<SubscriberRegistrationStageProps> = ({
  onEnterPortal,
  onSwitchToSignIn,
}) => {
  const [step, setStep] = useState<StageStep>(1);
  const [allPlans, setAllPlans] = useState<SubscriptionPlanInfo[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);
  const [gatewayStatus, setGatewayStatus] = useState<GatewayStatusResponse | null>(null);

  // Account Mode & Billing Interval
  const [accountMode, setAccountMode] = useState<AccountMode>('COMPANY');
  const [billingInterval, setBillingInterval] = useState<BillingInterval>('MONTHLY');

  // Step 1: Subscriber Details, Credentials & Company
  const [fullName, setFullName] = useState('');
  const [jobTitle, setJobTitle] = useState('SHE Manager / Company Administrator');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [registrationNumber, setRegistrationNumber] = useState('');
  const [industry, setIndustry] = useState('Construction & Civil Engineering');

  // Step 2: Package Selection
  const [selectedPlanId, setSelectedPlanId] = useState<SubscriptionPlanId>('BASIC');

  // Step 3: Payment Verification (PayFast Hosted Checkout or Verified SA Bank EFT), Terms + POPIA
  const [methodType, setMethodType] = useState<PaymentMandateType>('EFT_MANDATE');
  const [checkoutMode, setCheckoutMode] = useState<'ONLINE_GATEWAY' | 'MANUAL_EFT'>('MANUAL_EFT');
  const [holderName, setHolderName] = useState('');
  const [bankPreset, setBankPreset] = useState(SA_BANK_PRESETS[0].name);
  const [customBankName, setCustomBankName] = useState('');
  const [branchCode, setBranchCode] = useState(SA_BANK_PRESETS[0].branchCode);
  const [accountType, setAccountType] = useState<BankAccountType>('BUSINESS_CURRENT');
  const [accountNumber, setAccountNumber] = useState('');
  const [initialEftProof, setInitialEftProof] = useState('');
  const [billingEmail, setBillingEmail] = useState('');
  const [billingDay, setBillingDay] = useState('1');
  const [autoRenewEnabled, setAutoRenewEnabled] = useState(true);
  const [acceptTermsAndPopia, setAcceptTermsAndPopia] = useState(false);
  const [acceptDebitOrderMandate, setAcceptDebitOrderMandate] = useState(false);
  const [termsModalOpen, setTermsModalOpen] = useState(false);

  // Step 4: Pending Webhook / EFT Verification or Activated Credentials
  const [receipt, setReceipt] = useState<SubscribeRegisterResponse | null>(null);
  const [eftProofInput, setEftProofInput] = useState('');
  const [eftSubmitting, setEftSubmitting] = useState(false);
  const [checkingPayment, setCheckingPayment] = useState(false);
  const [step4Notice, setStep4Notice] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setPlansLoading(true);

    void Promise.all([
      apiFetch<{ plans: SubscriptionPlanInfo[] }>('/api/plans?scope=ALL'),
      apiFetch<GatewayStatusResponse>('/api/billing/gateway-status'),
    ])
      .then(([plansRes, gwRes]) => {
        if (!active) return;
        setAllPlans(plansRes.plans || []);
        setGatewayStatus(gwRes);
        if (gwRes.payfastLive) {
          setCheckoutMode('ONLINE_GATEWAY');
          setMethodType('CARD');
        } else {
          setCheckoutMode('MANUAL_EFT');
          setMethodType('EFT_MANDATE');
        }
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to load subscription packages');
        }
      })
      .finally(() => {
        if (active) setPlansLoading(false);
      });

    // Check if returning from PayFast hosted checkout
    const params = new URLSearchParams(window.location.search);
    const paymentRef = params.get('payment_ref') || '';
    const paymentCancelled = params.get('payment_cancelled') || '';

    let savedClaim = '';
    let savedReceipt: SubscribeRegisterResponse | null = null;
    try {
      savedClaim = sessionStorage.getItem(PENDING_CLAIM_KEY) || '';
      const rawReceipt = sessionStorage.getItem(PENDING_RECEIPT_KEY);
      if (rawReceipt) {
        savedReceipt = JSON.parse(rawReceipt) as SubscribeRegisterResponse;
      }
    } catch {
      // Ignore storage access errors
    }

    if (paymentCancelled && savedReceipt) {
      setReceipt(savedReceipt);
      setStep(4);
      setError(
        'PayFast checkout was canceled before completion. Complete payment or submit an EFT proof reference below to unlock your portal.'
      );
      window.history.replaceState({}, '', window.location.pathname);
    } else if (paymentRef && savedClaim) {
      if (savedReceipt) {
        setReceipt(savedReceipt);
        setStep(4);
      }
      setCheckingPayment(true);
      void pollServerVerification(paymentRef, savedClaim, savedReceipt, () => active).finally(() => {
        if (active) setCheckingPayment(false);
        window.history.replaceState({}, '', window.location.pathname);
      });
    }

    return () => {
      active = false;
    };
  }, []);

  async function pollServerVerification(
    paymentRef: string,
    claimToken: string,
    fallbackReceipt: SubscribeRegisterResponse | null,
    isMounted: () => boolean
  ) {
    // Poll read-only server status while PayFast ITN webhook finalises (never activate from URL alone)
    const delaysMs = [0, 2000, 3000, 4000];
    for (const delay of delaysMs) {
      if (!isMounted()) return;
      if (delay > 0) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      try {
        const res = await apiFetch<{
          paid: boolean;
          awaitingWebhook?: boolean;
          status?: string;
          token?: string;
          user?: UserAccount;
          company?: Company;
          transaction: BillingTransaction;
        }>('/api/billing/check-status', {
          method: 'POST',
          body: JSON.stringify({
            paymentReference: paymentRef,
            claimToken,
          }),
        });

        if (!isMounted()) return;

        if (res.paid && res.token && res.user && res.company) {
          const unlocked: SubscribeRegisterResponse = {
            ...(fallbackReceipt || {
              requiresPaymentVerification: false,
              gatewayAvailable: true,
              provider: res.transaction.gatewayProvider === 'PAYFAST' ? 'PAYFAST' : 'MANUAL_EFT',
              checkoutUrl: null,
              paymentReference: paymentRef,
              claimToken,
              plan: {
                id: res.transaction.planId,
                name: res.transaction.planName,
                siteRangeLabel: res.company.maxSites ? `1–${res.company.maxSites} Sites` : 'Unlimited Sites',
                maxSites: res.company.maxSites ?? null,
                monthlyPrice: res.company.monthlyPrice ?? res.transaction.amount,
                currency: res.transaction.currency,
                description: '',
                features: [],
              },
              billingInterval: res.transaction.billingInterval || 'MONTHLY',
            }),
            requiresPaymentVerification: false,
            token: res.token,
            user: res.user,
            company: res.company,
            transaction: res.transaction,
          };
          setReceipt(unlocked);
          setStep(4);
          setStep4Notice(
            'PayFast webhook notification confirmed and settled in PostgreSQL ledger. Your portal account is now active.'
          );
          try {
            sessionStorage.removeItem(PENDING_CLAIM_KEY);
            sessionStorage.removeItem(PENDING_RECEIPT_KEY);
          } catch {
            // ignore
          }
          return;
        }

        if (fallbackReceipt) {
          setReceipt({ ...fallbackReceipt, transaction: res.transaction });
        }
        setStep4Notice(
          res.awaitingWebhook
            ? 'Waiting for PayFast ITN confirmation webhook (return URL alone never unlocks access). Click Check Payment Confirmation if settling takes a few seconds.'
            : `Current payment status: ${res.transaction.status}.`
        );
      } catch (err) {
        if (!isMounted()) return;
        setError(err instanceof Error ? err.message : 'Unable to verify payment status yet.');
        return;
      }
    }
  }

  // Keep selectedPlanId aligned with accountMode
  const visiblePlans = allPlans.filter((p) =>
    accountMode === 'INDEPENDENT_CONTRACTOR'
      ? p.planScope === 'CONTRACTOR' || p.id === 'CONTRACTOR_PRO'
      : p.planScope !== 'CONTRACTOR' && p.id !== 'CONTRACTOR_PRO'
  );

  useEffect(() => {
    if (visiblePlans.length > 0 && !visiblePlans.some((p) => p.id === selectedPlanId)) {
      setSelectedPlanId(visiblePlans[0].id);
    }
  }, [accountMode, visiblePlans.length]);

  const selectedPlan = visiblePlans.find((p) => p.id === selectedPlanId) || visiblePlans[0] || null;
  const hasLiveGateway = Boolean(gatewayStatus?.payfastLive);

  function getPlanDisplayPrice(plan: SubscriptionPlanInfo): number {
    if (billingInterval === 'ANNUAL') {
      return plan.annualPrice ?? Math.round(plan.monthlyPrice * 10);
    }
    return plan.monthlyPrice;
  }

  const pwChecks = {
    length: password.length >= 8,
    upper: /[A-Z]/.test(password),
    lower: /[a-z]/.test(password),
    digit: /[0-9]/.test(password),
    special: /[^A-Za-z0-9]/.test(password),
  };
  const passwordStrong =
    pwChecks.length && pwChecks.upper && pwChecks.lower && pwChecks.digit && pwChecks.special;

  function handleSelectAccountMode(mode: AccountMode) {
    setAccountMode(mode);
    setJobTitle(
      mode === 'INDEPENDENT_CONTRACTOR'
        ? 'Independent Contractor / SHE Practitioner'
        : 'SHE Manager / Company Administrator'
    );
  }

  function validateStep1(): string | null {
    if (fullName.trim().length < 2) return 'Enter your full name (at least 2 characters).';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      return 'Enter a valid email address for your login credentials.';
    }
    if (companyName.trim().length < 2) {
      return accountMode === 'INDEPENDENT_CONTRACTOR'
        ? 'Enter your trading or contractor business name.'
        : 'Enter your company or organisation legal name.';
    }
    if (!passwordStrong) {
      return 'Choose a strong password (8+ chars, uppercase, lowercase, number, and symbol).';
    }
    if (password !== confirmPassword) return 'Password confirmation does not match.';
    return null;
  }

  function handleNextFromStep1(e: React.FormEvent) {
    e.preventDefault();
    const err = validateStep1();
    if (err) {
      setError(err);
      return;
    }
    setError('');
    if (!holderName) setHolderName(companyName.trim() || fullName.trim());
    if (!billingEmail) setBillingEmail(email.trim().toLowerCase());
    setStep(2);
  }

  function handleNextFromStep2() {
    if (!selectedPlan) {
      setError('Select a subscription package to continue.');
      return;
    }
    setError('');
    setStep(3);
  }

  async function handleCompleteSubscriptionAndRegister(e: React.FormEvent) {
    e.preventDefault();
    setError('');

    if (!selectedPlan) {
      setError('Select a subscription package first.');
      return;
    }
    if (!acceptTermsAndPopia || !acceptDebitOrderMandate) {
      setError(
        'Please accept both the South African Terms & Conditions (POPIA Notice) and Recurring Payment Authority before registering.'
      );
      return;
    }

    const useGatewayHosted = hasLiveGateway && checkoutMode === 'ONLINE_GATEWAY';
    const resolvedBankName =
      methodType === 'CARD'
        ? 'PayFast Hosted Checkout'
        : bankPreset === 'OTHER'
        ? customBankName.trim()
        : bankPreset;

    if (methodType !== 'CARD') {
      if (!useGatewayHosted || accountNumber.replace(/\D/g, '').length > 0) {
        const bankCheck = validateSouthAfricanBankAccount({
          bankName: resolvedBankName,
          branchCode,
          accountNumber,
        });
        if (!bankCheck.valid) {
          setError(bankCheck.reason || 'Enter a valid South African bank branch code and account number.');
          return;
        }
      }
    }

    if (initialEftProof.trim().length > 0) {
      const eftCheck = validateEftReference(initialEftProof);
      if (!eftCheck.valid) {
        setError(eftCheck.reason || 'Invalid EFT payment reference.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const res = await apiFetch<SubscribeRegisterResponse>('/api/auth/subscribe-register', {
        method: 'POST',
        body: JSON.stringify({
          accountMode,
          billingInterval,
          name: fullName.trim(),
          email: email.trim().toLowerCase(),
          password,
          jobTitle: jobTitle.trim(),
          companyName: companyName.trim(),
          registrationNumber: registrationNumber.trim(),
          industry: industry.trim(),
          planId: selectedPlan.id,
          paymentMethodType: methodType,
          checkoutMode: useGatewayHosted ? 'ONLINE_GATEWAY' : 'MANUAL_EFT',
          holderName: holderName.trim(),
          bankName: resolvedBankName,
          brandOrBank: resolvedBankName,
          branchCode: methodType === 'CARD' ? '' : branchCode.trim(),
          accountType: methodType === 'CARD' ? 'BUSINESS_CURRENT' : accountType,
          accountNumber: methodType === 'CARD' ? '' : accountNumber.replace(/\D/g, ''),
          eftProofReference: initialEftProof.trim() || undefined,
          billingEmail: (billingEmail || email).trim().toLowerCase(),
          billingDayOfMonth: Number(billingDay || 1),
          autoBillingEnabled: autoRenewEnabled,
          acceptTermsAndPopia,
          acceptDebitOrderMandate,
        }),
      });

      setAccountNumber('');
      setReceipt(res);

      if (res.checkoutUrl) {
        try {
          sessionStorage.setItem(PENDING_CLAIM_KEY, res.claimToken);
          sessionStorage.setItem(PENDING_RECEIPT_KEY, JSON.stringify(res));
        } catch {
          // ignore
        }
        window.location.assign(res.checkoutUrl);
        return;
      }

      if (res.token && res.user) {
        try {
          sessionStorage.removeItem(PENDING_CLAIM_KEY);
          sessionStorage.removeItem(PENDING_RECEIPT_KEY);
        } catch {
          // ignore
        }
        setAuthToken(res.token);
        onEnterPortal(res.user);
        return;
      }

      try {
        sessionStorage.setItem(PENDING_CLAIM_KEY, res.claimToken);
        sessionStorage.setItem(PENDING_RECEIPT_KEY, JSON.stringify(res));
      } catch {
        // ignore
      }
      setStep(4);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Subscription registration failed');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmitEftProof(e: React.FormEvent) {
    e.preventDefault();
    if (!receipt) return;
    setError('');
    setStep4Notice('');
    const eftCheck = validateEftReference(eftProofInput);
    if (!eftCheck.valid) {
      setError(eftCheck.reason || 'Enter a valid bank EFT reference.');
      return;
    }

    setEftSubmitting(true);
    try {
      const res = await apiFetch<{ transaction: BillingTransaction }>('/api/billing/submit-eft-proof', {
        method: 'POST',
        body: JSON.stringify({
          paymentReference: receipt.paymentReference,
          eftProofReference: eftCheck.clean,
          claimToken: receipt.claimToken,
        }),
      });
      const updated = { ...receipt, transaction: res.transaction };
      setReceipt(updated);
      setEftProofInput('');
      setStep4Notice(
        `Bank EFT proof (${res.transaction.eftProofReference}) logged. Your account unlocks as soon as the Master Owner confirms receipt of funds.`
      );
      try {
        sessionStorage.setItem(PENDING_RECEIPT_KEY, JSON.stringify(updated));
      } catch {
        // ignore
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit EFT proof reference');
    } finally {
      setEftSubmitting(false);
    }
  }

  async function handleCheckPaymentStatus() {
    if (!receipt) return;
    setError('');
    setStep4Notice('');
    setCheckingPayment(true);
    try {
      const res = await apiFetch<{
        paid: boolean;
        awaitingWebhook?: boolean;
        status?: string;
        token?: string;
        user?: UserAccount;
        company?: Company;
        transaction: BillingTransaction;
      }>('/api/billing/check-status', {
        method: 'POST',
        body: JSON.stringify({
          paymentReference: receipt.paymentReference,
          claimToken: receipt.claimToken,
        }),
      });

      if (res.paid && res.token && res.user && res.company) {
        const updated: SubscribeRegisterResponse = {
          ...receipt,
          requiresPaymentVerification: false,
          token: res.token,
          user: res.user,
          company: res.company,
          transaction: res.transaction,
        };
        setReceipt(updated);
        setStep4Notice('Payment confirmed and settled in Cloud SQL ledger! Your portal is now active.');
        try {
          sessionStorage.removeItem(PENDING_CLAIM_KEY);
          sessionStorage.removeItem(PENDING_RECEIPT_KEY);
        } catch {
          // ignore
        }
      } else {
        setReceipt({ ...receipt, transaction: res.transaction });
        setStep4Notice(
          res.awaitingWebhook
            ? `Awaiting ${receipt.provider === 'PAYFAST' ? 'PayFast ITN webhook' : 'Master Owner EFT'} confirmation (${res.transaction.status}).`
            : `Current payment status: ${res.transaction.status}.`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to check payment verification status');
    } finally {
      setCheckingPayment(false);
    }
  }

  function handleStageBack() {
    setError('');
    if (step === 2) {
      setStep(1);
    } else if (step === 3) {
      setStep(2);
    } else if (step === 4 && receipt) {
      setAuthToken(null);
      onSwitchToSignIn(receipt.user.email);
    } else {
      onSwitchToSignIn();
    }
  }

  const backButtonLabel =
    step === 2
      ? 'Back to Step 1 (Details)'
      : step === 3
      ? 'Back to Step 2 (Package)'
      : 'Back to Sign In';

  const stepsMeta = [
    { id: 1 as const, label: '01. Details & Credentials' },
    { id: 2 as const, label: '02. Select Package' },
    { id: 3 as const, label: '03. Verify & Pay' },
    { id: 4 as const, label: '04. Activation Status' },
  ];

  const isPaidActivated = Boolean(
    receipt?.token && receipt?.transaction.status === 'PAID' && receipt?.company.status === 'ACTIVE'
  );

  const selectedDueAmount = selectedPlan ? getPlanDisplayPrice(selectedPlan) : 0;

  return (
    <div className="space-y-4">
      {/* Persistent Top Back Bar */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={handleStageBack}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-neutral-300 bg-white hover:bg-neutral-50 text-xs font-semibold text-[#222528] cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5 text-[#4CAF50]" />
          <span>{backButtonLabel}</span>
        </button>
        <span className="text-[11px] font-semibold text-neutral-500 tabular-nums">
          Step {step} of 4
        </span>
      </div>

      {/* Horizontal Stepper */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 pb-3 border-b border-neutral-200">
        {stepsMeta.map((s) => {
          const isCurrent = step === s.id;
          const isDone = step > s.id;
          const clickable = step < 4 && s.id < step;
          return (
            <button
              key={s.id}
              type="button"
              disabled={!clickable}
              onClick={() => clickable && setStep(s.id)}
              className={`px-2.5 py-2 rounded-md text-left text-[11px] font-semibold transition-colors ${
                isCurrent
                  ? 'bg-[#222528] text-white'
                  : isDone
                  ? 'bg-green-50 text-[#2E7D32] border border-green-200 cursor-pointer hover:bg-green-100'
                  : 'bg-neutral-100 text-neutral-500 cursor-default'
              }`}
            >
              <span className="truncate block">{s.label}</span>
            </button>
          );
        })}
      </div>

      {error && (
        <div className="px-3 py-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-700 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* STEP 1: Subscriber Account Mode, Details & Credentials */}
      {step === 1 && (
        <form onSubmit={handleNextFromStep1} className="space-y-4 text-xs">
          <div>
            <h2 className="text-sm font-bold text-[#222528]">
              Step 1: Register Your Subscriber Details &amp; Login Credentials
            </h2>
            <p className="text-[11px] text-neutral-500 mt-0.5">
              Choose whether you are registering a Principal Company workspace or an Independent Contractor Pro account. Contractors invited by an existing company remain 100% free.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => handleSelectAccountMode('COMPANY')}
              className={`p-3 rounded-md border text-left transition-colors cursor-pointer ${
                accountMode === 'COMPANY'
                  ? 'border-[#4CAF50] bg-green-50/50 ring-1 ring-[#4CAF50]'
                  : 'border-neutral-200 bg-white hover:border-neutral-300'
              }`}
            >
              <div className="flex items-center gap-2 font-bold text-[#222528]">
                <Building2 className="w-4 h-4 text-[#4CAF50]" />
                <span>Company / Principal Contractor</span>
              </div>
              <div className="text-[11px] text-neutral-600 mt-1">
                Full Administrator portal with Basic (1–5 sites), Standard (1–15 sites), or Unlimited site plans plus free invited Registered Users.
              </div>
            </button>

            <button
              type="button"
              onClick={() => handleSelectAccountMode('INDEPENDENT_CONTRACTOR')}
              className={`p-3 rounded-md border text-left transition-colors cursor-pointer ${
                accountMode === 'INDEPENDENT_CONTRACTOR'
                  ? 'border-[#4CAF50] bg-green-50/50 ring-1 ring-[#4CAF50]'
                  : 'border-neutral-200 bg-white hover:border-neutral-300'
              }`}
            >
              <div className="flex items-center gap-2 font-bold text-[#222528]">
                <Wrench className="w-4 h-4 text-[#4CAF50]" />
                <span>Independent Contractor Pro (Optional)</span>
              </div>
              <div className="text-[11px] text-neutral-600 mt-1">
                Self-managed SHE File &amp; License To Operate subscription for independent contractors without a host company invite.
              </div>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-neutral-700 mb-1">Full Name</label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="e.g. Thabo Mokoena"
                className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-[#4CAF50]"
              />
            </div>

            <div>
              <label className="block font-semibold text-neutral-700 mb-1">Job Title / Position</label>
              <input
                type="text"
                value={jobTitle}
                onChange={(e) => setJobTitle(e.target.value)}
                placeholder="e.g. Director / SHE Manager"
                className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-[#4CAF50]"
              />
            </div>

            <div>
              <label className="block font-semibold text-neutral-700 mb-1">
                Login Email Address
              </label>
              <div className="relative">
                <Mail className="w-3.5 h-3.5 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@company.co.za"
                  className="w-full pl-8 pr-3 py-2 border border-neutral-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-[#4CAF50]"
                />
              </div>
            </div>

            <div>
              <label className="block font-semibold text-neutral-700 mb-1">
                {accountMode === 'INDEPENDENT_CONTRACTOR'
                  ? 'Trading / Contractor Business Name'
                  : 'Company / Organisation Legal Name'}
              </label>
              <div className="relative">
                <Building2 className="w-3.5 h-3.5 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  required
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                  placeholder="e.g. Mokoena Civil Works (Pty) Ltd"
                  className="w-full pl-8 pr-3 py-2 border border-neutral-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-[#4CAF50]"
                />
              </div>
            </div>

            <div>
              <label className="block font-semibold text-neutral-700 mb-1">
                CIPC Registration No. (Optional)
              </label>
              <input
                type="text"
                value={registrationNumber}
                onChange={(e) => setRegistrationNumber(e.target.value)}
                placeholder="e.g. 2026/123456/07"
                className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-[#4CAF50]"
              />
            </div>

            <div>
              <label className="block font-semibold text-neutral-700 mb-1">Industry Sector</label>
              <input
                type="text"
                value={industry}
                onChange={(e) => setIndustry(e.target.value)}
                placeholder="Construction & Engineering"
                className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-[#4CAF50]"
              />
            </div>

            <div>
              <label className="block font-semibold text-neutral-700 mb-1">Create Strong Password</label>
              <div className="relative">
                <Lock className="w-3.5 h-3.5 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Min 8 chars, A-z, 0-9 & symbol"
                  className="w-full pl-8 pr-3 py-2 border border-neutral-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-[#4CAF50]"
                />
              </div>
            </div>

            <div>
              <label className="block font-semibold text-neutral-700 mb-1">Confirm Password</label>
              <div className="relative">
                <KeyRound className="w-3.5 h-3.5 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter strong password"
                  className="w-full pl-8 pr-3 py-2 border border-neutral-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-[#4CAF50]"
                />
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-neutral-600">
            <span className={pwChecks.length ? 'text-[#2E7D32] font-semibold' : ''}>
              {pwChecks.length ? '✓' : '○'} 8+ characters
            </span>
            <span className={pwChecks.upper ? 'text-[#2E7D32] font-semibold' : ''}>
              {pwChecks.upper ? '✓' : '○'} Uppercase (A–Z)
            </span>
            <span className={pwChecks.lower ? 'text-[#2E7D32] font-semibold' : ''}>
              {pwChecks.lower ? '✓' : '○'} Lowercase (a–z)
            </span>
            <span className={pwChecks.digit ? 'text-[#2E7D32] font-semibold' : ''}>
              {pwChecks.digit ? '✓' : '○'} Number (0–9)
            </span>
            <span className={pwChecks.special ? 'text-[#2E7D32] font-semibold' : ''}>
              {pwChecks.special ? '✓' : '○'} Symbol (!@#$%)
            </span>
          </div>

          <div className="pt-2 border-t border-neutral-200 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => onSwitchToSignIn()}
              className="text-neutral-600 hover:text-black font-medium inline-flex items-center gap-1 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Already subscribed? Sign In</span>
            </button>
            <button
              type="submit"
              className="py-2 px-4 rounded-md bg-[#4CAF50] hover:bg-[#43A047] text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <span>Next: Select Package</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </form>
      )}

      {/* STEP 2: Package & Billing Cycle Selection */}
      {step === 2 && (
        <div className="space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-[#222528]">
                Step 2: Select Your Subscription Package &amp; Billing Cycle
              </h2>
              <p className="text-[11px] text-neutral-500 mt-0.5">
                Choose the plan for <strong>{companyName}</strong>. All ZAR prices include 15% South African VAT. Access unlocks only after PayFast ITN or Master EFT verification.
              </p>
            </div>

            <div className="inline-flex rounded-md border border-neutral-300 bg-neutral-100 p-0.5">
              <button
                type="button"
                onClick={() => setBillingInterval('MONTHLY')}
                className={`px-3 py-1.5 rounded text-[11px] font-semibold cursor-pointer ${
                  billingInterval === 'MONTHLY'
                    ? 'bg-white text-[#222528] shadow-xs'
                    : 'text-neutral-600 hover:text-[#222528]'
                }`}
              >
                Monthly Billing
              </button>
              <button
                type="button"
                onClick={() => setBillingInterval('ANNUAL')}
                className={`px-3 py-1.5 rounded text-[11px] font-semibold cursor-pointer ${
                  billingInterval === 'ANNUAL'
                    ? 'bg-[#4CAF50] text-white shadow-xs'
                    : 'text-neutral-600 hover:text-[#222528]'
                }`}
              >
                Annual (Save 2 Months)
              </button>
            </div>
          </div>

          {plansLoading ? (
            <div className="py-8 text-center text-neutral-500">
              Loading commercial packages...
            </div>
          ) : (
            <div
              className={`grid grid-cols-1 ${
                visiblePlans.length === 1 ? 'md:grid-cols-1 max-w-md' : 'md:grid-cols-3'
              } gap-3`}
            >
              {visiblePlans.map((pkg) => {
                const isSelected = selectedPlanId === pkg.id;
                const price = getPlanDisplayPrice(pkg);
                return (
                  <button
                    key={pkg.id}
                    type="button"
                    onClick={() => setSelectedPlanId(pkg.id)}
                    className={`text-left rounded-md border p-4 flex flex-col justify-between transition-all cursor-pointer ${
                      isSelected
                        ? 'border-[#4CAF50] ring-2 ring-[#4CAF50] bg-green-50/40'
                        : 'border-neutral-200 bg-white hover:border-neutral-400'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-sm text-[#222528]">{pkg.name}</span>
                        {isSelected && (
                          <CheckCircle2 className="w-4 h-4 text-[#4CAF50] shrink-0" />
                        )}
                      </div>
                      <div className="mt-1.5 flex items-baseline gap-1 tabular-nums">
                        <span className="text-xl font-bold text-[#2E7D32]">
                          {pkg.currency}
                          {price.toLocaleString()}
                        </span>
                        <span className="text-[11px] text-neutral-500">
                          / {billingInterval === 'ANNUAL' ? 'year' : 'month'} (incl. VAT)
                        </span>
                      </div>
                      <div className="text-[11px] font-semibold text-neutral-700 mt-1">
                        Capacity: {pkg.siteRangeLabel}
                      </div>
                      <p className="text-[11px] text-neutral-600 mt-2 leading-relaxed">
                        {pkg.description}
                      </p>
                      <ul className="mt-3 pt-2.5 border-t border-neutral-100 space-y-1 text-[11px] text-neutral-700">
                        {pkg.features.map((f) => (
                          <li key={f} className="flex items-start gap-1.5">
                            <span className="text-[#4CAF50] font-bold">✓</span>
                            <span>{f}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {selectedPlan && (
            <div className="px-3.5 py-2.5 rounded-md bg-neutral-50 border border-neutral-200 flex flex-wrap items-center justify-between gap-2">
              <div className="text-neutral-700">
                Selected Package: <strong className="text-[#222528]">{selectedPlan.name}</strong> ·{' '}
                {billingInterval} · {selectedPlan.siteRangeLabel}
              </div>
              <div className="font-bold text-[#2E7D32] tabular-nums">
                Due Today: {selectedPlan.currency}
                {selectedDueAmount.toLocaleString()} (incl. 15% VAT)
              </div>
            </div>
          )}

          <div className="pt-2 border-t border-neutral-200 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="py-2 px-3 rounded-md border border-neutral-300 bg-white text-neutral-700 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Details</span>
            </button>
            <button
              type="button"
              disabled={!selectedPlan}
              onClick={handleNextFromStep2}
              className="py-2 px-4 rounded-md bg-[#4CAF50] hover:bg-[#43A047] text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <span>
                Next: Verify &amp; Pay{' '}
                {selectedPlan ? `${selectedPlan.currency}${selectedDueAmount.toLocaleString()}` : ''}
              </span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* STEP 3: PayFast Hosted Checkout or Verified SA Bank EFT, Terms + POPIA */}
      {step === 3 && selectedPlan && (
        <form onSubmit={handleCompleteSubscriptionAndRegister} className="space-y-3.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-[#222528]">
                Step 3: Verified Payment for {selectedPlan.name} ({billingInterval})
              </h2>
              <p className="text-[11px] text-neutral-500 mt-0.5">
                Online payments use PayFast Hosted Checkout (PCI-DSS Level 1) — raw card numbers and CVV are never collected or stored here.
              </p>
            </div>
            <div className="text-right tabular-nums">
              <div className="text-[11px] text-neutral-500">
                {billingInterval === 'ANNUAL' ? 'Annual Total (VAT incl.)' : 'Cycle 1 Due (VAT incl.)'}
              </div>
              <div className="text-base font-bold text-[#2E7D32]">
                {selectedPlan.currency}
                {selectedDueAmount.toLocaleString()}
              </div>
            </div>
          </div>

          <div
            className={`p-2.5 rounded-md border text-[11px] flex items-start gap-2 ${
              hasLiveGateway
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-amber-50 border-amber-200 text-amber-900'
            }`}
          >
            <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              {hasLiveGateway ? (
                <>
                  <strong>
                    PayFast South Africa {gatewayStatus?.payfastSandbox ? '(Sandbox)' : '(Live)'} Enabled:
                  </strong>{' '}
                  Online Checkout redirects safely to PayFast (3D-Secure Card, Instant EFT, PayShap, &amp; Ad-Hoc Renewal Token). Your portal unlocks only after PayFast&apos;s verified ITN webhook settles into PostgreSQL.
                </>
              ) : (
                <>
                  <strong>South African Bank EFT Verification Active:</strong> Transfer the exact subscription fee to the Master Settlement Bank below and enter your 6–36 character bank EFT reference. Your account unlocks upon Master Owner verification.
                </>
              )}
            </div>
          </div>

          {hasLiveGateway && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setCheckoutMode('ONLINE_GATEWAY');
                  setMethodType('CARD');
                }}
                className={`p-2.5 rounded-md border text-left cursor-pointer ${
                  checkoutMode === 'ONLINE_GATEWAY'
                    ? 'border-[#4CAF50] bg-green-50/50 ring-1 ring-[#4CAF50]'
                    : 'border-neutral-200 bg-white'
                }`}
              >
                <div className="font-semibold text-[#222528]">
                  Instant PayFast Hosted Checkout
                </div>
                <div className="text-[11px] text-neutral-500">
                  Card, Instant EFT, PayShap &amp; Ad-Hoc Token — verified automatically via ITN webhook.
                </div>
              </button>
              <button
                type="button"
                onClick={() => {
                  setCheckoutMode('MANUAL_EFT');
                  setMethodType('EFT_MANDATE');
                }}
                className={`p-2.5 rounded-md border text-left cursor-pointer ${
                  checkoutMode === 'MANUAL_EFT'
                    ? 'border-[#4CAF50] bg-green-50/50 ring-1 ring-[#4CAF50]'
                    : 'border-neutral-200 bg-white'
                }`}
              >
                <div className="font-semibold text-[#222528]">SA Bank Details (EFT / Debit Order)</div>
                <div className="text-[11px] text-neutral-500">
                  Subscribe with your South African bank account for immediate portal access while settlement clears.
                </div>
              </button>
            </div>
          )}

          {(!hasLiveGateway || checkoutMode === 'MANUAL_EFT') && gatewayStatus?.masterSettlementBank && (
            <div className="p-3 rounded-md bg-neutral-50 border border-neutral-200 space-y-2">
              <div className="font-semibold text-[#222528] text-[11px]">
                Master Settlement Bank Details (Reference Prefix: {gatewayStatus.masterSettlementBank.referencePrefix})
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                <div>
                  <span className="text-neutral-500 block">Bank</span>
                  <strong>{gatewayStatus.masterSettlementBank.bankName}</strong>
                </div>
                <div>
                  <span className="text-neutral-500 block">Account Holder</span>
                  <strong>{gatewayStatus.masterSettlementBank.accountHolderName}</strong>
                </div>
                <div>
                  <span className="text-neutral-500 block">Branch Code</span>
                  <strong className="font-mono">{gatewayStatus.masterSettlementBank.branchCode}</strong>
                </div>
                <div>
                  <span className="text-neutral-500 block">Account (Masked)</span>
                  <strong className="font-mono">{gatewayStatus.masterSettlementBank.accountNumberMasked}</strong>
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <div>
              <label className="block font-semibold text-neutral-700 mb-1">
                Payment Mandate Type
              </label>
              <select
                value={methodType}
                onChange={(e) => {
                  const next = e.target.value as PaymentMandateType;
                  setMethodType(next);
                  if (next === 'CARD') {
                    setCheckoutMode('ONLINE_GATEWAY');
                  } else {
                    setCheckoutMode('MANUAL_EFT');
                  }
                }}
                className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white"
              >
                {hasLiveGateway && (
                  <option value="CARD">PayFast Online (Card / Instant EFT / PayShap)</option>
                )}
                <option value="EFT_MANDATE">SA Bank Account — EFT Settlement</option>
                <option value="DEBIT_ORDER">SA Bank Account — DebiCheck / Debit Order</option>
              </select>
            </div>

            <div>
              <label className="block font-semibold text-neutral-700 mb-1">
                Account Holder / Signatory Name
              </label>
              <input
                type="text"
                required
                value={holderName}
                onChange={(e) => setHolderName(e.target.value)}
                placeholder="Company or Signatory Name"
                className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white"
              />
            </div>

            {methodType === 'CARD' ? (
              <div className="sm:col-span-1 lg:col-span-1 p-2.5 rounded-md bg-neutral-50 border border-neutral-200 text-[11px] text-neutral-700 flex items-center gap-2">
                <Lock className="w-4 h-4 text-[#4CAF50] shrink-0" />
                <span>
                  Card, Instant EFT, or PayShap details are entered directly on PayFast&apos;s encrypted hosted page.
                </span>
              </div>
            ) : (
              <>
                <div>
                  <label className="block font-semibold text-neutral-700 mb-1">South African Bank</label>
                  <select
                    value={bankPreset}
                    onChange={(e) => {
                      const selected = e.target.value;
                      setBankPreset(selected);
                      const match = SA_BANK_PRESETS.find((b) => b.name === selected);
                      if (match) setBranchCode(match.branchCode);
                    }}
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white"
                  >
                    {SA_BANK_PRESETS.map((b) => (
                      <option key={b.name} value={b.name}>
                        {b.name}
                      </option>
                    ))}
                    <option value="OTHER">Other South African Bank</option>
                  </select>
                </div>

                {bankPreset === 'OTHER' && (
                  <div>
                    <label className="block font-semibold text-neutral-700 mb-1">Custom Bank Name</label>
                    <input
                      type="text"
                      required
                      value={customBankName}
                      onChange={(e) => setCustomBankName(e.target.value)}
                      placeholder="Enter bank name"
                      className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white"
                    />
                  </div>
                )}

                <div>
                  <label className="block font-semibold text-neutral-700 mb-1">
                    SA Universal Branch Code (6 digits)
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={6}
                    value={branchCode}
                    onChange={(e) => setBranchCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="250655"
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white font-mono tabular-nums"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-neutral-700 mb-1">Account Type</label>
                  <select
                    value={accountType}
                    onChange={(e) => setAccountType(e.target.value as BankAccountType)}
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white"
                  >
                    <option value="BUSINESS_CURRENT">Business Current</option>
                    <option value="CHEQUE">Cheque Account</option>
                    <option value="SAVINGS">Savings Account</option>
                    <option value="TRANSMISSION">Transmission Account</option>
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-neutral-700 mb-1">
                    Bank Account Number (9–13 digits)
                  </label>
                  <input
                    type="password"
                    required={!hasLiveGateway || checkoutMode === 'MANUAL_EFT'}
                    autoComplete="off"
                    value={accountNumber}
                    onChange={(e) => setAccountNumber(e.target.value.replace(/\D/g, ''))}
                    placeholder="Valid SA bank account number"
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white font-mono tabular-nums"
                  />
                </div>
              </>
            )}

            <div>
              <label className="block font-semibold text-neutral-700 mb-1">
                Billing Receipt Email
              </label>
              <input
                type="email"
                required
                value={billingEmail}
                onChange={(e) => setBillingEmail(e.target.value)}
                placeholder="accounts@company.co.za"
                className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white"
              />
            </div>

            <div>
              <label className="block font-semibold text-neutral-700 mb-1">
                Renewal Day (1–28)
              </label>
              <input
                type="number"
                min={1}
                max={28}
                required
                value={billingDay}
                onChange={(e) => setBillingDay(e.target.value)}
                className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white tabular-nums"
              />
            </div>

            {(!hasLiveGateway || checkoutMode === 'MANUAL_EFT') && (
              <div>
                <label className="block font-semibold text-neutral-700 mb-1">
                  Bank EFT Proof Reference (Optional, 6–36 chars)
                </label>
                <input
                  type="text"
                  maxLength={36}
                  value={initialEftProof}
                  onChange={(e) => setInitialEftProof(e.target.value.toUpperCase())}
                  placeholder="Optional e.g. FNB-EFT-893204"
                  className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white font-mono"
                />
              </div>
            )}
          </div>

          {/* Mandatory South African T&Cs, POPIA & Debit Mandate Checkboxes */}
          <div className="p-3 rounded-md bg-neutral-50 border border-neutral-200 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-[#222528] inline-flex items-center gap-1.5">
                <Scale className="w-3.5 h-3.5 text-[#4CAF50]" />
                <span>South African Terms, POPIA &amp; Payment Authorisation</span>
              </span>
              <button
                type="button"
                onClick={() => setTermsModalOpen(true)}
                className="text-[11px] font-semibold text-[#2E7D32] hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                <FileText className="w-3 h-3" />
                <span>Read Agreement ({SA_LEGAL_TERMS_VERSION})</span>
              </button>
            </div>

            <label className="flex items-start gap-2 text-[11px] text-neutral-700 cursor-pointer">
              <input
                type="checkbox"
                checked={acceptTermsAndPopia}
                onChange={(e) => setAcceptTermsAndPopia(e.target.checked)}
                className="mt-0.5 shrink-0"
              />
              <span>
                I accept the{' '}
                <button
                  type="button"
                  onClick={() => setTermsModalOpen(true)}
                  className="font-semibold text-[#2E7D32] underline cursor-pointer"
                >
                  South African Terms &amp; Conditions and POPIA Privacy Notice
                </button>{' '}
                (POPIA Act 4 of 2013, ECTA, CPA &amp; OHSA).
              </span>
            </label>

            <label className="flex items-start gap-2 text-[11px] text-neutral-700 cursor-pointer">
              <input
                type="checkbox"
                checked={acceptDebitOrderMandate}
                onChange={(e) => setAcceptDebitOrderMandate(e.target.checked)}
                className="mt-0.5 shrink-0"
              />
              <span>
                I confirm FICA authorised signatory authority and authorise payment verification of{' '}
                <strong>
                  {selectedPlan.currency}
                  {selectedDueAmount.toLocaleString()}
                </strong>{' '}
                ({billingInterval}) for {selectedPlan.name} before portal access is unlocked.
              </span>
            </label>

            <label className="flex items-center gap-2 text-[11px] text-neutral-700 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={autoRenewEnabled}
                onChange={(e) => setAutoRenewEnabled(e.target.checked)}
              />
              <span>
                Keep automated {billingInterval === 'ANNUAL' ? 'annual' : 'monthly'} renewal active on day{' '}
                {billingDay || '1'}
              </span>
            </label>
          </div>

          <div className="pt-2 border-t border-neutral-200 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setStep(2)}
              className="py-2 px-3 rounded-md border border-neutral-300 bg-white text-neutral-700 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Change Package</span>
            </button>
            <button
              type="submit"
              disabled={submitting || !acceptTermsAndPopia || !acceptDebitOrderMandate}
              className="py-2 px-4 rounded-md bg-[#4CAF50] hover:bg-[#43A047] text-white font-semibold inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {checkoutMode === 'ONLINE_GATEWAY' && hasLiveGateway ? (
                <CreditCard className="w-4 h-4" />
              ) : (
                <Landmark className="w-4 h-4" />
              )}
              <span>
                {submitting
                  ? 'Initiating Verification...'
                  : hasLiveGateway && checkoutMode === 'ONLINE_GATEWAY'
                  ? `Proceed to PayFast Checkout (${selectedPlan.currency}${selectedDueAmount.toLocaleString()})`
                  : `Subscribe & Sign In Now (${selectedPlan.currency}${selectedDueAmount.toLocaleString()})`}
              </span>
            </button>
          </div>
        </form>
      )}

      {/* STEP 4: Pending Verification OR Verified Activated Credentials */}
      {step === 4 && receipt && (
        <div className="space-y-4 text-xs">
          {step4Notice && (
            <div className="px-3 py-2.5 rounded-md bg-blue-50 border border-blue-200 text-xs text-blue-900">
              {step4Notice}
            </div>
          )}

          {isPaidActivated ? (
            <>
              <div className="rounded-lg bg-[#222528] text-white p-4 sm:p-5 border border-[#4CAF50]/40 shadow-sm space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <BrandLogo size="lg" className="shadow-md" />
                    <div className="min-w-0">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-[#81C784]">
                        THOR_ISO ESH Compliance · Payment Verified
                      </div>
                      <h2 className="font-display text-base sm:text-lg font-bold text-white leading-snug">
                        Welcome aboard, {receipt.user.name}
                      </h2>
                      <p className="text-[11px] text-neutral-300 truncate">
                        {receipt.company.name} · {receipt.plan.name} ({receipt.plan.siteRangeLabel})
                      </p>
                    </div>
                  </div>
                  <span className="self-start sm:self-center inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#4CAF50]/20 border border-[#4CAF50]/50 text-[#81C784] text-[11px] font-semibold shrink-0">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Subscription Active</span>
                  </span>
                </div>
                <p className="pt-3 border-t border-white/10 text-xs text-neutral-200 leading-relaxed">
                  Payment has been verified for <strong className="text-white">{receipt.company.name}</strong> and settled in the Cloud SQL ledger. Your 122-point Construction Regulations 2014 SHE File workspace and login credentials are now active.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-3.5 rounded-md border border-neutral-200 bg-neutral-50 space-y-1.5">
                  <div className="font-semibold text-[#222528] flex items-center gap-1.5">
                    <UserCheck className="w-4 h-4 text-[#4CAF50]" />
                    <span>Your Login Credentials</span>
                  </div>
                  <div className="text-neutral-600">
                    Sign-In Email: <strong className="text-[#222528]">{receipt.user.email}</strong>
                  </div>
                  <div className="text-neutral-600">
                    Portal Role:{' '}
                    <strong className="text-[#222528]">
                      {receipt.user.role === 'CONTRACTOR'
                        ? 'Registered User (Contractor Pro)'
                        : 'Company Administrator'}
                    </strong>
                  </div>
                  <div className="text-neutral-600">
                    Active Plan:{' '}
                    <strong className="text-[#2E7D32]">
                      {receipt.plan.name} · {receipt.billingInterval}
                    </strong>
                  </div>
                </div>

                <div className="p-3.5 rounded-md border border-neutral-200 bg-neutral-50 space-y-1.5">
                  <div className="font-semibold text-[#222528] flex items-center gap-1.5">
                    <Receipt className="w-4 h-4 text-[#4CAF50]" />
                    <span>Verified Tax Invoice &amp; Receipt</span>
                  </div>
                  <div className="text-neutral-600 tabular-nums">
                    Tax Invoice:{' '}
                    <strong className="font-mono text-[#222528]">
                      {receipt.invoice?.invoiceNumber || receipt.transaction.invoiceNumber}
                    </strong>
                  </div>
                  <div className="text-neutral-600 tabular-nums">
                    Amount Paid (VAT Incl.):{' '}
                    <strong className="text-[#2E7D32]">
                      {receipt.transaction.currency}
                      {receipt.transaction.amount.toLocaleString()} (PAID)
                    </strong>
                  </div>
                  {receipt.billingProfile?.nextBillingDate && (
                    <div className="text-neutral-600 tabular-nums">
                      Next Billing Date:{' '}
                      <strong className="text-[#222528]">
                        {receipt.billingProfile.nextBillingDate}
                      </strong>
                    </div>
                  )}
                </div>
              </div>

              <div className="pt-2 border-t border-neutral-200 flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setAuthToken(null);
                    onSwitchToSignIn(receipt.user.email);
                  }}
                  className="py-2 px-3.5 rounded-md border border-neutral-300 bg-white text-neutral-700 font-semibold cursor-pointer hover:bg-neutral-50"
                >
                  Sign In Manually with New Credentials
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!receipt.token) return;
                    setAuthToken(receipt.token);
                    onEnterPortal(receipt.user);
                  }}
                  className="py-2 px-4 rounded-md bg-[#4CAF50] hover:bg-[#43A047] text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <span>
                    {receipt.user.role === 'CONTRACTOR'
                      ? 'Enter Registered User Portal Now'
                      : 'Enter Administrator Portal Now'}
                  </span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </>
          ) : (
            <>
              {/* LOCKED PENDING VERIFICATION STATE */}
              <div className="rounded-lg bg-amber-50 border border-amber-300 p-4 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <Clock className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                    <div>
                      <div className="text-[11px] font-bold uppercase tracking-wider text-amber-800">
                        Portal Locked · Awaiting Confirmed Settlement
                      </div>
                      <h2 className="text-base font-bold text-[#222528] mt-0.5">
                        Complete Payment to Unlock {receipt.company.name}
                      </h2>
                      <p className="text-[11px] text-amber-900 mt-1 leading-relaxed">
                        Your account (<span className="font-semibold">{receipt.user.email}</span>) is stored in{' '}
                        <strong>PENDING_PAYMENT</strong> status. Access unlocks strictly upon verified PayFast ITN webhook or Master Owner EFT confirmation.
                      </p>
                    </div>
                  </div>
                  <span className="px-2.5 py-1 rounded bg-amber-200 text-amber-900 text-[10px] font-bold shrink-0">
                    {receipt.transaction.status}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-amber-200 text-[11px]">
                  <div className="p-2.5 rounded bg-white border border-amber-200">
                    <div className="text-neutral-500">Unique Payment Reference</div>
                    <div className="font-mono font-bold text-sm text-[#222528] mt-0.5">
                      {receipt.paymentReference || receipt.transaction.paymentReference}
                    </div>
                  </div>
                  <div className="p-2.5 rounded bg-white border border-amber-200">
                    <div className="text-neutral-500">Exact Amount Required</div>
                    <div className="font-bold text-sm text-[#2E7D32] mt-0.5 tabular-nums">
                      {receipt.transaction.currency}
                      {receipt.transaction.amount.toLocaleString()} ({receipt.plan.name})
                    </div>
                  </div>
                  <div className="p-2.5 rounded bg-white border border-amber-200">
                    <div className="text-neutral-500">Tax Invoice Ref</div>
                    <div className="font-mono font-semibold text-[#222528] mt-0.5">
                      {receipt.invoice?.invoiceNumber || receipt.transaction.invoiceNumber}
                    </div>
                  </div>
                </div>
              </div>

              {receipt.checkoutUrl && (
                <div className="p-3.5 rounded-md border border-[#4CAF50] bg-green-50/60 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="font-semibold text-[#222528]">
                      Complete PayFast Hosted Checkout
                    </div>
                    <div className="text-[11px] text-neutral-600">
                      Complete 3D-Secure Card, Instant EFT, or PayShap payment — activation follows ITN webhook confirmation.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => receipt.checkoutUrl && window.location.assign(receipt.checkoutUrl)}
                    className="py-2 px-4 rounded-md bg-[#4CAF50] hover:bg-[#43A047] text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <span>Pay Now via PayFast</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <div className="p-3.5 rounded-md border border-neutral-200 bg-neutral-50 space-y-2.5">
                <div className="font-semibold text-[#222528] flex items-center gap-1.5">
                  <Landmark className="w-4 h-4 text-[#4CAF50]" />
                  <span>Bank EFT Deposit &amp; Reference Verification</span>
                </div>
                {receipt.masterSettlementBank ? (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] p-2.5 rounded bg-white border border-neutral-200">
                    <div>
                      <span className="text-neutral-500 block">Bank</span>
                      <strong className="text-[#222528]">{receipt.masterSettlementBank.bankName}</strong>
                    </div>
                    <div>
                      <span className="text-neutral-500 block">Account Holder</span>
                      <strong className="text-[#222528]">{receipt.masterSettlementBank.accountHolderName}</strong>
                    </div>
                    <div>
                      <span className="text-neutral-500 block">Branch Code</span>
                      <strong className="font-mono text-[#222528]">{receipt.masterSettlementBank.branchCode}</strong>
                    </div>
                    <div>
                      <span className="text-neutral-500 block">Account (Masked)</span>
                      <strong className="font-mono text-[#222528]">{receipt.masterSettlementBank.accountNumberMasked}</strong>
                    </div>
                  </div>
                ) : (
                  <p className="text-[11px] text-neutral-600">
                    Transfer <strong>{receipt.transaction.currency}{receipt.transaction.amount.toLocaleString()}</strong> using beneficiary reference{' '}
                    <strong className="font-mono text-[#222528]">
                      {receipt.paymentReference || receipt.transaction.paymentReference}
                    </strong>{' '}
                    and submit your bank EFT proof reference below.
                  </p>
                )}

                {receipt.transaction.eftProofReference && (
                  <div className="px-2.5 py-1.5 rounded bg-blue-50 border border-blue-200 text-[11px] text-blue-900">
                    Submitted EFT Proof Reference:{' '}
                    <strong className="font-mono">{receipt.transaction.eftProofReference}</strong> — awaiting Master Owner confirmation.
                  </div>
                )}

                <form onSubmit={handleSubmitEftProof} className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    required
                    maxLength={36}
                    value={eftProofInput}
                    onChange={(e) => setEftProofInput(e.target.value.toUpperCase())}
                    placeholder="Update Bank EFT Proof Reference (6–36 chars)"
                    className="flex-1 min-w-[210px] px-3 py-2 border border-neutral-300 rounded bg-white font-mono"
                  />
                  <button
                    type="submit"
                    disabled={eftSubmitting}
                    className="py-2 px-3.5 rounded bg-[#222528] hover:bg-[#2E3338] text-white font-semibold cursor-pointer disabled:opacity-60"
                  >
                    {eftSubmitting ? 'Submitting...' : 'Submit EFT Reference'}
                  </button>
                </form>
              </div>

              <div className="pt-2 border-t border-neutral-200 flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setAuthToken(null);
                    onSwitchToSignIn(receipt.user.email);
                  }}
                  className="py-2 px-3.5 rounded-md border border-neutral-300 bg-white text-neutral-700 font-semibold cursor-pointer hover:bg-neutral-50"
                >
                  Return to Sign In
                </button>
                <button
                  type="button"
                  disabled={checkingPayment}
                  onClick={() => void handleCheckPaymentStatus()}
                  className="py-2 px-4 rounded-md bg-[#4CAF50] hover:bg-[#43A047] text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${checkingPayment ? 'animate-spin' : ''}`} />
                  <span>{checkingPayment ? 'Checking Verification...' : 'Check Payment Confirmation'}</span>
                </button>
              </div>
            </>
          )}
        </div>
      )}

      <LegalTermsModal
        open={termsModalOpen}
        onClose={() => setTermsModalOpen(false)}
        companyName={companyName}
        onAcceptAll={() => {
          setAcceptTermsAndPopia(true);
          setAcceptDebitOrderMandate(true);
        }}
      />
    </div>
  );
};
