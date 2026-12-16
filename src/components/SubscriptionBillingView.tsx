import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  CreditCard,
  Layers,
  ShieldCheck,
  Smartphone,
  Sparkles,
  AlertTriangle,
  Receipt,
  Zap,
  Power,
  Landmark,
  FileText,
  Scale,
  Download,
  Clock,
  History,
  Lock,
} from 'lucide-react';
import { apiFetch, downloadWithAuth, getAuthToken } from '../lib/api';
import {
  validateEftReference,
  validateSouthAfricanBankAccount,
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
  BillingInterval,
  BillingTransaction,
  Company,
  GatewayStatusInfo,
  InvoiceRecord,
  PaymentMandateType,
  SubscriberBillingProfile,
  SubscriptionHistoryEntry,
  SubscriptionPlanId,
  SubscriptionPlanInfo,
  SubscriptionRecord,
  UserAccount,
} from '../types/she';

interface SubscriptionBillingViewProps {
  user: UserAccount;
  onDataChanged: () => void;
  liveRevision?: number;
}

interface MasterSettlementBankInfo {
  accountHolderName: string;
  bankName: string;
  branchCode: string;
  accountType: BankAccountType;
  accountNumberMasked: string;
  referencePrefix: string;
}

interface SubscriptionResponse {
  company: Company | null;
  currentPlan: SubscriptionPlanInfo;
  availablePlans: SubscriptionPlanInfo[];
  activeSiteCount: number;
  totalSiteCount: number;
  subscription: SubscriptionRecord | null;
  billingProfile?: SubscriberBillingProfile | null;
  transactions?: BillingTransaction[];
  taxInvoices?: InvoiceRecord[];
  history?: SubscriptionHistoryEntry[];
  gatewayStatus?: GatewayStatusInfo;
  masterSettlementBank?: MasterSettlementBankInfo | null;
}

