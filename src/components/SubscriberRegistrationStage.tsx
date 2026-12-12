import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  CreditCard,
  FileText,
  KeyRound,
  Landmark,
  Lock,
  Mail,
  Receipt,
  Scale,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api';
import {
  detectCardNetwork,
  isValidLuhn,
  validateCardExpiry,
  validateCvv,
} from '../lib/cardValidation';
import { SA_BANK_PRESETS, SA_LEGAL_TERMS_VERSION } from '../data/southAfricaLegalTerms';
import { LegalTermsModal } from './LegalTermsModal';
import { BrandLogo } from './BrandLogo';
import type {
  BankAccountType,
  BillingTransaction,
  Company,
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

interface SubscribeRegisterResponse {
  token: string;
  user: UserAccount;
  company: Company;
  plan: SubscriptionPlanInfo;
  billingProfile: SubscriberBillingProfile;
  transaction: BillingTransaction;
  payout: PayoutTransfer;
}

type StageStep = 1 | 2 | 3 | 4;

export const SubscriberRegistrationStage: React.FC<SubscriberRegistrationStageProps> = ({
  onEnterPortal,
  onSwitchToSignIn,
}) => {
  const [step, setStep] = useState<StageStep>(1);
  const [plans, setPlans] = useState<SubscriptionPlanInfo[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);

  // Step 1: Subscriber Details, Credentials & Company
  const [fullName, setFullName] = useState('');
  const [jobTitle, setJobTitle] = useState('SHE Manager / Company Admin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [registrationNumber, setRegistrationNumber] = useState('');
  const [industry, setIndustry] = useState('Construction & Civil Engineering');

  // Step 2: Mandatory Monthly Package Selection
  const [selectedPlanId, setSelectedPlanId] = useState<SubscriptionPlanId>('BASIC');

  // Step 3: Payment Account, SA T&Cs + POPIA Consent
  const [methodType, setMethodType] = useState<PaymentMandateType>('DEBIT_ORDER');
  const [holderName, setHolderName] = useState('');
  const [bankPreset, setBankPreset] = useState(SA_BANK_PRESETS[0].name);
  const [customBankName, setCustomBankName] = useState('');
  const [branchCode, setBranchCode] = useState(SA_BANK_PRESETS[0].branchCode);
  const [accountType, setAccountType] = useState<BankAccountType>('BUSINESS_CURRENT');
  const [accountNumber, setAccountNumber] = useState('');
  const [cardNumber, setCardNumber] = useState('');
  const [cvv, setCvv] = useState('');
  const [expiryMonth, setExpiryMonth] = useState('12');
  const [expiryYear, setExpiryYear] = useState('2028');
  const [billingEmail, setBillingEmail] = useState('');
  const [billingDay, setBillingDay] = useState('1');
  const [autoRenewEnabled, setAutoRenewEnabled] = useState(true);
  const [acceptTermsAndPopia, setAcceptTermsAndPopia] = useState(false);
  const [acceptDebitOrderMandate, setAcceptDebitOrderMandate] = useState(false);
  const [termsModalOpen, setTermsModalOpen] = useState(false);

  // Step 4: Completed Credentials & Paid Receipt
  const [receipt, setReceipt] = useState<SubscribeRegisterResponse | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setPlansLoading(true);
    void apiFetch<{ plans: SubscriptionPlanInfo[] }>('/api/plans')
      .then((res) => {
        if (!active) return;
        setPlans(res.plans || []);
        if (res.plans?.length && !res.plans.some((p) => p.id === selectedPlanId)) {
          setSelectedPlanId(res.plans[0].id);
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
    return () => {
      active = false;
    };
  }, []);

  const selectedPlan = plans.find((p) => p.id === selectedPlanId) || plans[0] || null;

  const pwChecks = {
    length: password.length >= 8,
    upper: /[A-Z]/.test(password),
    lower: /[a-z]/.test(password),
    digit: /[0-9]/.test(password),
    special: /[^A-Za-z0-9]/.test(password),
  };
  const passwordStrong =
    pwChecks.length && pwChecks.upper && pwChecks.lower && pwChecks.digit && pwChecks.special;

  function validateStep1(): string | null {
    if (fullName.trim().length < 2) return 'Enter your full name (at least 2 characters).';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      return 'Enter a valid email address for your login credentials.';
    }
    if (companyName.trim().length < 2) return 'Enter your company or organisation legal name.';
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
      setError('Select a monthly subscription package to continue.');
      return;
    }
    setError('');
    setStep(3);
  }

  async function handleCompleteSubscriptionAndRegister(e: React.FormEvent) {
    e.preventDefault();
    setError('');

    if (!selectedPlan) {
      setError('Select a monthly subscription package first.');
      return;
    }
    if (!acceptTermsAndPopia || !acceptDebitOrderMandate) {
      setError(
        'Please accept both the South African Terms & Conditions (POPIA Notice) and Automated Payment Mandate before paying.'
      );
      return;
    }

    const resolvedBankName =
      methodType === 'CARD'
        ? customBankName.trim() || detectCardNetwork(cardNumber)
        : bankPreset === 'OTHER'
        ? customBankName.trim()
        : bankPreset;

    const cleanCardDigits = cardNumber.replace(/\D/g, '');
    if (methodType === 'CARD') {
      if (!isValidLuhn(cleanCardDigits)) {
        setError('Enter a valid 13–19 digit corporate card number (failed Luhn verification).');
        return;
      }
      const expCheck = validateCardExpiry(expiryMonth, expiryYear);
      if (!expCheck.valid) {
        setError(expCheck.reason || 'Valid card expiry month and year are required.');
        return;
      }
      const cvvCheck = validateCvv(cvv, cleanCardDigits);
      if (!cvvCheck.valid) {
        setError(cvvCheck.reason || 'Valid 3–4 digit CVV/CVC security code is required for card verification.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const res = await apiFetch<SubscribeRegisterResponse>('/api/auth/subscribe-register', {
        method: 'POST',
        body: JSON.stringify({
          name: fullName.trim(),
          email: email.trim().toLowerCase(),
          password,
          jobTitle: jobTitle.trim(),
          companyName: companyName.trim(),
          registrationNumber: registrationNumber.trim(),
          industry: industry.trim(),
          planId: selectedPlan.id,
          paymentMethodType: methodType,
          holderName: holderName.trim(),
          bankName: resolvedBankName,
          brandOrBank: resolvedBankName,
          branchCode: methodType === 'CARD' ? '' : branchCode.trim(),
          accountType: methodType === 'CARD' ? 'BUSINESS_CURRENT' : accountType,
          accountNumber: methodType === 'CARD' ? '' : accountNumber.replace(/\D/g, ''),
          cardNumber: methodType === 'CARD' ? cleanCardDigits : '',
          cvv: methodType === 'CARD' ? cvv.trim() : '',
          expiryMonth: methodType === 'CARD' ? expiryMonth.trim() : '',
          expiryYear: methodType === 'CARD' ? expiryYear.trim() : '',
          billingEmail: (billingEmail || email).trim().toLowerCase(),
          billingDayOfMonth: Number(billingDay || 1),
          autoBillingEnabled: autoRenewEnabled,
          acceptTermsAndPopia,
          acceptDebitOrderMandate,
        }),
      });
      setAccountNumber('');
      setCardNumber('');
      setCvv('');
      setReceipt(res);
      setStep(4);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Subscription payment & registration failed');
    } finally {
      setSubmitting(false);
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
    { id: 3 as const, label: '03. Pay & Activate' },
    { id: 4 as const, label: '04. Credentials Ready' },
  ];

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

      {/* Clean Horizontal Stepper */}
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
        <div className="px-3 py-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-700">
          {error}
        </div>
      )}

      {/* STEP 1: Subscriber Details, Login Credentials & Company Info */}
      {step === 1 && (
        <form onSubmit={handleNextFromStep1} className="space-y-4 text-xs">
          <div>
            <h2 className="text-sm font-bold text-[#222528]">
              Step 1: Register Your Subscriber Details &amp; Login Credentials
            </h2>
            <p className="text-[11px] text-neutral-500 mt-0.5">
              These credentials will unlock your Company Admin portal once your monthly package is selected and paid in Steps 2–3.
            </p>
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
                Company / Organisation Legal Name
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
              <span>Next: Select Monthly Package</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </form>
      )}

      {/* STEP 2: Mandatory Monthly Subscription Package Selection */}
      {step === 2 && (
        <div className="space-y-4 text-xs">
          <div>
            <h2 className="text-sm font-bold text-[#222528]">
              Step 2: Select Your Mandatory Monthly Subscription Package
            </h2>
            <p className="text-[11px] text-neutral-500 mt-0.5">
              Choose the monthly package for <strong>{companyName}</strong>. Active account credentials require selecting and paying for your monthly package.
            </p>
          </div>

          {plansLoading ? (
            <div className="py-8 text-center text-neutral-500">
              Loading commercial packages...
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {plans.map((pkg) => {
                const isSelected = selectedPlanId === pkg.id;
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
                          {pkg.monthlyPrice.toLocaleString()}
                        </span>
                        <span className="text-[11px] text-neutral-500">/ month</span>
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
                {selectedPlan.siteRangeLabel}
              </div>
              <div className="font-bold text-[#2E7D32] tabular-nums">
                Due Today for Month 1: {selectedPlan.currency}
                {selectedPlan.monthlyPrice.toLocaleString()}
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
              <span>Next: Pay {selectedPlan ? `${selectedPlan.currency}${selectedPlan.monthlyPrice.toLocaleString()}` : ''} &amp; Activate</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* STEP 3: Payment Registration, SA Terms + POPIA & Immediate Payment */}
      {step === 3 && selectedPlan && (
        <form onSubmit={handleCompleteSubscriptionAndRegister} className="space-y-3.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-[#222528]">
                Step 3: Pay for {selectedPlan.name} &amp; Activate Credentials
              </h2>
              <p className="text-[11px] text-neutral-500 mt-0.5">
                Complete your monthly payment ({selectedPlan.currency}
                {selectedPlan.monthlyPrice.toLocaleString()}/month) via your South African bank account or corporate card.
              </p>
            </div>
            <div className="text-right tabular-nums">
              <div className="text-[11px] text-neutral-500">Immediate Month 1 Charge</div>
              <div className="text-base font-bold text-[#2E7D32]">
                {selectedPlan.currency}
                {selectedPlan.monthlyPrice.toLocaleString()}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <div>
              <label className="block font-semibold text-neutral-700 mb-1">
                Payment Method
              </label>
              <select
                value={methodType}
                onChange={(e) => {
                  const next = e.target.value as PaymentMandateType;
                  setMethodType(next);
                  setCvv('');
                  if (next === 'CARD' && !customBankName) {
                    setCustomBankName('Visa Business');
                  }
                }}
                className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white"
              >
                <option value="DEBIT_ORDER">Bank Account — DebiCheck / Debit Order</option>
                <option value="EFT_MANDATE">Bank Account — Automated Monthly EFT</option>
                <option value="CARD">Corporate Card (Visa / Mastercard / Amex)</option>
              </select>
            </div>

            <div>
              <label className="block font-semibold text-neutral-700 mb-1">
                Account / Cardholder Name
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
              <div>
                <label className="block font-semibold text-neutral-700 mb-1">Card Brand / Bank</label>
                <input
                  type="text"
                  required
                  value={customBankName}
                  onChange={(e) => setCustomBankName(e.target.value)}
                  placeholder="Visa Business / Mastercard"
                  className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white"
                />
              </div>
            ) : (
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
            )}

            {methodType !== 'CARD' && bankPreset === 'OTHER' && (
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

            {methodType !== 'CARD' ? (
              <>
                <div>
                  <label className="block font-semibold text-neutral-700 mb-1">Branch Code</label>
                  <input
                    type="text"
                    required
                    value={branchCode}
                    onChange={(e) => setBranchCode(e.target.value.replace(/\s+/g, ''))}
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
                    Bank Account Number (AES-256 Encrypted)
                  </label>
                  <input
                    type="password"
                    required
                    autoComplete="off"
                    value={accountNumber}
                    onChange={(e) => setAccountNumber(e.target.value.replace(/\D/g, ''))}
                    placeholder="6–20 digit account number"
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white font-mono tabular-nums"
                  />
                </div>
              </>
            ) : (
              <>
                <div>
                  <label className="block font-semibold text-neutral-700 mb-1">
                    Card Number (Luhn Verified)
                    {cardNumber.length >= 6 && (
                      <span className="ml-1.5 text-[10px] font-bold text-[#2E7D32]">
                        · {detectCardNetwork(cardNumber)}
                      </span>
                    )}
                  </label>
                  <input
                    type="password"
                    required
                    autoComplete="off"
                    inputMode="numeric"
                    maxLength={19}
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
                    placeholder="13–19 digit card number"
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white font-mono tabular-nums"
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
                      placeholder={detectCardNetwork(cardNumber) === 'Amex' ? '4 digits' : '3 digits'}
                      className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-neutral-700 mb-1">Expiry Month</label>
                    <input
                      type="text"
                      required
                      inputMode="numeric"
                      maxLength={2}
                      value={expiryMonth}
                      onChange={(e) => setExpiryMonth(e.target.value.replace(/\D/g, '').slice(0, 2))}
                      placeholder="MM"
                      className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-neutral-700 mb-1">Expiry Year</label>
                    <input
                      type="text"
                      required
                      inputMode="numeric"
                      maxLength={4}
                      value={expiryYear}
                      onChange={(e) => setExpiryYear(e.target.value.replace(/\D/g, '').slice(0, 4))}
                      placeholder="YYYY"
                      className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white tabular-nums"
                    />
                  </div>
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
                Monthly Renewal Day (1–28)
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
          </div>

          <div className="p-2.5 rounded-md bg-green-50/70 border border-green-200 text-[11px] text-green-900 flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 text-[#2E7D32] shrink-0 mt-0.5" />
            <span>
              {methodType === 'CARD' ? (
                <>
                  <strong>PCI-DSS Req. 3.2 &amp; Cardholder Verification:</strong> Your CVV/CVC security code and full card number are validated ephemerally via Luhn checksum and expiry check for immediate card verification and are <strong>never stored</strong> in the database, backups, or logs.
                </>
              ) : (
                <>
                  <strong>PASA DebiCheck, FICA &amp; POPIA Sec. 19 Compliance:</strong> Your bank account number is encrypted at rest using AES-256-GCM and masked on all statements under NPSA Act 78 of 1998.
                </>
              )}
            </span>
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
                I confirm FICA authorised signatory authority and authorise immediate payment of{' '}
                <strong>
                  {selectedPlan.currency}
                  {selectedPlan.monthlyPrice.toLocaleString()}
                </strong>{' '}
                for Month 1 on {selectedPlan.name} and recurring monthly debit/card verification under the National Payment System Act 78 of 1998, FICA Act 38 of 2001, and PCI-DSS Req. 3.2.
              </span>
            </label>

            <label className="flex items-center gap-2 text-[11px] text-neutral-700 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={autoRenewEnabled}
                onChange={(e) => setAutoRenewEnabled(e.target.checked)}
              />
              <span>Keep automated monthly renewal active on day {billingDay || '1'}</span>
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
              {methodType === 'CARD' ? (
                <CreditCard className="w-4 h-4" />
              ) : (
                <Landmark className="w-4 h-4" />
              )}
              <span>
                {submitting
                  ? 'Processing Payment & Activating...'
                  : `Pay ${selectedPlan.currency}${selectedPlan.monthlyPrice.toLocaleString()} & Create Login Credentials`}
              </span>
            </button>
          </div>
        </form>
      )}

      {/* STEP 4: Executive Welcome Message, Credentials & Paid Receipt Confirmation */}
      {step === 4 && receipt && (
        <div className="space-y-4 text-xs">
          {/* Executive Branded Welcome Banner */}
          <div className="rounded-lg bg-[#222528] text-white p-4 sm:p-5 border border-[#4CAF50]/40 shadow-sm space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <BrandLogo size="lg" className="shadow-md" />
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#81C784]">
                    THOR_ISO ESH Compliance · Account Activated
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

            <div className="pt-3 border-t border-white/10 text-xs text-neutral-200 leading-relaxed space-y-1.5">
              <p>
                Thank you for choosing <strong className="text-white">THOR_ISO ESH Compliance</strong> to govern health, safety, and environmental operations for{' '}
                <strong className="text-white">{receipt.company.name}</strong>. Your corporate workspace, encrypted cloud backup, and login credentials have been provisioned and confirmed paid.
              </p>
              <p className="text-neutral-300">
                Your portal is pre-configured with our <strong className="text-white">122-point SA Construction Regulations 2014 SHE File</strong> framework, automated <strong className="text-white">License To Operate</strong> contractor gating, real-time Lagging &amp; Leading KPI analytics, and POPIA-compliant audit exports.
              </p>
            </div>
          </div>

          {/* Credentials & Paid Invoice Summary */}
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
                Portal Role: <strong className="text-[#222528]">Company Admin</strong>
              </div>
              <div className="text-neutral-600">
                Active Plan:{' '}
                <strong className="text-[#2E7D32]">
                  {receipt.plan.name} ({receipt.plan.siteRangeLabel})
                </strong>
              </div>
            </div>

            <div className="p-3.5 rounded-md border border-neutral-200 bg-neutral-50 space-y-1.5">
              <div className="font-semibold text-[#222528] flex items-center gap-1.5">
                <Receipt className="w-4 h-4 text-[#4CAF50]" />
                <span>Paid Subscription Receipt</span>
              </div>
              <div className="text-neutral-600 tabular-nums">
                Invoice No.:{' '}
                <strong className="font-mono text-[#222528]">{receipt.transaction.invoiceNumber}</strong>
              </div>
              <div className="text-neutral-600 tabular-nums">
                Amount Paid:{' '}
                <strong className="text-[#2E7D32]">
                  {receipt.transaction.currency}
                  {receipt.transaction.amount.toLocaleString()} (PAID)
                </strong>
              </div>
              <div className="text-neutral-600 tabular-nums">
                Next Billing Date: <strong className="text-[#222528]">{receipt.billingProfile.nextBillingDate}</strong>
              </div>
            </div>
          </div>

          {/* Recommended First-Day Onboarding Steps */}
          <div className="p-3.5 rounded-md border border-green-200 bg-green-50/70 space-y-2">
            <div className="font-semibold text-[#222528] flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-[#2E7D32]" />
              <span>Recommended First-Day Setup</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] text-neutral-700">
              <div className="p-2 rounded bg-white border border-green-100">
                <div className="font-semibold text-[#222528]">1. Register Project Site</div>
                <p className="text-neutral-600 mt-0.5">Open Projects Directory to add your construction sites under your active package.</p>
              </div>
              <div className="p-2 rounded bg-white border border-green-100">
                <div className="font-semibold text-[#222528]">2. Allocate SHE Checklists</div>
                <p className="text-neutral-600 mt-0.5">Assign mandatory SHE File items and invite service providers under Admin.</p>
              </div>
              <div className="p-2 rounded bg-white border border-green-100">
                <div className="font-semibold text-[#222528]">3. Monitor Compliance</div>
                <p className="text-neutral-600 mt-0.5">Approve contractor submissions to unlock each site&apos;s License To Operate.</p>
              </div>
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
                try {
                  localStorage.setItem(
                    `thor_welcome_pending:${receipt.user.id}`,
                    JSON.stringify({
                      companyName: receipt.company.name,
                      planName: receipt.plan.name,
                      invoiceNumber: receipt.transaction.invoiceNumber,
                    })
                  );
                } catch {
                  // Ignore storage restrictions
                }
                setAuthToken(receipt.token);
                onEnterPortal(receipt.user);
              }}
              className="py-2 px-4 rounded-md bg-[#4CAF50] hover:bg-[#43A047] text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <span>Enter Admin Portal Now</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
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
