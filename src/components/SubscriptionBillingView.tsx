import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  CreditCard,
  Layers,
  ShieldCheck,
  Smartphone,
  Sparkles,
  AlertTriangle,
  CalendarClock,
  Receipt,
  Zap,
  Power,
  Landmark,
  FileText,
  Scale,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  detectCardNetwork,
  isValidLuhn,
  validateCardExpiry,
  validateCvv,
} from '../lib/cardValidation';
import { PWAInstallButton } from './PWAInstallButton';
import { MobileAppQrCard } from './MobileAppQrCard';
import { LegalTermsModal } from './LegalTermsModal';
import {
  SA_BANK_PRESETS,
  SA_LEGAL_TERMS_VERSION,
} from '../data/southAfricaLegalTerms';
import type {
  BankAccountType,
  BillingTransaction,
  Company,
  PaymentMandateType,
  SubscriberBillingProfile,
  SubscriptionPlanId,
  SubscriptionPlanInfo,
  UserAccount,
} from '../types/she';

interface SubscriptionBillingViewProps {
  user: UserAccount;
  onDataChanged: () => void;
  liveRevision?: number;
}

interface SubscriptionResponse {
  company: Company | null;
  plan: SubscriptionPlanInfo;
  activeSiteCount: number;
  totalSiteCount: number;
  plans: SubscriptionPlanInfo[];
  billingProfile?: SubscriberBillingProfile | null;
  invoices?: BillingTransaction[];
}