export const SubscriptionBillingView: React.FC<SubscriptionBillingViewProps> = ({
  user,
  onDataChanged,
  liveRevision = 0,
}) => {
  const [data, setData] = useState<SubscriptionResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedInterval, setSelectedInterval] = useState<BillingInterval>('MONTHLY');
  const [upgradingId, setUpgradingId] = useState<SubscriptionPlanId | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  // Auto-Billing Subscriber Bank Account & Mandate State (Zero raw PAN/CVV fields)
  const [showMandateForm, setShowMandateForm] = useState(false);
  const [mandateSaving, setMandateSaving] = useState(false);
  const [payingNow, setPayingNow] = useState(false);
  const [methodType, setMethodType] = useState<PaymentMandateType>('EFT_MANDATE');
  const [holderName, setHolderName] = useState('');
  const [bankPreset, setBankPreset] = useState(SA_BANK_PRESETS[0].name);
  const [customBankName, setCustomBankName] = useState('');
  const [branchCode, setBranchCode] = useState(SA_BANK_PRESETS[0].branchCode);
  const [accountType, setAccountType] = useState<BankAccountType>('BUSINESS_CURRENT');
  const [accountNumber, setAccountNumber] = useState('');
  const [billingEmail, setBillingEmail] = useState(user.email || '');
  const [billingDay, setBillingDay] = useState('1');
  const [autoRenewEnabled, setAutoRenewEnabled] = useState(true);

  // South African Terms & Conditions + POPIA + Debit Order Authority consent
  const [acceptTermsAndPopia, setAcceptTermsAndPopia] = useState(false);
  const [acceptDebitOrderMandate, setAcceptDebitOrderMandate] = useState(false);
  const [termsModalOpen, setTermsModalOpen] = useState(false);
  const [cancelMenuOpen, setCancelMenuOpen] = useState(false);
  const [cancelingSub, setCancelingSub] = useState(false);
  const [reactivatingSub, setReactivatingSub] = useState(false);

  // Manual EFT / Gateway Verification State
  const [showEftPanel, setShowEftPanel] = useState(false);
  const [pendingUpgradePlanId, setPendingUpgradePlanId] = useState<SubscriptionPlanId | null>(null);
  const [eftProofRef, setEftProofRef] = useState('');
  const [inlineEftRefByTx, setInlineEftRefByTx] = useState<Record<string, string>>({});
  const [submittingProofTxId, setSubmittingProofTxId] = useState<string | null>(null);

  async function loadSubscription(silent = false) {
    if (!silent) {
      setLoading(true);
      setError('');
    }
    try {
      const res = await apiFetch<SubscriptionResponse>('/api/subscription');
      setData(res);
      if (res.subscription?.billingInterval) {
        setSelectedInterval(res.subscription.billingInterval);
      }
      if (res.billingProfile) {
        const bp = res.billingProfile;
        setMethodType(bp.paymentMethodType || 'EFT_MANDATE');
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
        setAccountNumber('');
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

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const paymentRef = params.get('payment_ref') || '';
    const paymentCancelled = params.get('payment_cancelled') || '';
    if (!paymentRef && !paymentCancelled) return;

    if (paymentCancelled) {
      setError('PayFast online payment checkout was canceled before settlement.');
      window.history.replaceState({}, '', '/billing');
      return;
    }

    if (paymentRef) {
      let savedClaim = '';
      try {
        savedClaim = sessionStorage.getItem('thor_billing_claim_token') || '';
      } catch {
        // ignore
      }
      setPayingNow(true);
      void (async () => {
        const delays = [0, 2000, 3000];
        for (const delay of delays) {
          if (delay > 0) await new Promise((r) => setTimeout(r, delay));
          try {
            const res = await apiFetch<{
              paid: boolean;
              awaitingWebhook?: boolean;
              transaction: BillingTransaction;
            }>('/api/billing/check-status', {
              method: 'POST',
              body: JSON.stringify({
                paymentReference: paymentRef,
                claimToken: savedClaim || undefined,
              }),
            });
            if (res.paid) {
              setNotice(
                `PayFast webhook verified (${res.transaction.invoiceNumber} · ${res.transaction.currency}${res.transaction.amount.toLocaleString()}). Your subscription and tax invoice are now active.`
              );
              try {
                sessionStorage.removeItem('thor_billing_claim_token');
              } catch {
                // ignore
              }
              await loadSubscription(true);
              onDataChanged();
              return;
            }
            if (res.awaitingWebhook) {
              setNotice(
                `Payment return received (${paymentRef}). Waiting for PayFast ITN confirmation webhook to settle in the Cloud SQL ledger...`
              );
            }
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Unable to check payment verification');
            return;
          }
        }
      })().finally(() => {
        setPayingNow(false);
        window.history.replaceState({}, '', '/billing');
      });
    }
  }, []);

  async function handleSaveMandate(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setNotice('');

    if (!acceptTermsAndPopia || !acceptDebitOrderMandate) {
      setError(
        'Please accept both the South African Terms & Conditions (including POPIA Notice) and the Automated Payment Authority before saving.'
      );
      return;
    }

    const resolvedBankName =
      methodType === 'CARD'
        ? 'PayFast Checkout'
        : bankPreset === 'OTHER'
        ? customBankName.trim()
        : bankPreset;

    if (methodType !== 'CARD') {
      const cleanAcc = accountNumber.replace(/\D/g, '');
      if (cleanAcc.length > 0 || !data?.billingProfile?.accountNumberMasked) {
        const bankCheck = validateSouthAfricanBankAccount({
          bankName: resolvedBankName,
          branchCode,
          accountNumber: cleanAcc,
        });
        if (!bankCheck.valid) {
          setError(bankCheck.reason || 'Enter a valid South African bank branch code and account number.');
          return;
        }
      }
    }

    setMandateSaving(true);
    try {
      const cleanAcc = accountNumber.replace(/\D/g, '');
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
            billingEmail: billingEmail.trim(),
            billingDayOfMonth: Number(billingDay || 1),
            autoBillingEnabled: autoRenewEnabled,
            acceptTermsAndPopia,
            acceptDebitOrderMandate,
          }),
        }
      );
      setAccountNumber('');
      setShowMandateForm(false);
      setNotice(
        `Saved billing profile (${res.billingProfile.bankName || res.billingProfile.brandOrBank}) with ${SA_LEGAL_TERMS_VERSION} mandate consent. Next scheduled cycle: ${res.billingProfile.nextBillingDate}.`
      );
      await loadSubscription(true);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save subscriber billing mandate');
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
      setNotice(nextState ? 'Automated renewal enabled.' : 'Automated renewal paused.');
      await loadSubscription(true);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update auto-renewal setting');
    } finally {
      setMandateSaving(false);
    }
  }

  function redirectToPayFastCheckout(checkoutUrl: string, claimToken?: string) {
    try {
      const tok = getAuthToken();
      if (tok) sessionStorage.setItem('thor_billing_return_token', tok);
      if (claimToken) sessionStorage.setItem('thor_billing_claim_token', claimToken);
    } catch {
      // ignore storage errors
    }
    window.location.assign(checkoutUrl);
  }

  async function handlePayNow(manualEftOverrideRef?: string) {
    setError('');
    setNotice('');
    const gwLive = Boolean(data?.gatewayStatus?.payfastLive);

    if (!gwLive && !manualEftOverrideRef) {
      setPendingUpgradePlanId(null);
      setShowEftPanel(true);
      return;
    }

    if (manualEftOverrideRef !== undefined) {
      const eftCheck = validateEftReference(manualEftOverrideRef);
      if (!eftCheck.valid) {
        setError(eftCheck.reason || 'Enter a valid bank EFT deposit reference.');
        return;
      }
    }

    setPayingNow(true);
    try {
      const res = await apiFetch<{
        ok?: boolean;
        requiresCheckout?: boolean;
        checkoutUrl?: string;
        claimToken?: string;
        pendingMasterVerification?: boolean;
        paymentReference?: string;
        transaction: BillingTransaction;
      }>('/api/subscription/pay-now', {
        method: 'POST',
        body: JSON.stringify({
          billingInterval: selectedInterval,
          ...(manualEftOverrideRef
            ? { useManualEft: true, eftProofReference: manualEftOverrideRef }
            : {}),
        }),
      });

      if (res.requiresCheckout && res.checkoutUrl) {
        redirectToPayFastCheckout(res.checkoutUrl, res.claimToken);
        return;
      }

      if (res.pendingMasterVerification) {
        setShowEftPanel(false);
        setEftProofRef('');
        setNotice(
          `EFT payment reference submitted (${res.transaction.paymentReference || res.transaction.invoiceNumber} · ${res.transaction.currency}${res.transaction.amount.toLocaleString()}). Status is PENDING_VERIFICATION until confirmed by the Master Owner.`
        );
      } else {
        setNotice(
          `Payment initiated (${res.transaction.invoiceNumber} · ${res.transaction.currency}${res.transaction.amount.toLocaleString()}).`
        );
      }
      await loadSubscription(true);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payment initiation failed');
    } finally {
      setPayingNow(false);
    }
  }

  async function handleCancelSubscription(immediate: boolean) {
    setError('');
    setNotice('');
    setCancelingSub(true);
    try {
      await apiFetch('/api/subscription/cancel', {
        method: 'POST',
        body: JSON.stringify({
          immediate,
          reason: immediate
            ? 'Immediate subscription cancellation requested by subscriber.'
            : 'Scheduled cancellation at end of current paid billing period.',
        }),
      });
      setCancelMenuOpen(false);
      setNotice(
        immediate
          ? 'Subscription canceled immediately. Access has been suspended while compliance data remains stored until reactivated.'
          : 'Cancellation scheduled for the end of your current paid billing period. You retain full access until then.'
      );
      await loadSubscription(true);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to cancel subscription');
    } finally {
      setCancelingSub(false);
    }
  }

  async function handleReactivateSubscription() {
    setError('');
    setNotice('');
    setReactivatingSub(true);
    try {
      const res = await apiFetch<{ ok: boolean; requiresPayment?: boolean; message?: string }>(
        '/api/subscription/reactivate',
        { method: 'POST', body: JSON.stringify({}) }
      );
      if (res.requiresPayment) {
        setNotice(res.message || 'Settle renewal payment via Pay / Renew Now to reactivate your workspace.');
      } else {
        setNotice('Auto-renewal restored and scheduled cancellation cleared.');
      }
      await loadSubscription(true);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reactivate subscription');
    } finally {
      setReactivatingSub(false);
    }
  }

  function getPlanDisplayPrice(plan: SubscriptionPlanInfo, interval: BillingInterval): number {
    return interval === 'ANNUAL' ? plan.annualPrice ?? Math.round(plan.monthlyPrice * 10) : plan.monthlyPrice;
  }

  async function handleSelectPlan(
    planId: SubscriptionPlanId,
    startFreeTrial = false,
    manualEftOverrideRef?: string
  ) {
    setError('');
    setNotice('');

    const targetPlan = data?.availablePlans.find((p) => p.id === planId);
    const currPlan = data?.currentPlan;
    const currInterval = data?.subscription?.billingInterval || 'MONTHLY';
    const gwLive = Boolean(data?.gatewayStatus?.payfastLive);

    const currPrice = currPlan ? getPlanDisplayPrice(currPlan, currInterval) : 0;
    const nextPrice = targetPlan ? getPlanDisplayPrice(targetPlan, selectedInterval) : 0;
    const isUpgrade = Boolean(user.role !== 'MASTER' && !startFreeTrial && nextPrice > currPrice);

    if (isUpgrade && !gwLive && manualEftOverrideRef === undefined) {
      setPendingUpgradePlanId(planId);
      setShowEftPanel(true);
      return;
    }

    if (manualEftOverrideRef !== undefined) {
      const eftCheck = validateEftReference(manualEftOverrideRef);
      if (!eftCheck.valid) {
        setError(eftCheck.reason || 'Enter a valid bank EFT deposit reference.');
        return;
      }
    }

    setUpgradingId(planId);
    try {
      const res = await apiFetch<{
        requiresPaymentVerification?: boolean;
        scheduledAtPeriodEnd?: boolean;
        checkoutUrl?: string | null;
        claimToken?: string;
        paymentReference?: string;
        proratedAmountZar?: number;
        transaction?: BillingTransaction;
        company: Company;
        plan: SubscriptionPlanInfo;
      }>('/api/subscription/upgrade', {
        method: 'POST',
        body: JSON.stringify({
          planId,
          billingInterval: selectedInterval,
          startFreeTrial,
          ...(manualEftOverrideRef
            ? { useManualEft: true, eftProofReference: manualEftOverrideRef }
            : {}),
        }),
      });

      if (res.requiresPaymentVerification) {
        if (res.checkoutUrl) {
          redirectToPayFastCheckout(res.checkoutUrl, res.claimToken);
          return;
        }
        setShowEftPanel(false);
        setPendingUpgradePlanId(null);
        setEftProofRef('');
        setNotice(
          `Prorated upgrade submitted (${res.paymentReference || res.transaction?.invoiceNumber} · R${(res.proratedAmountZar ?? res.transaction?.amount ?? 0).toLocaleString()}). Your package switches automatically once Master Owner confirms the EFT deposit.`
        );
      } else if (res.scheduledAtPeriodEnd) {
        setNotice(
          `Scheduled transition to ${res.plan.name} (${selectedInterval}) at the end of your current paid billing period.`
        );
      } else {
        setNotice(
          res.company.billingStatus === 'TRIAL'
            ? `Started 14-Day Free Trial on ${res.plan.name} (${res.plan.siteRangeLabel}) — free until ${res.company.trialEndsAt}.`
            : `Updated plan to ${res.plan.name} (${res.plan.siteRangeLabel}).`
        );
      }
      await loadSubscription(true);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Package change failed');
    } finally {
      setUpgradingId(null);
    }
  }

  async function handleSubmitInlineEftProof(tx: BillingTransaction) {
    const raw = inlineEftRefByTx[tx.id] || '';
    const eftCheck = validateEftReference(raw);
    if (!eftCheck.valid) {
      setError(eftCheck.reason || 'Enter a valid bank EFT reference.');
      return;
    }
    setError('');
    setNotice('');
    setSubmittingProofTxId(tx.id);
    try {
      await apiFetch('/api/billing/submit-eft-proof', {
        method: 'POST',
        body: JSON.stringify({
          paymentReference: tx.paymentReference || tx.id,
          eftProofReference: eftCheck.clean,
        }),
      });
      setNotice(
        `EFT proof (${eftCheck.clean}) attached to ${tx.invoiceNumber} — awaiting Master Owner confirmation.`
      );
      setInlineEftRefByTx((prev) => ({ ...prev, [tx.id]: '' }));
      await loadSubscription(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to attach EFT proof');
    } finally {
      setSubmittingProofTxId(null);
    }
  }

  if (loading && !data) {
    return (
      <div className="p-4 sm:p-6 text-xs text-neutral-500">
        Loading commercial subscription packages...
      </div>
    );
  }

  const currentPlan = data?.currentPlan;
  const company = data?.company;
  const sub = data?.subscription;
  const activeSites = data?.activeSiteCount ?? 0;
  const maxSites = currentPlan?.maxSites ?? null;
  const usagePercent =
    maxSites && maxSites > 0 ? Math.min(100, Math.round((activeSites / maxSites) * 100)) : 20;
  const isTrial = company?.billingStatus === 'TRIAL';
  const isPastDue = company?.billingStatus === 'PAST_DUE';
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
  const graceDaysLeft =
    isPastDue && sub?.gracePeriodEndsAt
      ? Math.max(
          0,
          Math.ceil(
            (new Date(sub.gracePeriodEndsAt).getTime() - Date.now()) / 86400000
          )
        )
      : 0;
  const canStartFreeTrial = user.role === 'MASTER' && !company?.trialUsed && !isTrial;
  const hasLiveGateway = Boolean(data?.gatewayStatus?.payfastLive);
  const currentInterval: BillingInterval = sub?.billingInterval || 'MONTHLY';
  const currentPlanPrice = currentPlan ? getPlanDisplayPrice(currentPlan, selectedInterval) : 0;

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-[1250px]">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-lg font-semibold text-[#222528]">
            Commercial Packages &amp; Mobile Distribution
          </h1>
          <p className="text-xs text-neutral-500 mt-0.5">
            Manage site capacity, VAT tax invoices, and PayFast renewal billing for{' '}
            {company?.name || user.companyName}.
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

      {/* Past-Due 7-Day Grace Alert */}
      {isPastDue && (
        <div className="p-4 rounded-md bg-red-50 border border-red-300 text-xs text-red-900 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Clock className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold">
                Payment Past Due — {graceDaysLeft} Day(s) Remaining in 7-Day Grace Period
              </div>
              <div className="mt-0.5">
                Settle your renewal invoice immediately to prevent automatic workspace suspension when the grace window ends
                {sub?.gracePeriodEndsAt ? ` (${new Date(sub.gracePeriodEndsAt).toLocaleDateString()})` : ''}.
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={payingNow}
            onClick={() => void handlePayNow()}
            className="px-3.5 py-2 rounded bg-red-600 hover:bg-red-700 text-white font-semibold cursor-pointer disabled:opacity-60"
          >
            {payingNow ? 'Processing...' : 'Settle Overdue Renewal Now'}
          </button>
        </div>
      )}

      {/* Cancel-at-Period-End Banner */}
      {sub?.cancelAtPeriodEnd && (
        <div className="p-3.5 rounded-md bg-amber-50 border border-amber-300 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-3">
          <div>
            <strong>Cancellation Scheduled:</strong> Your subscription remains active until{' '}
            <span className="font-mono font-semibold">
              {sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd).toLocaleDateString() : 'period end'}
            </span>{' '}
            and will not renew automatically.
          </div>
          <button
            type="button"
            disabled={reactivatingSub}
            onClick={() => void handleReactivateSubscription()}
            className="px-3 py-1.5 rounded bg-[#4CAF50] hover:bg-[#43A047] text-white font-semibold cursor-pointer disabled:opacity-60"
          >
            {reactivatingSub ? 'Restoring...' : 'Keep Subscription Active'}
          </button>
        </div>
      )}

      {/* Scheduled Period-End Downgrade Banner */}
      {sub?.pendingPlanId && (
        <div className="p-3 rounded-md bg-blue-50 border border-blue-200 text-xs text-blue-900">
          <strong>Scheduled Plan Change:</strong> Switching to{' '}
          <strong>
            {sub.pendingPlanId} ({sub.pendingInterval || 'MONTHLY'})
          </strong>{' '}
          at the start of your next billing cycle.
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
                  <span>
                    {isTrial
                      ? 'Free 14-Day Trial'
                      : `Active ${currentInterval === 'ANNUAL' ? 'Annual' : 'Monthly'} Plan`}
                  </span>
                </div>
                {company?.permanentResidence && (
                  <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-bold">
                    PERMANENT RESIDENCE PROTECTED
                  </span>
                )}
                {sub?.hasGatewayToken && (
                  <span className="px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-blue-800 text-[10px] font-bold">
                    PAYFAST AD-HOC TOKEN READY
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
                  ({currentPlan.siteRangeLabel} · R
                  {getPlanDisplayPrice(currentPlan, currentInterval).toLocaleString()}/
                  {currentInterval === 'ANNUAL' ? 'year' : 'month'})
                </span>
              </div>
              <p className="text-xs text-neutral-600">{currentPlan.description}</p>
              <p className="text-[11px] text-neutral-500 pt-1">
                Paid accounts retain permanent residence on THOR_ISO until removed by the Master Owner. Mid-cycle upgrades are prorated automatically; downgrades apply cleanly at period end.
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

      {/* Interval Toggle + Available Packages */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-semibold text-neutral-600">
            Compare &amp; Switch Plans (ZAR prices include 15% VAT)
          </div>
          <div className="inline-flex rounded-md border border-neutral-300 bg-white p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setSelectedInterval('MONTHLY')}
              className={`px-3 py-1.5 rounded font-semibold cursor-pointer ${
                selectedInterval === 'MONTHLY'
                  ? 'bg-[#222528] text-white'
                  : 'text-neutral-600 hover:text-[#222528]'
              }`}
            >
              Monthly Billing
            </button>
            <button
              type="button"
              onClick={() => setSelectedInterval('ANNUAL')}
              className={`px-3 py-1.5 rounded font-semibold cursor-pointer ${
                selectedInterval === 'ANNUAL'
                  ? 'bg-[#4CAF50] text-white'
                  : 'text-neutral-600 hover:text-[#222528]'
              }`}
            >
              Annual (Save 2 Months)
            </button>
          </div>
        </div>

        <div
          className={`grid grid-cols-1 ${
            (data?.availablePlans.length || 0) === 1 ? 'md:grid-cols-1 max-w-md' : 'md:grid-cols-3'
          } gap-4`}
        >
          {(data?.availablePlans || []).map((pkg) => {
            const isCurrent = currentPlan?.id === pkg.id && currentInterval === selectedInterval;
            const displayPrice = getPlanDisplayPrice(pkg, selectedInterval);
            const currentTierPrice = currentPlan
              ? getPlanDisplayPrice(currentPlan, currentInterval)
              : 0;
            const isUpgrade = displayPrice > currentTierPrice;
            return (
              <div
                key={pkg.id}
                className={`bg-white rounded-md border shadow-xs p-5 flex flex-col justify-between transition-all ${
                  isCurrent
                    ? 'border-[#4CAF50] ring-1 ring-[#4CAF50]'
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
                      R{displayPrice.toLocaleString()}
                    </span>
                    <span className="text-xs text-neutral-500">
                      / {selectedInterval === 'ANNUAL' ? 'year' : 'month'}
                    </span>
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
                  {canStartFreeTrial && (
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
                    disabled={(isCurrent && !isTrial) || upgradingId === pkg.id}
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
                      ? 'Activate Paid Plan'
                      : upgradingId === pkg.id
                      ? 'Processing...'
                      : isUpgrade
                      ? `Upgrade (Prorated) to ${pkg.name}`
                      : `Schedule Switch to ${pkg.name}`}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Automated Billing, PayFast & Subscriber Bank Account Mandate */}
      <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs p-5 space-y-4 text-xs">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 pb-3 border-b border-neutral-200">
          <div>
            <h2 className="text-sm font-semibold text-[#222528] flex items-center gap-2">
              <Landmark className="w-4 h-4 text-[#4CAF50]" />
              <span>PayFast Gateway, Bank EFT Mandate &amp; VAT Invoices (RSA)</span>
            </h2>
            <p className="text-[11px] text-neutral-500 mt-0.5">
              Online payments settle securely via PayFast SA (3D-Secure Card, Instant EFT, PayShap &amp; Ad-Hoc Token). Registered SA bank accounts are encrypted at rest (AES-256-GCM).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <span
              className={`px-2.5 py-1 rounded text-[10px] font-bold ${
                hasLiveGateway ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-800'
              }`}
            >
              {hasLiveGateway
                ? `PAYFAST ${data?.gatewayStatus?.payfastSandbox ? 'SANDBOX' : 'LIVE'} GATEWAY`
                : 'MANUAL EFT VERIFICATION MODE'}
            </span>
            <button
              type="button"
              onClick={() => setTermsModalOpen(true)}
              className="px-3 py-1.5 rounded border border-neutral-300 hover:border-[#4CAF50] text-[#222528] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Scale className="w-3.5 h-3.5 text-[#4CAF50]" />
              <span>SA Terms &amp; POPIA</span>
            </button>
            {data?.billingProfile && (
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
                  {data.billingProfile.autoBillingEnabled ? 'Pause Auto-Renewal' : 'Resume Auto-Renewal'}
                </span>
              </button>
            )}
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
                  : hasLiveGateway
                  ? `Pay / Renew via PayFast (R${currentPlanPrice.toLocaleString()})`
                  : `Submit EFT Renewal (R${currentPlanPrice.toLocaleString()})`}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setShowMandateForm((v) => !v)}
              className="px-3 py-1.5 rounded border border-neutral-300 hover:border-[#4CAF50] text-[#222528] font-semibold cursor-pointer"
            >
              {data?.billingProfile ? (showMandateForm ? 'Close Form' : 'Update Billing Profile') : 'Register Billing Mandate'}
            </button>
          </div>
        </div>

        {showEftPanel && (
          <div className="p-4 rounded-md bg-amber-50 border border-amber-300 space-y-3 text-xs">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-bold text-[#222528]">
                  {pendingUpgradePlanId
                    ? `Submit Bank EFT Reference for Package Upgrade (${pendingUpgradePlanId})`
                    : 'Submit Bank EFT Reference for Subscription Renewal'}
                </div>
                <p className="text-[11px] text-amber-900 mt-0.5">
                  Transfer the exact amount to the Master Settlement Bank below, then enter your bank EFT deposit reference. Your payment remains{' '}
                  <strong>PENDING_VERIFICATION</strong> until confirmed by the Master Owner.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowEftPanel(false);
                  setPendingUpgradePlanId(null);
                }}
                className="text-xs text-neutral-600 hover:text-black font-semibold cursor-pointer"
              >
                Close
              </button>
            </div>
            {data?.masterSettlementBank && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-2.5 rounded bg-white border border-amber-200 text-[11px]">
                <div>
                  <span className="text-neutral-500 block">Bank</span>
                  <strong>{data.masterSettlementBank.bankName}</strong>
                </div>
                <div>
                  <span className="text-neutral-500 block">Account Holder</span>
                  <strong>{data.masterSettlementBank.accountHolderName}</strong>
                </div>
                <div>
                  <span className="text-neutral-500 block">Branch Code</span>
                  <strong className="font-mono">{data.masterSettlementBank.branchCode}</strong>
                </div>
                <div>
                  <span className="text-neutral-500 block">Account (Masked)</span>
                  <strong className="font-mono">{data.masterSettlementBank.accountNumberMasked}</strong>
                </div>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                maxLength={36}
                value={eftProofRef}
                onChange={(e) => setEftProofRef(e.target.value.toUpperCase())}
                placeholder="Enter Bank EFT Proof Reference (6–36 chars)"
                className="flex-1 min-w-[220px] px-3 py-2 border border-neutral-300 rounded bg-white font-mono"
              />
              <button
                type="button"
                disabled={payingNow || Boolean(upgradingId)}
                onClick={() => {
                  if (pendingUpgradePlanId) {
                    void handleSelectPlan(pendingUpgradePlanId, false, eftProofRef);
                  } else {
                    void handlePayNow(eftProofRef);
                  }
                }}
                className="px-4 py-2 rounded bg-[#222528] hover:bg-[#2E3338] text-white font-semibold cursor-pointer disabled:opacity-60"
              >
                {payingNow || upgradingId ? 'Submitting...' : 'Submit EFT for Master Verification'}
              </button>
            </div>
          </div>
        )}

        {data?.billingProfile ? (
          <div className="space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 bg-neutral-50 border border-neutral-200 rounded-md p-3.5">
              <div>
                <div className="text-[11px] text-neutral-500">Registered Payment Method</div>
                <div className="font-semibold text-[#222528] mt-0.5 tabular-nums">
                  {data.billingProfile.bankName || data.billingProfile.brandOrBank}
                  {data.billingProfile.accountNumberMasked
                    ? ` · ${data.billingProfile.accountNumberMasked}`
                    : data.billingProfile.last4
                    ? ` · •••• ${data.billingProfile.last4}`
                    : ''}
                </div>
                <div className="text-[10px] text-neutral-500">
                  {data.billingProfile.holderName}
                  {data.billingProfile.branchCode ? ` · Branch ${data.billingProfile.branchCode}` : ''}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-neutral-500">Auto-Renewal &amp; Mandate Ref</div>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                  <span
                    className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold ${
                      data.billingProfile.autoBillingEnabled
                        ? 'bg-green-100 text-green-800'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {data.billingProfile.autoBillingEnabled ? 'AUTO-RENEW ACTIVE' : 'PAUSED'}
                  </span>
                  <span className="font-mono text-[10px] text-neutral-600">
                    {data.billingProfile.mandateReference}
                  </span>
                </div>
                <div className="text-[10px] text-neutral-500 mt-0.5 tabular-nums">
                  Renewal day {data.billingProfile.billingDayOfMonth} ({currentInterval})
                </div>
              </div>
              <div>
                <div className="text-[11px] text-neutral-500">Next Scheduled Billing</div>
                <div className="font-semibold text-[#222528] mt-0.5 tabular-nums">
                  {sub?.nextBillingDate
                    ? new Date(sub.nextBillingDate).toLocaleDateString()
                    : data.billingProfile.nextBillingDate}
                </div>
                <div className="text-[10px] text-neutral-500">
                  Cycle fee: R
                  {currentPlan
                    ? getPlanDisplayPrice(currentPlan, currentInterval).toLocaleString()
                    : 0}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-neutral-500">Tax Invoices &amp; Contact</div>
                <div className="font-semibold text-[#222528] mt-0.5 truncate">
                  {data.billingProfile.billingEmail}
                </div>
                <div className="text-[10px] text-neutral-500 tabular-nums">
                  Last billed:{' '}
                  {data.billingProfile.lastBilledAt
                    ? new Date(data.billingProfile.lastBilledAt).toLocaleDateString()
                    : 'Pending cycle'}
                </div>
              </div>
            </div>

            {data.billingProfile.bankReverificationRequired && (
              <div className="px-3.5 py-2.5 rounded-md bg-amber-50 border border-amber-300 text-amber-950 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <span>
                    <strong>Bank Mandate Re-Confirmation Needed:</strong> Your masked account summary (
                    {data.billingProfile.accountNumberMasked || `•••• ${data.billingProfile.last4}`}) remains preserved, but encrypted bank details require re-entry under the active security key. Your current subscription access is unaffected.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowMandateForm(true)}
                  className="px-2.5 py-1 rounded bg-amber-700 hover:bg-amber-800 text-white font-semibold cursor-pointer"
                >
                  Re-Confirm Bank Details
                </button>
              </div>
            )}

            {data.billingProfile.legalConsent && (
              <div className="px-3.5 py-2.5 rounded-md bg-green-50 border border-green-200 text-green-900 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#2E7D32] shrink-0" />
                  <span>
                    <strong>SA Legal Consent &amp; POPIA Mandate Recorded:</strong> Accepted by{' '}
                    {data.billingProfile.legalConsent.acceptedByName} (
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
                  <span>View Agreement</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="p-3.5 rounded-md bg-amber-50 border border-amber-200 text-amber-900 flex flex-wrap items-center justify-between gap-2">
            <span>
              No billing mandate details stored yet. Register your SA bank account or authorise PayFast renewal billing below.
            </span>
            {!showMandateForm && (
              <button
                type="button"
                onClick={() => setShowMandateForm(true)}
                className="px-3 py-1.5 rounded bg-[#4CAF50] text-white font-semibold cursor-pointer"
              >
                Register Billing Mandate
              </button>
            )}
          </div>
        )}

        {company && company.id !== 'comp-master' && (
          <div className="p-3.5 rounded-md bg-neutral-50 border border-neutral-200 flex flex-wrap items-center justify-between gap-3 text-[11px]">
            <div className="text-neutral-600 max-w-2xl">
              <strong className="text-[#222528]">Cancellation &amp; 7-Day Grace Policy:</strong>{' '}
              Past-due renewals receive a 7-day grace window with automated PayFast ad-hoc retry before suspension. You can cancel at the end of your paid period or immediately.
            </div>
            {cancelMenuOpen ? (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={cancelingSub}
                  onClick={() => void handleCancelSubscription(false)}
                  className="px-3 py-1.5 rounded bg-amber-600 hover:bg-amber-700 text-white font-semibold cursor-pointer disabled:opacity-60"
                >
                  {cancelingSub ? '...' : 'Cancel at Period End'}
                </button>
                <button
                  type="button"
                  disabled={cancelingSub}
                  onClick={() => void handleCancelSubscription(true)}
                  className="px-3 py-1.5 rounded bg-red-600 hover:bg-red-700 text-white font-semibold cursor-pointer disabled:opacity-60"
                >
                  {cancelingSub ? '...' : 'Cancel & Suspend Now'}
                </button>
                <button
                  type="button"
                  onClick={() => setCancelMenuOpen(false)}
                  className="px-2.5 py-1.5 rounded border border-neutral-300 bg-white text-neutral-700 cursor-pointer"
                >
                  Keep Active
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setCancelMenuOpen(true)}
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
                  Update Subscriber Billing Profile &amp; SA Bank Mandate
                </div>
                <p className="text-[11px] text-neutral-500">
                  Bank account numbers are encrypted with AES-256-GCM at rest. Card details are never collected here — PayFast tokenizes cards during Hosted Checkout.
                </p>
              </div>
              <span className="px-2 py-0.5 rounded bg-green-100 text-green-800 text-[10px] font-bold">
                PCI-DSS &amp; POPIA SEC 19
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <div>
                <label className="block font-semibold text-neutral-700 mb-1">
                  Collection Mandate Type
                </label>
                <select
                  value={methodType}
                  onChange={(e) => setMethodType(e.target.value as PaymentMandateType)}
                  className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                >
                  <option value="EFT_MANDATE">SA Bank Account — EFT Mandate</option>
                  <option value="DEBIT_ORDER">SA Bank Account — DebiCheck / Debit Order</option>
                  <option value="CARD">PayFast Hosted Checkout &amp; Ad-Hoc Token</option>
                </select>
              </div>

              <div>
                <label className="block font-semibold text-neutral-700 mb-1">
                  Account Holder / Authorised Signatory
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
                <div className="p-2.5 rounded bg-white border border-neutral-200 text-[11px] text-neutral-700 flex items-center gap-2">
                  <Lock className="w-4 h-4 text-[#4CAF50] shrink-0" />
                  <span>
                    Click &ldquo;Pay / Renew via PayFast&rdquo; to tokenize your payment method safely on PayFast.
                  </span>
                </div>
              ) : (
                <>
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
                        if (match) setBranchCode(match.branchCode);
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

                  {bankPreset === 'OTHER' && (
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
                      {data?.billingProfile?.accountNumberMasked && (
                        <span className="font-normal text-neutral-500">
                          (Saved: {data.billingProfile.accountNumberMasked})
                        </span>
                      )}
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
                          : 'Enter 9–13 digit account number'
                      }
                      className="w-full px-3 py-2 border border-neutral-300 rounded bg-white font-mono tabular-nums"
                    />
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
                  Renewal Day (1–28)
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

            <div className="p-3.5 rounded-md bg-white border border-neutral-200 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold text-[#222528] flex items-center gap-1.5">
                  <Scale className="w-3.5 h-3.5 text-[#4CAF50]" />
                  <span>South African Legal Consent &amp; POPIA Authority</span>
                </div>
                <button
                  type="button"
                  onClick={() => setTermsModalOpen(true)}
                  className="text-[11px] font-semibold text-[#2E7D32] hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <FileText className="w-3 h-3" />
                  <span>Read Full Agreement ({SA_LEGAL_TERMS_VERSION})</span>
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
                  I accept the South African Terms &amp; Conditions and POPIA Data Processing Notice (POPIA Act 4 of 2013, ECTA Act 25 of 2002 &amp; OHSA).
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
                  I confirm FICA signatory authority and authorise THOR_ISO ESH Compliance to collect subscription renewals on day {billingDay || '1'}.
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
                <span>Enable automated subscription renewal</span>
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
                  {mandateSaving ? 'Saving...' : 'Save Billing Profile'}
                </button>
              </div>
            </div>
          </form>
        )}

        {/* South African 15% VAT Tax Invoices */}
        <div className="pt-2">
          <div className="font-semibold text-[#222528] flex items-center gap-1.5 mb-2">
            <FileText className="w-3.5 h-3.5 text-[#4CAF50]" />
            <span>South African Tax Invoices (15% VAT) ({data?.taxInvoices?.length || 0})</span>
          </div>
          <div className="overflow-x-auto border border-neutral-200 rounded">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-neutral-50 border-b border-neutral-200 text-neutral-500">
                  <th className="py-2 px-3 font-semibold">Invoice No.</th>
                  <th className="py-2 px-3 font-semibold">Period</th>
                  <th className="py-2 px-3 font-semibold">Plan</th>
                  <th className="py-2 px-3 font-semibold text-right">Subtotal (Excl. VAT)</th>
                  <th className="py-2 px-3 font-semibold text-right">VAT (15%)</th>
                  <th className="py-2 px-3 font-semibold text-right">Total</th>
                  <th className="py-2 px-3 font-semibold">Status</th>
                  <th className="py-2 px-3 font-semibold text-right">Receipt</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {!data?.taxInvoices || data.taxInvoices.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-5 text-center text-neutral-500">
                      No VAT tax invoices issued yet.
                    </td>
                  </tr>
                ) : (
                  data.taxInvoices.map((inv) => (
                    <tr key={inv.id} className="hover:bg-neutral-50/70">
                      <td className="py-2 px-3 font-mono text-[11px] font-semibold text-[#222528]">
                        {inv.invoiceNumber}
                      </td>
                      <td className="py-2 px-3 text-neutral-600">{inv.periodLabel}</td>
                      <td className="py-2 px-3 text-neutral-700">
                        {inv.planName} ({inv.billingInterval})
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums text-neutral-600">
                        {inv.currency}
                        {(inv.subtotalCents / 100).toFixed(2)}
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums text-neutral-600">
                        {inv.currency}
                        {(inv.vatCents / 100).toFixed(2)}
                      </td>
                      <td className="py-2 px-3 text-right font-bold tabular-nums text-[#222528]">
                        {inv.currency}
                        {(inv.totalCents / 100).toFixed(2)}
                      </td>
                      <td className="py-2 px-3">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold ${
                            inv.status === 'PAID'
                              ? 'bg-green-100 text-green-800'
                              : inv.status === 'FAILED' || inv.status === 'VOID'
                              ? 'bg-red-100 text-red-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {inv.status}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            void downloadWithAuth(
                              `/api/subscription/invoices/${encodeURIComponent(inv.id)}/download`,
                              `${inv.invoiceNumber}.txt`
                            ).catch((err) =>
                              setError(err instanceof Error ? err.message : 'Download failed')
                            )
                          }
                          className="px-2 py-1 rounded border border-neutral-300 hover:border-[#4CAF50] text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Download className="w-3 h-3 text-[#4CAF50]" />
                          <span>Tax Invoice</span>
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Payment Transactions History */}
        <div className="pt-2">
          <div className="font-semibold text-[#222528] flex items-center gap-1.5 mb-2">
            <Receipt className="w-3.5 h-3.5 text-[#4CAF50]" />
            <span>Payment Transactions ({data?.transactions?.length || 0})</span>
          </div>
          <div className="overflow-x-auto border border-neutral-200 rounded">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-neutral-50 border-b border-neutral-200 text-neutral-500">
                  <th className="py-2 px-3 font-semibold">Invoice / Payment Ref</th>
                  <th className="py-2 px-3 font-semibold">Period</th>
                  <th className="py-2 px-3 font-semibold">Package</th>
                  <th className="py-2 px-3 font-semibold">Method / Proof</th>
                  <th className="py-2 px-3 font-semibold text-right">Amount</th>
                  <th className="py-2 px-3 font-semibold">Status</th>
                  <th className="py-2 px-3 font-semibold text-right">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {!data?.transactions || data.transactions.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-5 text-center text-neutral-500">
                      No payment transactions recorded yet.
                    </td>
                  </tr>
                ) : (
                  data.transactions.map((tx) => (
                    <tr key={tx.id} className="hover:bg-neutral-50/70">
                      <td className="py-2 px-3 font-mono text-[11px] font-semibold text-[#222528]">
                        <div>{tx.invoiceNumber}</div>
                        {tx.paymentReference && (
                          <div className="text-[10px] text-neutral-500">Ref: {tx.paymentReference}</div>
                        )}
                      </td>
                      <td className="py-2 px-3 text-neutral-600">{tx.periodLabel}</td>
                      <td className="py-2 px-3 text-neutral-700">{tx.planName}</td>
                      <td className="py-2 px-3 text-neutral-600">
                        <div>{tx.paymentMethodSummary}</div>
                        {tx.eftProofReference && (
                          <div className="text-[10px] text-blue-700 font-mono">
                            EFT Proof: {tx.eftProofReference}
                          </div>
                        )}
                        {tx.status === 'PENDING_VERIFICATION' && (
                          <div className="mt-1 flex items-center gap-1.5">
                            <input
                              type="text"
                              maxLength={36}
                              value={inlineEftRefByTx[tx.id] || ''}
                              onChange={(e) =>
                                setInlineEftRefByTx((prev) => ({
                                  ...prev,
                                  [tx.id]: e.target.value.toUpperCase(),
                                }))
                              }
                              placeholder="Update EFT ref"
                              className="px-2 py-1 text-[10px] border border-neutral-300 rounded font-mono bg-white w-28"
                            />
                            <button
                              type="button"
                              disabled={submittingProofTxId === tx.id}
                              onClick={() => void handleSubmitInlineEftProof(tx)}
                              className="px-2 py-1 text-[10px] rounded bg-[#222528] text-white font-semibold cursor-pointer disabled:opacity-50"
                            >
                              {submittingProofTxId === tx.id ? '...' : 'Attach EFT'}
                            </button>
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-3 text-right font-bold text-[#222528] tabular-nums">
                        {tx.currency}
                        {tx.amount.toLocaleString()}
                      </td>
                      <td className="py-2 px-3">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold ${
                            tx.status === 'FAILED'
                              ? 'bg-red-100 text-red-800'
                              : tx.status === 'PENDING_VERIFICATION'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-green-100 text-green-800'
                          }`}
                        >
                          {tx.status === 'TRIAL_CONVERTED'
                            ? 'TRIAL CONVERTED'
                            : tx.status === 'PENDING_VERIFICATION'
                            ? 'AWAITING VERIFICATION'
                            : tx.status}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right text-neutral-500 tabular-nums">
                        {tx.billingDate}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Immutable Subscription Audit History */}
        {data?.history && data.history.length > 0 && (
          <div className="pt-2">
            <div className="font-semibold text-[#222528] flex items-center gap-1.5 mb-2">
              <History className="w-3.5 h-3.5 text-[#4CAF50]" />
              <span>Subscription Lifecycle Audit Trail ({data.history.length})</span>
            </div>
            <div className="border border-neutral-200 rounded divide-y divide-neutral-100 max-h-56 overflow-y-auto">
              {data.history.map((h) => (
                <div
                  key={h.id}
                  className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                >
                  <div>
                    <span className="font-mono font-bold text-[#222528]">{h.eventType}</span>
                    {h.fromPlanId || h.toPlanId ? (
                      <span className="ml-2 text-neutral-600">
                        {h.fromPlanId || '—'} → {h.toPlanId || '—'}
                      </span>
                    ) : null}
                    {h.note && <span className="ml-2 text-neutral-500">· {h.note}</span>}
                  </div>
                  <span className="text-neutral-400 tabular-nums">
                    {new Date(h.createdAt).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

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