export const SubscriptionBillingView: React.FC<SubscriptionBillingViewProps> = ({
  user,
  onDataChanged,
  liveRevision = 0,
}) => {
  const [data, setData] = useState<SubscriptionResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [upgradingId, setUpgradingId] = useState<SubscriptionPlanId | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  // Auto-Billing Subscriber Bank Account & Mandate State
  const [showMandateForm, setShowMandateForm] = useState(false);
  const [mandateSaving, setMandateSaving] = useState(false);
  const [payingNow, setPayingNow] = useState(false);
  const [methodType, setMethodType] = useState<PaymentMandateType>('DEBIT_ORDER');
  const [holderName, setHolderName] = useState('');
  const [bankPreset, setBankPreset] = useState(SA_BANK_PRESETS[0].name);
  const [customBankName, setCustomBankName] = useState('');
  const [branchCode, setBranchCode] = useState(SA_BANK_PRESETS[0].branchCode);
  const [accountType, setAccountType] = useState<BankAccountType>('BUSINESS_CURRENT');
  const [accountNumber, setAccountNumber] = useState('');
  const [cardNumber, setCardNumber] = useState('');
  const [cvv, setCvv] = useState('');
  const [last4, setLast4] = useState('');
  const [expiryMonth, setExpiryMonth] = useState('12');
  const [expiryYear, setExpiryYear] = useState('2028');
  const [billingEmail, setBillingEmail] = useState(user.email || '');
  const [billingDay, setBillingDay] = useState('1');
  const [autoRenewEnabled, setAutoRenewEnabled] = useState(true);

  // South African Terms & Conditions + POPIA + Debit Order Authority consent
  const [acceptTermsAndPopia, setAcceptTermsAndPopia] = useState(false);
  const [acceptDebitOrderMandate, setAcceptDebitOrderMandate] = useState(false);
  const [termsModalOpen, setTermsModalOpen] = useState(false);
  const [confirmCancelSub, setConfirmCancelSub] = useState(false);
  const [cancelingSub, setCancelingSub] = useState(false);

  async function loadSubscription(silent = false) {
    if (!silent) {
      setLoading(true);
      setError('');
    }
    try {
      const res = await apiFetch<SubscriptionResponse>('/api/subscription');
      setData(res);
      if (res.billingProfile) {
        const bp = res.billingProfile;
        setMethodType(bp.paymentMethodType || 'DEBIT_ORDER');
        setHolderName(bp.holderName);
        const matchedBank = SA_BANK_PRESETS.find(
          (b) => b.name.toLowerCase() === (bp.bankName || bp.brandOrBank || '').toLowerCase()
        );
        if (matchedBank) {
          setBankPreset(matchedBank.name);
          setCustomBankName('');
          setBranchCode(bp.branchCode || matchedBank.branchCode);
        } else if (bp.bankName || bp.brandOrBank) {
          setBankPreset('OTHER');
          setCustomBankName(bp.bankName || bp.brandOrBank);
          setBranchCode(bp.branchCode || '');
        }
        if (bp.accountType) setAccountType(bp.accountType);
        setLast4(bp.last4);
        setAccountNumber('');
        setCardNumber('');
        setCvv('');
        if (bp.expiryMonth) setExpiryMonth(bp.expiryMonth);
        if (bp.expiryYear) setExpiryYear(bp.expiryYear);
        setBillingEmail(bp.billingEmail);
        setBillingDay(String(bp.billingDayOfMonth));
        setAutoRenewEnabled(bp.autoBillingEnabled);
        if (bp.legalConsent) {
          setAcceptTermsAndPopia(Boolean(bp.legalConsent.termsAccepted && bp.legalConsent.popiaAccepted));
          setAcceptDebitOrderMandate(Boolean(bp.legalConsent.debitOrderMandateAccepted));
        }
      }
    } catch (err) {
      if (!silent) {
        setError(err instanceof Error ? err.message : 'Unable to load subscription details');
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    void loadSubscription(Boolean(data));
  }, [user.companyId, liveRevision]);

  async function handleSaveMandate(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setNotice('');

    if (!acceptTermsAndPopia || !acceptDebitOrderMandate) {
      setError(
        'Please accept both the South African Terms & Conditions (including POPIA Notice) and the Automated Debit Order Authority before saving your bank account.'
      );
      return;
    }

    const cleanCardDigits = cardNumber.replace(/\D/g, '');
    const hasExistingCard = Boolean(
      data?.billingProfile?.paymentMethodType === 'CARD' &&
        /^\d{4}$/.test(data?.billingProfile?.last4 || '')
    );

    const resolvedBankName =
      methodType === 'CARD'
        ? customBankName.trim() ||
          (cleanCardDigits.length >= 6 ? detectCardNetwork(cleanCardDigits) : 'Visa Business')
        : bankPreset === 'OTHER'
        ? customBankName.trim()
        : bankPreset;

    if (methodType === 'CARD') {
      if (cleanCardDigits.length > 0) {
        if (!isValidLuhn(cleanCardDigits)) {
          setError('Enter a valid 13–19 digit corporate card number (failed Luhn verification).');
          return;
        }
      } else if (!hasExistingCard) {
        setError('Enter a valid full 13–19 digit corporate card number to verify and register your card.');
        return;
      }

      const expCheck = validateCardExpiry(expiryMonth, expiryYear);
      if (!expCheck.valid) {
        setError(expCheck.reason || 'Valid card expiry month and year are required.');
        return;
      }

      const cvvCheck = validateCvv(
        cvv,
        cleanCardDigits || data?.billingProfile?.cardNetwork || resolvedBankName
      );
      if (!cvvCheck.valid) {
        setError(
          cvvCheck.reason || 'Enter your 3–4 digit CVV/CVC security code for card verification.'
        );
        return;
      }
    }

    setMandateSaving(true);
    try {
      const cleanAcc = accountNumber.replace(/\D/g, '');
      const cleanLast4 =
        methodType === 'CARD'
          ? (cleanCardDigits || last4).replace(/\D/g, '').slice(-4)
          : (cleanAcc || last4).replace(/\D/g, '').slice(-4);
      const res = await apiFetch<{ billingProfile: SubscriberBillingProfile }>(
        '/api/subscription/payment-method',
        {
          method: 'POST',
          body: JSON.stringify({
            paymentMethodType: methodType,
            holderName: holderName.trim(),
            bankName: resolvedBankName,
            brandOrBank: resolvedBankName,
            branchCode: methodType === 'CARD' ? '' : branchCode.trim(),
            accountType: methodType === 'CARD' ? 'BUSINESS_CURRENT' : accountType,
            accountNumber: methodType === 'CARD' ? '' : cleanAcc,
            cardNumber: methodType === 'CARD' ? cleanCardDigits : '',
            cvv: methodType === 'CARD' ? cvv.trim() : '',
            last4: cleanLast4,
            expiryMonth: methodType === 'CARD' ? expiryMonth : '',
            expiryYear: methodType === 'CARD' ? expiryYear : '',
            billingEmail: billingEmail.trim(),
            billingDayOfMonth: Number(billingDay || 1),
            autoBillingEnabled: autoRenewEnabled,
            acceptTermsAndPopia,
            acceptDebitOrderMandate,
          }),
        }
      );
      setAccountNumber('');
      setCardNumber('');
      setCvv('');
      setShowMandateForm(false);
      setNotice(
        `Registered & verified subscriber billing method (${res.billingProfile.bankName || res.billingProfile.brandOrBank} ${res.billingProfile.accountNumberMasked || `•••• ${res.billingProfile.last4}`}) with ${SA_LEGAL_TERMS_VERSION} mandate consent. Next scheduled debit: ${res.billingProfile.nextBillingDate}.`
      );
      await loadSubscription(true);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save subscriber bank account mandate');
    } finally {
      setMandateSaving(false);
    }
  }

  async function handleToggleAutoRenew() {
    if (!data?.billingProfile) return;
    setError('');
    setNotice('');
    setMandateSaving(true);
    try {
      const nextState = !data.billingProfile.autoBillingEnabled;
      await apiFetch('/api/subscription/billing/toggle', {
        method: 'PATCH',
        body: JSON.stringify({ autoBillingEnabled: nextState }),
      });
      setNotice(
        nextState
          ? 'Automated monthly billing resumed.'
          : 'Automated monthly billing paused.'
      );
      await loadSubscription(true);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update auto-billing setting');
    } finally {
      setMandateSaving(false);
    }
  }

  async function handlePayNow() {
    setError('');
    setNotice('');
    setPayingNow(true);
    try {
      const res = await apiFetch<{
        transaction: BillingTransaction;
        payout: { status: string; destinationBankName: string; destinationAccountMasked: string };
      }>('/api/subscription/pay-now', {
        method: 'POST',
      });
      setNotice(
        `Payment processed (${res.transaction.invoiceNumber} · ${res.transaction.currency}${res.transaction.amount.toLocaleString()}). Automated settlement queued/transferred.`
      );
      await loadSubscription(true);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payment processing failed');
    } finally {
      setPayingNow(false);
    }
  }

  async function handleCancelSubscription() {
    setError('');
    setNotice('');
    setCancelingSub(true);
    try {
      await apiFetch('/api/subscription/cancel', {
        method: 'POST',
        body: JSON.stringify({
          reason:
            'Subscription canceled by Company Admin due to non-payment / ending auto-renewal.',
        }),
      });
      setConfirmCancelSub(false);
      setNotice(
        'Subscription canceled. Your company and all user accounts have been automatically suspended and remain permanently stored until reactivated or deleted by the Master Owner.'
      );
      await loadSubscription(true);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to cancel subscription');
    } finally {
      setCancelingSub(false);
    }
  }

  async function handleSelectPlan(planId: SubscriptionPlanId, startFreeTrial = false) {
    setError('');
    setNotice('');
    setUpgradingId(planId);
    try {
      const res = await apiFetch<{
        company: Company;
        plan: SubscriptionPlanInfo;
        activeSiteCount: number;
      }>('/api/subscription/upgrade', {
        method: 'POST',
        body: JSON.stringify({ planId, startFreeTrial }),
      });
      setNotice(
        res.company.billingStatus === 'TRIAL'
          ? `Started 14-Day Free Trial on ${res.plan.name} (${res.plan.siteRangeLabel}) — free until ${res.company.trialEndsAt}.`
          : `Subscribed to ${res.plan.name} (${res.plan.siteRangeLabel} · R${res.plan.monthlyPrice}/month).`
      );
      await loadSubscription();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Package change failed');
    } finally {
      setUpgradingId(null);
    }
  }

  if (loading && !data) {
    return (
      <div className="p-4 sm:p-6 text-xs text-neutral-500">
        Loading commercial subscription packages...
      </div>
    );
  }

  const currentPlan = data?.plan;
  const company = data?.company;
  const activeSites = data?.activeSiteCount ?? 0;
  const maxSites = currentPlan?.maxSites ?? null;
  const usagePercent =
    maxSites && maxSites > 0 ? Math.min(100, Math.round((activeSites / maxSites) * 100)) : 20;
  const isTrial = company?.billingStatus === 'TRIAL';
  const todayStr = new Date().toISOString().slice(0, 10);
  const trialExpired = Boolean(isTrial && company?.trialEndsAt && company.trialEndsAt < todayStr);
  const trialDaysLeft =
    isTrial && company?.trialEndsAt
      ? Math.max(
          0,
          Math.ceil(
            (new Date(company.trialEndsAt + 'T00:00:00Z').getTime() -
              new Date(todayStr + 'T00:00:00Z').getTime()) /
              86400000
          )
        )
      : 0;
  const canStartFreeTrial = !company?.trialUsed && !isTrial;

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-[1250px]">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-lg font-semibold text-[#222528]">
            Commercial Packages &amp; Mobile Distribution
          </h1>
          <p className="text-xs text-neutral-500 mt-0.5">
            Manage site capacity for {company?.name || user.companyName} and install the mobile app.
          </p>
        </div>
        <PWAInstallButton variant="card" />
      </div>

      {error && (
        <div className="p-3 rounded-md bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="p-3 rounded-md bg-green-50 border border-green-200 text-xs text-green-800 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Current Subscription Usage */}
      {currentPlan && (
        <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs p-5">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#2E7D32]">
                  <CreditCard className="w-3.5 h-3.5" />
                  <span>{isTrial ? 'Free 14-Day Trial' : 'Active Monthly Plan'}</span>
                </div>
                {company?.permanentResidence && (
                  <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-bold">
                    PERMANENT RESIDENCE PROTECTED
                  </span>
                )}
                {isTrial && (
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                      trialExpired
                        ? 'bg-red-100 text-red-800'
                        : 'bg-blue-100 text-blue-800'
                    }`}
                  >
                    {trialExpired
                      ? `TRIAL EXPIRED (${company?.trialEndsAt})`
                      : `${trialDaysLeft} DAY(S) LEFT · Ends ${company?.trialEndsAt}`}
                  </span>
                )}
              </div>
              <div className="text-xl font-bold text-[#222528]">
                {currentPlan.name}{' '}
                <span className="text-sm font-semibold text-neutral-500 tabular-nums">
                  ({currentPlan.siteRangeLabel} · R{currentPlan.monthlyPrice.toLocaleString()}/month)
                </span>
              </div>
              <p className="text-xs text-neutral-600">{currentPlan.description}</p>
              <p className="text-[11px] text-neutral-500 pt-1">
                Paid registered accounts &amp; users hold permanent residence on THOR_ISO until removed by the Master Owner, and automatically suspend if canceled due to non-payment.
              </p>
            </div>

            <div className="min-w-[230px] bg-neutral-50 border border-neutral-200 rounded-md p-3.5">
              <div className="flex items-center justify-between text-xs font-semibold text-[#222528] mb-1.5">
                <span className="inline-flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-[#4CAF50]" />
                  Active Site Capacity
                </span>
                <span className="tabular-nums">
                  {activeSites} / {maxSites === null ? 'Unlimited' : maxSites}
                </span>
              </div>
              <div className="h-2 w-full rounded bg-neutral-200 overflow-hidden">
                <div
                  className={`h-full transition-all ${
                    maxSites !== null && activeSites >= maxSites
                      ? 'bg-red-500'
                      : 'bg-[#4CAF50]'
                  }`}
                  style={{ width: `${usagePercent}%` }}
                />
              </div>
              <div className="text-[11px] text-neutral-500 mt-1.5 tabular-nums">
                {maxSites === null
                  ? 'No site limit on Unlimited Package'
                  : maxSites - activeSites > 0
                  ? `${maxSites - activeSites} site slot(s) remaining`
                  : 'Site limit reached — upgrade plan to add more sites'}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 3 Commercial Package Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {(data?.plans || []).map((pkg) => {
          const isCurrent = currentPlan?.id === pkg.id;
          const isStandard = pkg.id === 'STANDARD';
          return (
            <div
              key={pkg.id}
              className={`bg-white rounded-md border shadow-xs p-5 flex flex-col justify-between transition-all ${
                isCurrent
                  ? 'border-[#4CAF50] ring-1 ring-[#4CAF50]'
                  : isStandard
                  ? 'border-neutral-300'
                  : 'border-[#E5E7EB]'
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-display text-base font-bold text-[#222528]">{pkg.name}</h2>
                  {isCurrent && (
                    <span className="px-2 py-0.5 rounded bg-green-100 text-green-800 text-[10px] font-bold">
                      CURRENT PLAN
                    </span>
                  )}
                </div>

                <div className="mt-2 flex items-baseline gap-1">
                  <span className="text-2xl font-bold text-[#222528] tabular-nums">
                    R{pkg.monthlyPrice.toLocaleString()}
                  </span>
                  <span className="text-xs text-neutral-500">/ month</span>
                </div>
                <div className="text-xs font-semibold text-[#2E7D32] mt-1 tabular-nums">
                  Manages {pkg.siteRangeLabel}
                </div>

                <p className="text-xs text-neutral-600 mt-2.5 leading-relaxed">
                  {pkg.description}
                </p>

                <ul className="mt-4 space-y-2 text-xs text-neutral-700">
                  {pkg.features.map((feat) => (
                    <li key={feat} className="flex items-start gap-2">
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#4CAF50] shrink-0 mt-0.5" />
                      <span>{feat}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="mt-5 pt-3 border-t border-neutral-100 space-y-2">
                {canStartFreeTrial && user.role !== 'CONTRACTOR' && (
                  <button
                    type="button"
                    disabled={upgradingId === pkg.id}
                    onClick={() => void handleSelectPlan(pkg.id, true)}
                    className="w-full py-2 px-3 rounded border border-[#4CAF50] text-[#2E7D32] hover:bg-green-50 text-xs font-semibold transition-colors cursor-pointer"
                  >
                    Start 14-Day Free Trial (R0)
                  </button>
                )}
                <button
                  type="button"
                  disabled={
                    (isCurrent && !isTrial) || upgradingId === pkg.id || user.role === 'CONTRACTOR'
                  }
                  onClick={() => void handleSelectPlan(pkg.id, false)}
                  className={`w-full py-2 px-3 rounded text-xs font-semibold transition-colors cursor-pointer disabled:cursor-default ${
                    isCurrent && !isTrial
                      ? 'bg-neutral-100 text-neutral-500'
                      : 'bg-[#4CAF50] hover:bg-[#43A047] text-white'
                  }`}
                >
                  {isCurrent && !isTrial
                    ? 'Active Subscription'
                    : isCurrent && isTrial
                    ? 'Activate Paid Monthly Plan'
                    : upgradingId === pkg.id
                    ? 'Updating Plan...'
                    : `Select ${pkg.name}`}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Automated Monthly Billing & Subscriber Bank Account Mandate */}
      {user.role !== 'CONTRACTOR' && (
        <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs p-5 space-y-4 text-xs">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 pb-3 border-b border-neutral-200">
            <div>
              <h2 className="text-sm font-semibold text-[#222528] flex items-center gap-2">
                <Landmark className="w-4 h-4 text-[#4CAF50]" />
                <span>Subscriber Bank Account &amp; Automated Billing Mandate (RSA)</span>
              </h2>
              <p className="text-[11px] text-neutral-500 mt-0.5">
                Register your company&apos;s South African bank account for automated monthly DebiCheck / EFT collection into the platform settlement account. Account numbers are encrypted (AES-256-GCM) and governed by our SA Terms &amp; POPIA Notice.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setTermsModalOpen(true)}
                className="px-3 py-1.5 rounded border border-neutral-300 hover:border-[#4CAF50] text-[#222528] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Scale className="w-3.5 h-3.5 text-[#4CAF50]" />
                <span>SA Terms &amp; POPIA</span>
              </button>
              {data?.billingProfile && (
                <>
                  <button
                    type="button"
                    disabled={mandateSaving}
                    onClick={() => void handleToggleAutoRenew()}
                    className={`px-3 py-1.5 rounded border font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 ${
                      data.billingProfile.autoBillingEnabled
                        ? 'border-amber-300 text-amber-800 hover:bg-amber-50'
                        : 'border-green-300 text-green-800 hover:bg-green-50'
                    }`}
                  >
                    <Power className="w-3.5 h-3.5" />
                    <span>
                      {data.billingProfile.autoBillingEnabled ? 'Pause Auto-Billing' : 'Resume Auto-Billing'}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={payingNow}
                    onClick={() => void handlePayNow()}
                    className="px-3 py-1.5 rounded bg-[#4CAF50] hover:bg-[#43A047] text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    <Zap className="w-3.5 h-3.5" />
                    <span>
                      {payingNow
                        ? 'Processing...'
                        : `Pay / Renew Now (R${currentPlan?.monthlyPrice.toLocaleString() ?? 0})`}
                    </span>
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setShowMandateForm((v) => !v)}
                className="px-3 py-1.5 rounded border border-neutral-300 hover:border-[#4CAF50] text-[#222528] font-semibold cursor-pointer"
              >
                {data?.billingProfile ? (showMandateForm ? 'Close Form' : 'Update Bank Mandate') : 'Register Bank Account'}
              </button>
            </div>
          </div>

          {data?.billingProfile ? (
            <div className="space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 bg-neutral-50 border border-neutral-200 rounded-md p-3.5">
                <div>
                  <div className="text-[11px] text-neutral-500">Registered Billing Account</div>
                  <div className="font-semibold text-[#222528] mt-0.5 tabular-nums">
                    {data.billingProfile.bankName || data.billingProfile.brandOrBank} ·{' '}
                    {data.billingProfile.accountNumberMasked || `•••• ${data.billingProfile.last4}`}
                  </div>
                  <div className="text-[10px] text-neutral-500">
                    {data.billingProfile.holderName}
                    {data.billingProfile.branchCode ? ` · Branch ${data.billingProfile.branchCode}` : ''}
                    {data.billingProfile.paymentMethodType === 'CARD' && data.billingProfile.expiryMonth
                      ? ` · Exp ${data.billingProfile.expiryMonth}/${data.billingProfile.expiryYear}`
                      : data.billingProfile.accountType
                      ? ` · ${data.billingProfile.accountType.replace('_', ' ')}`
                      : ''}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1">
                    {data.billingProfile.paymentMethodType === 'CARD' ? (
                      <span
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold ${
                          data.billingProfile.cardVerified
                            ? 'bg-green-100 text-green-800'
                            : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        <ShieldCheck className="w-3 h-3" />
                        <span>
                          {data.billingProfile.cardVerified
                            ? `CVV & LUHN VERIFIED${data.billingProfile.cardVerificationRef ? ` (${data.billingProfile.cardVerificationRef})` : ''}`
                            : 'CARD RE-VERIFICATION REQUIRED'}
                        </span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-green-100 text-green-800">
                        <ShieldCheck className="w-3 h-3" />
                        <span>AES-256-GCM &amp; DEBICHECK VERIFIED</span>
                      </span>
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-neutral-500">Auto-Billing &amp; Mandate Ref</div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold ${
                        data.billingProfile.autoBillingEnabled
                          ? 'bg-green-100 text-green-800'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {data.billingProfile.autoBillingEnabled ? 'AUTO-DEBIT ACTIVE' : 'PAUSED'}
                    </span>
                    <span className="font-mono text-[10px] text-neutral-600">
                      {data.billingProfile.mandateReference}
                    </span>
                  </div>
                  <div className="text-[10px] text-neutral-500 mt-0.5 tabular-nums">
                    Debits on day {data.billingProfile.billingDayOfMonth} monthly
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-neutral-500">Next Scheduled Debit</div>
                  <div className="font-semibold text-[#222528] mt-0.5 tabular-nums">
                    {data.billingProfile.nextBillingDate}
                  </div>
                  <div className="text-[10px] text-neutral-500">
                    Amount: R{currentPlan?.monthlyPrice.toLocaleString() ?? 0}/mo
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-neutral-500">Receipts &amp; Billing Contact</div>
                  <div className="font-semibold text-[#222528] mt-0.5 truncate">
                    {data.billingProfile.billingEmail}
                  </div>
                  <div className="text-[10px] text-neutral-500 tabular-nums">
                    Last billed:{' '}
                    {data.billingProfile.lastBilledAt
                      ? new Date(data.billingProfile.lastBilledAt).toLocaleDateString()
                      : 'Pending first cycle'}
                  </div>
                </div>
              </div>

              {data.billingProfile.legalConsent ? (
                <div className="px-3.5 py-2.5 rounded-md bg-green-50 border border-green-200 text-green-900 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#2E7D32] shrink-0" />
                    <span>
                      <strong>South African Legal Consent &amp; POPIA Mandate Recorded:</strong>{' '}
                      Accepted by {data.billingProfile.legalConsent.acceptedByName} (
                      {data.billingProfile.legalConsent.acceptedByEmail}) on{' '}
                      {new Date(data.billingProfile.legalConsent.acceptedAt).toLocaleString()} · Version{' '}
                      <span className="font-mono">{data.billingProfile.legalConsent.version}</span>
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTermsModalOpen(true)}
                    className="font-semibold text-[#2E7D32] hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>View / Download Agreement</span>
                  </button>
                </div>
              ) : (
                <div className="px-3.5 py-2.5 rounded-md bg-amber-50 border border-amber-200 text-amber-900 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span>
                    Action required: Update your bank mandate to confirm acceptance of the South African Terms &amp; Conditions and POPIA Notice ({SA_LEGAL_TERMS_VERSION}).
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowMandateForm(true)}
                    className="px-2.5 py-1 rounded bg-[#222528] text-white font-semibold cursor-pointer"
                  >
                    Accept &amp; Confirm Now
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="p-3.5 rounded-md bg-amber-50 border border-amber-200 text-amber-900 flex flex-wrap items-center justify-between gap-2">
              <span>
                No subscriber bank account registered yet. Register your company bank account and authorise the automated monthly debit mandate so your subscription settles automatically without automatic non-payment suspension.
              </span>
              {!showMandateForm && (
                <button
                  type="button"
                  onClick={() => setShowMandateForm(true)}
                  className="px-3 py-1.5 rounded bg-[#4CAF50] text-white font-semibold cursor-pointer"
                >
                  Register Bank Account
                </button>
              )}
            </div>
          )}

          {company && company.id !== 'comp-master' && (
            <div className="p-3.5 rounded-md bg-neutral-50 border border-neutral-200 flex flex-wrap items-center justify-between gap-3 text-[11px]">
              <div className="text-neutral-600 max-w-2xl">
                <strong className="text-[#222528]">Automatic Non-Payment Protection:</strong>{' '}
                If a subscription is canceled due to non-payment or an unpaid billing cycle lapses without an active mandate, the company and all its user accounts are automatically suspended (never deleted) until payment is settled or removed by the Master Owner.
              </div>
              {confirmCancelSub ? (
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={cancelingSub}
                    onClick={() => void handleCancelSubscription()}
                    className="px-3 py-1.5 rounded bg-red-600 hover:bg-red-700 text-white font-semibold cursor-pointer disabled:opacity-60"
                  >
                    {cancelingSub ? 'Suspending...' : 'Confirm Cancel & Suspend'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmCancelSub(false)}
                    className="px-2.5 py-1.5 rounded border border-neutral-300 bg-white text-neutral-700 cursor-pointer"
                  >
                    Keep Active
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmCancelSub(true)}
                  className="px-3 py-1.5 rounded border border-red-200 text-red-700 hover:bg-red-50 font-semibold cursor-pointer shrink-0"
                >
                  Cancel Subscription
                </button>
              )}
            </div>
          )}

          {showMandateForm && (
            <form
              onSubmit={handleSaveMandate}
              className="p-4 rounded-md bg-neutral-50 border border-neutral-200 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-neutral-200">
                <div>
                  <div className="font-semibold text-[#222528] text-sm">
                    {data?.billingProfile
                      ? 'Update Subscriber Bank Account & Debit Mandate'
                      : 'Register Subscriber Bank Account for Automated Monthly Billing'}
                  </div>
                  <p className="text-[11px] text-neutral-500">
                    Your account number is encrypted using AES-256-GCM at rest and masked on all statements.
                  </p>
                </div>
                <span className="px-2 py-0.5 rounded bg-green-100 text-green-800 text-[10px] font-bold">
                  POPIA SEC 19 ENCRYPTED
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-neutral-700 mb-1">
                    Collection Mandate Type
                  </label>
                  <select
                    value={methodType}
                    onChange={(e) => {
                      const val = e.target.value as PaymentMandateType;
                      setMethodType(val);
                      setCvv('');
                      if (val === 'CARD') {
                        if (!customBankName) setCustomBankName('Visa Business');
                      } else if (bankPreset !== 'OTHER') {
                        const preset = SA_BANK_PRESETS.find((b) => b.name === bankPreset);
                        if (preset) setBranchCode(preset.branchCode);
                      }
                    }}
                    className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                  >
                    <option value="DEBIT_ORDER">Bank Account — DebiCheck / Debit Order (Recommended)</option>
                    <option value="EFT_MANDATE">Bank Account — Automated Monthly EFT Mandate</option>
                    <option value="CARD">Corporate Card (Visa / Mastercard / Amex)</option>
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-neutral-700 mb-1">
                    Account Holder / Authorised Signatory Name
                  </label>
                  <input
                    type="text"
                    required
                    value={holderName}
                    onChange={(e) => setHolderName(e.target.value)}
                    placeholder="e.g. Apex Construction (Pty) Ltd"
                    className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                  />
                </div>

                {methodType === 'CARD' ? (
                  <div>
                    <label className="block font-semibold text-neutral-700 mb-1">
                      Card Brand / Issuer
                    </label>
                    <input
                      type="text"
                      required
                      value={customBankName}
                      onChange={(e) => setCustomBankName(e.target.value)}
                      placeholder="Visa Business / Mastercard"
                      className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="block font-semibold text-neutral-700 mb-1">
                      South African Bank
                    </label>
                    <select
                      value={bankPreset}
                      onChange={(e) => {
                        const selected = e.target.value;
                        setBankPreset(selected);
                        const match = SA_BANK_PRESETS.find((b) => b.name === selected);
                        if (match) {
                          setBranchCode(match.branchCode);
                        }
                      }}
                      className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                    >
                      {SA_BANK_PRESETS.map((b) => (
                        <option key={b.name} value={b.name}>
                          {b.name}
                        </option>
                      ))}
                      <option value="OTHER">Other South African Bank</option>
                    </select>
                  </div>
                )}

                {methodType !== 'CARD' && bankPreset === 'OTHER' && (
                  <div>
                    <label className="block font-semibold text-neutral-700 mb-1">
                      Custom Bank Name
                    </label>
                    <input
                      type="text"
                      required
                      value={customBankName}
                      onChange={(e) => setCustomBankName(e.target.value)}
                      placeholder="Enter bank name"
                      className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                    />
                  </div>
                )}

                {methodType !== 'CARD' && (
                  <>
                    <div>
                      <label className="block font-semibold text-neutral-700 mb-1">
                        Universal Branch Code
                      </label>
                      <input
                        type="text"
                        required
                        value={branchCode}
                        onChange={(e) => setBranchCode(e.target.value.replace(/\s+/g, ''))}
                        placeholder="e.g. 250655"
                        className="w-full px-3 py-2 border border-neutral-300 rounded bg-white font-mono tabular-nums"
                      />
                    </div>

                    <div>
                      <label className="block font-semibold text-neutral-700 mb-1">
                        Bank Account Type
                      </label>
                      <select
                        value={accountType}
                        onChange={(e) => setAccountType(e.target.value as BankAccountType)}
                        className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                      >
                        <option value="BUSINESS_CURRENT">Business Current Account</option>
                        <option value="CHEQUE">Cheque Account</option>
                        <option value="SAVINGS">Savings Account</option>
                        <option value="TRANSMISSION">Transmission Account</option>
                      </select>
                    </div>

                    <div>
                      <label className="block font-semibold text-neutral-700 mb-1">
                        Full Bank Account Number{' '}
                        {data?.billingProfile?.accountNumberMasked ? (
                          <span className="font-normal text-neutral-500">
                            (Saved: {data.billingProfile.accountNumberMasked})
                          </span>
                        ) : null}
                      </label>
                      <input
                        type="password"
                        autoComplete="off"
                        required={!data?.billingProfile?.accountNumberMasked}
                        value={accountNumber}
                        onChange={(e) => setAccountNumber(e.target.value.replace(/\D/g, ''))}
                        placeholder={
                          data?.billingProfile?.accountNumberMasked
                            ? `Leave blank to keep ${data.billingProfile.accountNumberMasked}`
                            : 'Enter 6–20 digit account number'
                        }
                        className="w-full px-3 py-2 border border-neutral-300 rounded bg-white font-mono tabular-nums"
                      />
                    </div>
                  </>
                )}

                {methodType === 'CARD' && (
                  <>
                    <div>
                      <label className="block font-semibold text-neutral-700 mb-1">
                        Full Card Number (Luhn Verified){' '}
                        {data?.billingProfile?.paymentMethodType === 'CARD' && data?.billingProfile?.last4 ? (
                          <span className="font-normal text-neutral-500">
                            (Saved: •••• {data.billingProfile.last4})
                          </span>
                        ) : null}
                        {cardNumber.length >= 6 && (
                          <span className="ml-1 text-[10px] font-bold text-[#2E7D32]">
                            · {detectCardNetwork(cardNumber)}
                          </span>
                        )}
                      </label>
                      <input
                        type="password"
                        autoComplete="off"
                        inputMode="numeric"
                        maxLength={19}
                        required={
                          !(
                            data?.billingProfile?.paymentMethodType === 'CARD' &&
                            /^\d{4}$/.test(data?.billingProfile?.last4 || '')
                          )
                        }
                        value={cardNumber}
                        onChange={(e) => {
                          const digits = e.target.value.replace(/\D/g, '').slice(0, 19);
                          setCardNumber(digits);
                          if (digits.length >= 6) {
                            const detected = detectCardNetwork(digits);
                            if (detected !== 'Corporate Card') {
                              setCustomBankName(detected);
                            }
                          }
                        }}
                        placeholder={
                          data?.billingProfile?.paymentMethodType === 'CARD' && data?.billingProfile?.last4
                            ? `Leave blank to keep •••• ${data.billingProfile.last4} or enter new card`
                            : 'Enter 13–19 digit card number'
                        }
                        className="w-full px-3 py-2 border border-neutral-300 rounded bg-white font-mono tabular-nums"
                      />
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="block font-semibold text-neutral-700 mb-1">
                          CVV / CVC
                        </label>
                        <input
                          type="password"
                          required
                          autoComplete="off"
                          inputMode="numeric"
                          maxLength={4}
                          value={cvv}
                          onChange={(e) => setCvv(e.target.value.replace(/\D/g, '').slice(0, 4))}
                          placeholder={
                            detectCardNetwork(cardNumber) === 'Amex' ||
                            customBankName.toLowerCase().includes('amex')
                              ? '4 digits'
                              : '3 digits'
                          }
                          className="w-full px-3 py-2 border border-neutral-300 rounded bg-white font-mono tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-neutral-700 mb-1">
                          Expiry Month
                        </label>
                        <input
                          type="text"
                          required
                          inputMode="numeric"
                          maxLength={2}
                          value={expiryMonth}
                          onChange={(e) => setExpiryMonth(e.target.value.replace(/\D/g, '').slice(0, 2))}
                          placeholder="MM"
                          className="w-full px-3 py-2 border border-neutral-300 rounded bg-white tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-neutral-700 mb-1">
                          Expiry Year
                        </label>
                        <input
                          type="text"
                          required
                          inputMode="numeric"
                          maxLength={4}
                          value={expiryYear}
                          onChange={(e) => setExpiryYear(e.target.value.replace(/\D/g, '').slice(0, 4))}
                          placeholder="YYYY"
                          className="w-full px-3 py-2 border border-neutral-300 rounded bg-white tabular-nums"
                        />
                      </div>
                    </div>
                  </>
                )}

                <div>
                  <label className="block font-semibold text-neutral-700 mb-1">
                    Billing Notification Email
                  </label>
                  <input
                    type="email"
                    required
                    value={billingEmail}
                    onChange={(e) => setBillingEmail(e.target.value)}
                    placeholder="accounts@company.co.za"
                    className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-neutral-700 mb-1">
                    Monthly Debit Day (1–28)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={28}
                    required
                    value={billingDay}
                    onChange={(e) => setBillingDay(e.target.value)}
                    className="w-full px-3 py-2 border border-neutral-300 rounded bg-white tabular-nums"
                  />
                </div>
              </div>

              <div className="p-3 rounded-md bg-green-50/70 border border-green-200 text-[11px] text-green-900 flex items-start gap-2">
                <ShieldCheck className="w-4 h-4 text-[#2E7D32] shrink-0 mt-0.5" />
                <span>
                  {methodType === 'CARD' ? (
                    <>
                      <strong>PCI-DSS Req. 3.2 Card Verification Standard:</strong> Your 3–4 digit CVV/CVC security code and full card number are checked in real time via Luhn and expiry verification and are <strong>never stored</strong> in the database, backups, or audit logs. Only the masked card tail (•••• 1234) and verification stamp are saved.
                    </>
                  ) : (
                    <>
                      <strong>PASA DebiCheck, FICA &amp; POPIA Sec. 19 Compliance:</strong> South African bank account numbers are encrypted at rest with AES-256-GCM and masked on all statements under NPSA Act 78 of 1998 and FICA Act 38 of 2001.
                    </>
                  )}
                </span>
              </div>

              {/* Mandatory South African Legal & POPIA Consent */}
              <div className="p-3.5 rounded-md bg-white border border-neutral-200 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-[#222528] flex items-center gap-1.5">
                    <Scale className="w-3.5 h-3.5 text-[#4CAF50]" />
                    <span>South African Legal Consent &amp; Automated Debit Authority (Required)</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTermsModalOpen(true)}
                    className="text-[11px] font-semibold text-[#2E7D32] hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    <FileText className="w-3 h-3" />
                    <span>Read Full SA Terms &amp; POPIA Notice ({SA_LEGAL_TERMS_VERSION})</span>
                  </button>
                </div>

                <label className="flex items-start gap-2.5 text-[11px] text-neutral-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={acceptTermsAndPopia}
                    onChange={(e) => setAcceptTermsAndPopia(e.target.checked)}
                    className="mt-0.5 shrink-0"
                  />
                  <span>
                    I confirm that I am duly authorised and accept the{' '}
                    <button
                      type="button"
                      onClick={() => setTermsModalOpen(true)}
                      className="font-semibold text-[#2E7D32] underline cursor-pointer"
                    >
                      South African Terms &amp; Conditions and POPIA Data Processing Notice
                    </button>{' '}
                    (POPIA Act 4 of 2013, ECTA Act 25 of 2002, CPA Act 68 of 2008 &amp; OHSA Act 85 of 1993).
                  </span>
                </label>

                <label className="flex items-start gap-2.5 text-[11px] text-neutral-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={acceptDebitOrderMandate}
                    onChange={(e) => setAcceptDebitOrderMandate(e.target.checked)}
                    className="mt-0.5 shrink-0"
                  />
                  <span>
                    <strong>Automated Debit &amp; Card Mandate (NPSA Act 78 of 1998, FICA &amp; PCI-DSS):</strong> I confirm FICA authorised signatory authority and authorise THOR_ISO ESH Compliance to collect monthly subscription fees (R
                    {currentPlan?.monthlyPrice.toLocaleString() ?? 0}/month or current tier tariff) from the nominated bank account or CVV-verified corporate card above on day{' '}
                    {billingDay || '1'} of each month (and upon 14-day trial expiry) for automated settlement into the Platform Master Owner bank account.
                  </span>
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-neutral-200">
                <label className="inline-flex items-center gap-2 font-semibold text-[#222528] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoRenewEnabled}
                    onChange={(e) => setAutoRenewEnabled(e.target.checked)}
                  />
                  <span>Enable automated monthly renewal &amp; trial conversion</span>
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowMandateForm(false)}
                    className="px-3 py-1.5 rounded border border-neutral-300 bg-white text-neutral-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={mandateSaving || !acceptTermsAndPopia || !acceptDebitOrderMandate}
                    className="px-4 py-1.5 rounded bg-[#4CAF50] hover:bg-[#43A047] text-white font-semibold cursor-pointer disabled:opacity-50"
                  >
                    {mandateSaving ? 'Encrypting & Saving...' : 'Register Bank Account & Accept Mandate'}
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Company Invoices History */}
          <div className="pt-2">
            <div className="font-semibold text-[#222528] flex items-center gap-1.5 mb-2">
              <Receipt className="w-3.5 h-3.5 text-[#4CAF50]" />
              <span>Billing Invoices &amp; Payment Receipts ({data?.invoices?.length || 0})</span>
            </div>
            <div className="overflow-x-auto border border-neutral-200 rounded">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-neutral-50 border-b border-neutral-200 text-neutral-500">
                    <th className="py-2 px-3 font-semibold">Invoice No.</th>
                    <th className="py-2 px-3 font-semibold">Period</th>
                    <th className="py-2 px-3 font-semibold">Package</th>
                    <th className="py-2 px-3 font-semibold">Method</th>
                    <th className="py-2 px-3 font-semibold text-right">Amount</th>
                    <th className="py-2 px-3 font-semibold">Status</th>
                    <th className="py-2 px-3 font-semibold text-right">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100">
                  {!data?.invoices || data.invoices.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-5 text-center text-neutral-500">
                        No automated billing invoices yet. Enroll a mandate above and click &ldquo;Pay / Renew Now&rdquo; to generate your first receipt.
                      </td>
                    </tr>
                  ) : (
                    data.invoices.map((inv) => (
                      <tr key={inv.id} className="hover:bg-neutral-50/70">
                        <td className="py-2 px-3 font-mono text-[11px] font-semibold text-[#222528]">
                          {inv.invoiceNumber}
                        </td>
                        <td className="py-2 px-3 text-neutral-600">{inv.periodLabel}</td>
                        <td className="py-2 px-3 text-neutral-700">{inv.planName}</td>
                        <td className="py-2 px-3 text-neutral-600">{inv.paymentMethodSummary}</td>
                        <td className="py-2 px-3 text-right font-bold text-[#222528] tabular-nums">
                          {inv.currency}
                          {inv.amount.toLocaleString()}
                        </td>
                        <td className="py-2 px-3">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold ${
                              inv.status === 'FAILED'
                                ? 'bg-red-100 text-red-800'
                                : 'bg-green-100 text-green-800'
                            }`}
                          >
                            {inv.status === 'TRIAL_CONVERTED' ? 'TRIAL CONVERTED' : inv.status}
                          </span>
                        </td>
                        <td className="py-2 px-3 text-right text-neutral-500 tabular-nums">
                          {inv.billingDate}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Google Play Store & Android TWA Packaging Info */}
      <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs p-5 space-y-3 text-xs">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#222528]">
            <Smartphone className="w-4 h-4 text-[#4CAF50]" />
            <span>Google Play Store &amp; Offline Mobile App Readiness</span>
          </div>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-green-100 text-green-800 text-[11px] font-semibold">
            <Sparkles className="w-3 h-3" />
            PWA + Play Store TWA Ready
          </span>
        </div>
        <p className="text-neutral-600 leading-relaxed">
          THOR_ISO ESH Compliance is configured as a standalone installable Progressive Web App with offline Workbox caching, Android maskable icons, iOS home-screen icons, and a Trusted Web Activity asset links manifest so it can be installed directly or published as an Android Play Store app bundle (<span className="font-mono">.aab</span>) via PWABuilder / Bubblewrap.
        </p>
        <MobileAppQrCard />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
          <div className="p-3 rounded bg-neutral-50 border border-neutral-200">
            <div className="font-semibold text-[#222528] flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-[#4CAF50]" />
              Web App Manifest
            </div>
            <div className="text-neutral-500 mt-1">
              Standalone display, 192px/512px &amp; maskable icons configured.
            </div>
          </div>
          <div className="p-3 rounded bg-neutral-50 border border-neutral-200">
            <div className="font-semibold text-[#222528] flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-[#4CAF50]" />
              Play Store Digital Asset Links
            </div>
            <div className="text-neutral-500 mt-1 font-mono text-[11px]">
              /.well-known/assetlinks.json
            </div>
          </div>
          <div className="p-3 rounded bg-neutral-50 border border-neutral-200 flex items-center justify-between gap-2">
            <div>
              <div className="font-semibold text-[#222528]">Direct Device Install</div>
              <div className="text-neutral-500 mt-0.5">Android, iOS &amp; Desktop</div>
            </div>
            <PWAInstallButton variant="card" />
          </div>
        </div>
      </div>

      <LegalTermsModal
        open={termsModalOpen}
        onClose={() => setTermsModalOpen(false)}
        companyName={company?.name || user.companyName}
        alreadyAcceptedAt={data?.billingProfile?.legalConsent?.acceptedAt || null}
        onAcceptAll={
          showMandateForm
            ? () => {
                setAcceptTermsAndPopia(true);
                setAcceptDebitOrderMandate(true);
              }
            : undefined
        }
      />
    </div>
  );
};
