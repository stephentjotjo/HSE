import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Building2,
  CreditCard,
  DollarSign,
  LogOut,
  Menu,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  TrendingUp,
  UserCheck,
  UserCircle,
  Users,
  X,
  AlertTriangle,
  CheckCircle2,
  Pencil,
  SlidersHorizontal,
  Save,
  Landmark,
  ArrowRightLeft,
  ChevronLeft,
  Zap,
  Receipt,
  HardDrive,
  Clock,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { validateSouthAfricanBankAccount } from '../lib/cardValidation';
import { SecondaryViews } from '../components/SecondaryViews';
import { MasterSystemConsole } from '../components/MasterSystemConsole';
import { BrandLogo } from '../components/BrandLogo';
import type { CloudSyncProps } from '../App';
import type {
  BankAccountType,
  MasterFinanceAccountRow,
  MasterFinanceCompanyRow,
  MasterFinanceData,
  OwnerBankAccountSummary,
  PayoutSchedule,
  SubscriptionPlanId,
  SubscriptionPlanInfo,
  UserAccount,
} from '../types/she';

export type MasterFinanceRoute =
  | 'finance'
  | 'banking'
  | 'plans'
  | 'companies'
  | 'accounts'
  | 'system'
  | 'profile';

interface MasterFinanceFrontendProps {
  user: UserAccount;
  onLogout: () => void;
  onUserUpdated: (user: UserAccount) => void;
  lastSyncAt: string;
  liveRevision?: number;
  cloudSync: CloudSyncProps;
}

const SA_BANK_PRESETS: { name: string; branchCode: string }[] = [
  { name: 'FNB (First National Bank)', branchCode: '250655' },
  { name: 'Standard Bank', branchCode: '051001' },
  { name: 'Absa Bank', branchCode: '632005' },
  { name: 'Nedbank', branchCode: '198765' },
  { name: 'Capitec Business', branchCode: '470010' },
  { name: 'Investec Bank', branchCode: '580105' },
  { name: 'TymeBank', branchCode: '678910' },
  { name: 'Discovery Bank', branchCode: '679000' },
];

export const MasterFinanceFrontend: React.FC<MasterFinanceFrontendProps> = ({
  user,
  onLogout,
  onUserUpdated,
  lastSyncAt,
  liveRevision = 0,
  cloudSync,
}) => {
  const [activeTab, setActiveTab] = useState<MasterFinanceRoute>('finance');
  const [tabHistory, setTabHistory] = useState<MasterFinanceRoute[]>([]);
  const [mobileOpen, setMobileOpen] = useState(false);

  function selectTab(next: MasterFinanceRoute) {
    if (next !== activeTab) {
      setTabHistory((prev) => [...prev.slice(-19), activeTab]);
    }
    setActiveTab(next);
    setMobileOpen(false);
  }

  function handleBackTab() {
    const previous = tabHistory[tabHistory.length - 1];
    const target: MasterFinanceRoute = previous && previous !== activeTab ? previous : 'finance';
    setTabHistory((prev) => (prev.length > 0 ? prev.slice(0, -1) : []));
    setActiveTab(target);
  }

  const [data, setData] = useState<MasterFinanceData | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  // Company filters & two-step delete
  const [companyQuery, setCompanyQuery] = useState('');
  const [companyFilter, setCompanyFilter] = useState<
    'ALL' | 'ACTIVE' | 'TRIAL' | 'PENDING_PAYMENT' | 'CANCELLED' | 'SUSPENDED'
  >('ALL');
  const [confirmDeleteCompanyId, setConfirmDeleteCompanyId] = useState<string | null>(null);

  // User account filters & two-step delete
  const [accountQuery, setAccountQuery] = useState('');
  const [accountRoleFilter, setAccountRoleFilter] = useState<'ALL' | 'ADMIN' | 'CONTRACTOR'>('ALL');
  const [accountStatusFilter, setAccountStatusFilter] = useState<'ALL' | 'ACTIVE' | 'SUSPENDED'>('ALL');
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState<string | null>(null);

  // Add subscriber company drawer/form
  const [showAddCompany, setShowAddCompany] = useState(false);
  const [newCompanyName, setNewCompanyName] = useState('');
  const [newCompanyReg, setNewCompanyReg] = useState('');
  const [newCompanyIndustry, setNewCompanyIndustry] = useState('Construction & Engineering');
  const [newCompanyPlan, setNewCompanyPlan] = useState<SubscriptionPlanId>('STANDARD');
  const [newCompanyTrial, setNewCompanyTrial] = useState(true);
  const [newAdminName, setNewAdminName] = useState('');
  const [newAdminEmail, setNewAdminEmail] = useState('');
  const [newAdminPassword, setNewAdminPassword] = useState('');

  // Package & Subscription Rights Editor
  const [editingPlanId, setEditingPlanId] = useState<SubscriptionPlanId | null>(null);
  const [draftPlanName, setDraftPlanName] = useState('');
  const [draftMonthlyPrice, setDraftMonthlyPrice] = useState('250');
  const [draftUnlimited, setDraftUnlimited] = useState(false);
  const [draftMaxSites, setDraftMaxSites] = useState('5');
  const [draftSiteRangeLabel, setDraftSiteRangeLabel] = useState('');
  const [draftDescription, setDraftDescription] = useState('');
  const [draftFeaturesText, setDraftFeaturesText] = useState('');

  // Settlement Bank Account Form State
  const [bankHolderName, setBankHolderName] = useState('');
  const [bankName, setBankName] = useState('FNB (First National Bank)');
  const [bankCustomName, setBankCustomName] = useState('');
  const [bankBranchCode, setBankBranchCode] = useState('250655');
  const [bankAccountNumber, setBankAccountNumber] = useState('');
  const [bankAccountType, setBankAccountType] = useState<BankAccountType>('BUSINESS_CURRENT');
  const [bankSwiftCode, setBankSwiftCode] = useState('');
  const [bankRefPrefix, setBankRefPrefix] = useState('THOR');
  const [bankPayoutSchedule, setBankPayoutSchedule] = useState<PayoutSchedule>('IMMEDIATE');
  const [bankMinPayout, setBankMinPayout] = useState('0');
  const [bankAutoTransfer, setBankAutoTransfer] = useState(true);
  const [bankFormSeeded, setBankFormSeeded] = useState(false);

  const loadFinance = useCallback(async () => {
    setError('');
    try {
      const res = await apiFetch<MasterFinanceData>('/api/master/finance');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load owner finance administration data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFinance();
  }, [loadFinance, liveRevision]);

  useEffect(() => {
    const bank = data?.ownerBankAccount;
    if (bank && !bankFormSeeded) {
      setBankHolderName(bank.accountHolderName);
      const isPreset = SA_BANK_PRESETS.some((p) => p.name === bank.bankName);
      if (isPreset) {
        setBankName(bank.bankName);
        setBankCustomName('');
      } else {
        setBankName('OTHER');
        setBankCustomName(bank.bankName);
      }
      setBankBranchCode(bank.branchCode);
      setBankAccountType(bank.accountType);
      setBankSwiftCode(bank.swiftCode || '');
      setBankRefPrefix(bank.referencePrefix || 'THOR');
      setBankPayoutSchedule(bank.payoutSchedule);
      setBankMinPayout(String(bank.minimumPayoutAmount ?? 0));
      setBankAutoTransfer(bank.autoTransferEnabled);
      setBankFormSeeded(true);
    }
  }, [data?.ownerBankAccount, bankFormSeeded]);

  function flashNotice(msg: string) {
    setNotice(msg);
    setTimeout(() => setNotice(''), 5500);
  }

  function startEditingPlan(plan: SubscriptionPlanInfo) {
    setEditingPlanId(plan.id);
    setDraftPlanName(plan.name);
    setDraftMonthlyPrice(String(plan.monthlyPrice));
    setDraftUnlimited(plan.maxSites === null);
    setDraftMaxSites(plan.maxSites === null ? '' : String(plan.maxSites));
    setDraftSiteRangeLabel(plan.siteRangeLabel);
    setDraftDescription(plan.description);
    setDraftFeaturesText(plan.features.join('\n'));
    selectTab('plans');
  }

  async function handleSavePlan(e: React.FormEvent) {
    e.preventDefault();
    if (!editingPlanId) return;
    setBusyId(`plan-${editingPlanId}`);
    setError('');
    try {
      const features = draftFeaturesText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      const parsedPrice = Number(draftMonthlyPrice);
      const maxSitesPayload = draftUnlimited ? null : Number(draftMaxSites);

      const res = await apiFetch<{ plan: SubscriptionPlanInfo }>(`/api/master/plans/${editingPlanId}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: draftPlanName.trim(),
          monthlyPrice: parsedPrice,
          maxSites: maxSitesPayload,
          siteRangeLabel: draftSiteRangeLabel.trim(),
          description: draftDescription.trim(),
          features,
        }),
      });
      setEditingPlanId(null);
      await loadFinance();
      flashNotice(
        `Saved ${res.plan.name} (R${res.plan.monthlyPrice.toLocaleString()}/mo · ${res.plan.siteRangeLabel}) and synced live to all user accounts.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save subscription package');
    } finally {
      setBusyId(null);
    }
  }

  async function handleSaveBankAccount(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    const resolvedBankName = bankName === 'OTHER' ? bankCustomName.trim() : bankName;
    if (bankAccountNumber.trim() || !data?.ownerBankAccount) {
      const bankCheck = validateSouthAfricanBankAccount({
        bankName: resolvedBankName,
        branchCode: bankBranchCode.trim(),
        accountNumber: bankAccountNumber.trim(),
      });
      if (!bankCheck.valid) {
        setError(bankCheck.reason || 'Please enter a valid South African settlement bank account.');
        return;
      }
    } else if (!/^\d{6}$/.test(bankBranchCode.trim())) {
      setError('South African branch / universal routing code must be exactly 6 digits.');
      return;
    }

    setBusyId('save-bank');
    try {
      const res = await apiFetch<{
        ownerBankAccount: OwnerBankAccountSummary;
        settledPendingCount: number;
        settledPendingAmount: number;
      }>('/api/master/bank-account', {
        method: 'PUT',
        body: JSON.stringify({
          accountHolderName: bankHolderName.trim(),
          bankName: resolvedBankName,
          branchCode: bankBranchCode.trim(),
          accountNumber: bankAccountNumber.trim(),
          accountType: bankAccountType,
          swiftCode: bankSwiftCode.trim(),
          referencePrefix: bankRefPrefix.trim(),
          payoutSchedule: bankPayoutSchedule,
          minimumPayoutAmount: Number(bankMinPayout || 0),
          autoTransferEnabled: bankAutoTransfer,
        }),
      });
      setBankAccountNumber('');
      await loadFinance();
      const extra =
        res.settledPendingCount > 0
          ? ` Settled ${res.settledPendingCount} queued payout(s) totaling ${currency}${res.settledPendingAmount.toLocaleString()}.`
          : '';
      flashNotice(
        `Registered settlement bank ${res.ownerBankAccount.bankName} (${res.ownerBankAccount.accountNumberMasked}).${extra}`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save settlement bank account');
    } finally {
      setBusyId(null);
    }
  }

  async function handleConfirmTransaction(txId: string) {
    setBusyId(`tx-${txId}`);
    setError('');
    try {
      const res = await apiFetch<{ message?: string }>(
        `/api/master/finance/transactions/${txId}/confirm`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      await loadFinance();
      flashNotice(
        res.message || 'Payment confirmed. Subscriber company & users are now active.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to confirm payment transaction');
    } finally {
      setBusyId(null);
    }
  }

  async function handleRejectTransaction(txId: string) {
    setBusyId(`tx-${txId}`);
    setError('');
    try {
      const res = await apiFetch<{ message?: string }>(
        `/api/master/finance/transactions/${txId}/reject`,
        {
          method: 'POST',
          body: JSON.stringify({
            reason: 'EFT/payment funds not received in settlement bank account',
          }),
        }
      );
      await loadFinance();
      flashNotice(res.message || 'Payment rejected and transaction marked FAILED.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reject payment transaction');
    } finally {
      setBusyId(null);
    }
  }

  async function handleRunBillingCycle(forceChargeActive: boolean, targetCompanyId?: string) {
    setBusyId(targetCompanyId ? `charge-${targetCompanyId}` : 'run-billing');
    setError('');
    try {
      const res = await apiFetch<{
        billedCount: number;
        convertedTrialsCount: number;
        pastDueCount: number;
        collectedAmount: number;
        transferredAmount: number;
      }>('/api/master/billing/run', {
        method: 'POST',
        body: JSON.stringify({ forceChargeActive, companyId: targetCompanyId }),
      });
      await loadFinance();
      if (res.billedCount === 0 && res.pastDueCount === 0) {
        flashNotice('Billing check completed: no subscriber invoices were due right now.');
      } else {
        flashNotice(
          `Billing cycle processed ${res.billedCount} collection(s) (${currency}${res.collectedAmount.toLocaleString()}), converted ${res.convertedTrialsCount} trial(s), and auto-transferred ${currency}${res.transferredAmount.toLocaleString()} to your bank.`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Automated billing cycle failed');
    } finally {
      setBusyId(null);
    }
  }

  async function handleSettlePendingPayouts() {
    setBusyId('settle-payouts');
    setError('');
    try {
      const res = await apiFetch<{ settledCount: number; settledAmount: number }>(
        '/api/master/payouts/settle',
        { method: 'POST' }
      );
      await loadFinance();
      if (res.settledCount === 0) {
        flashNotice('All collected funds have already been transferred.');
      } else {
        flashNotice(
          `Transferred ${res.settledCount} pending payout(s) totaling ${currency}${res.settledAmount.toLocaleString()} to your registered bank account.`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to settle pending funds');
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleCompanyStatus(comp: MasterFinanceCompanyRow) {
    setBusyId(comp.id);
    setError('');
    const nextStatus = comp.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    try {
      await apiFetch(`/api/master/companies/${comp.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      await loadFinance();
      flashNotice(
        nextStatus === 'SUSPENDED'
          ? `${comp.name} suspended. Active user sessions for this company were revoked.`
          : `${comp.name} reactivated.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update company status');
    } finally {
      setBusyId(null);
    }
  }

  async function handleUpdateCompanyBilling(
    comp: MasterFinanceCompanyRow,
    billingStatus: 'ACTIVE' | 'TRIAL' | 'PAST_DUE' | 'CANCELLED'
  ) {
    setBusyId(comp.id);
    setError('');
    try {
      await apiFetch(`/api/master/companies/${comp.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ billingStatus }),
      });
      await loadFinance();
      flashNotice(
        billingStatus === 'CANCELLED'
          ? `Canceled ${comp.name} due to non-payment — company and all subscribed user accounts were automatically suspended while retaining permanent residence until deleted by you.`
          : `Updated billing state for ${comp.name} to ${billingStatus}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update billing state');
    } finally {
      setBusyId(null);
    }
  }

  async function handleUpdateCompanyPlan(
    comp: MasterFinanceCompanyRow,
    subscriptionPlan: SubscriptionPlanId
  ) {
    setBusyId(comp.id);
    setError('');
    try {
      await apiFetch(`/api/master/companies/${comp.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ subscriptionPlan }),
      });
      await loadFinance();
      flashNotice(`Updated ${comp.name} package to ${subscriptionPlan}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update subscription package');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeleteCompany(comp: MasterFinanceCompanyRow) {
    setBusyId(comp.id);
    setError('');
    try {
      await apiFetch(`/api/master/companies/${comp.id}`, { method: 'DELETE' });
      setConfirmDeleteCompanyId(null);
      await loadFinance();
      flashNotice(`Permanently deleted ${comp.name} and its subscribed user accounts.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete company');
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleUserStatus(acct: MasterFinanceAccountRow) {
    setBusyId(acct.id);
    setError('');
    const nextStatus = acct.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    try {
      await apiFetch(`/api/master/users/${acct.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      await loadFinance();
      flashNotice(
        nextStatus === 'SUSPENDED'
          ? `Account ${acct.email} suspended and active sessions terminated.`
          : `Account ${acct.email} reactivated.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update user status');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeleteUser(acct: MasterFinanceAccountRow) {
    setBusyId(acct.id);
    setError('');
    try {
      await apiFetch(`/api/master/users/${acct.id}`, { method: 'DELETE' });
      setConfirmDeleteUserId(null);
      await loadFinance();
      flashNotice(`Deleted account ${acct.email}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete account');
    } finally {
      setBusyId(null);
    }
  }

  async function handleCreateSubscriberCompany(e: React.FormEvent) {
    e.preventDefault();
    setBusyId('create-company');
    setError('');
    try {
      await apiFetch('/api/master/companies', {
        method: 'POST',
        body: JSON.stringify({
          name: newCompanyName,
          registrationNumber: newCompanyReg,
          industry: newCompanyIndustry,
          planId: newCompanyPlan,
          startFreeTrial: newCompanyTrial,
          adminName: newAdminName,
          adminEmail: newAdminEmail,
          adminPassword: newAdminPassword,
        }),
      });
      setShowAddCompany(false);
      setNewCompanyName('');
      setNewCompanyReg('');
      setNewAdminName('');
      setNewAdminEmail('');
      setNewAdminPassword('');
      await loadFinance();
      flashNotice('New subscriber company registered and billed in ledger.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create subscriber company');
    } finally {
      setBusyId(null);
    }
  }

  const filteredCompanies = useMemo(() => {
    const list = data?.companies || [];
    const q = companyQuery.trim().toLowerCase();
    return list.filter((c) => {
      if (companyFilter === 'ACTIVE' && (c.status !== 'ACTIVE' || c.billingStatus === 'TRIAL')) return false;
      if (companyFilter === 'TRIAL' && (c.status !== 'ACTIVE' || c.billingStatus !== 'TRIAL')) return false;
      if (companyFilter === 'PENDING_PAYMENT' && c.billingStatus !== 'PENDING_PAYMENT') return false;
      if (companyFilter === 'CANCELLED' && c.billingStatus !== 'CANCELLED') return false;
      if (companyFilter === 'SUSPENDED' && c.status !== 'SUSPENDED') return false;
      if (q) {
        return (
          c.name.toLowerCase().includes(q) ||
          c.registrationNumber.toLowerCase().includes(q) ||
          c.planName.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [data, companyQuery, companyFilter]);

  const pendingVerificationTxs = useMemo(
    () => (data?.billingTransactions || []).filter((t) => t.status === 'PENDING_VERIFICATION'),
    [data?.billingTransactions]
  );

  const filteredAccounts = useMemo(() => {
    const list = data?.accounts || [];
    const q = accountQuery.trim().toLowerCase();
    return list.filter((a) => {
      if (accountRoleFilter !== 'ALL' && a.role !== accountRoleFilter) return false;
      if (accountStatusFilter !== 'ALL' && a.status !== accountStatusFilter) return false;
      if (q) {
        return (
          a.name.toLowerCase().includes(q) ||
          a.email.toLowerCase().includes(q) ||
          a.companyName.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [data, accountQuery, accountRoleFilter, accountStatusFilter]);

  const summary = data?.summary;
  const currency = data?.currency || 'R';

  const navItems: { id: MasterFinanceRoute; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'finance', label: 'Finance Overview', icon: DollarSign },
    { id: 'banking', label: 'Bank & Auto-Payouts', icon: Landmark },
    { id: 'plans', label: 'Packages & Pricing', icon: SlidersHorizontal },
    { id: 'companies', label: 'Subscribed Companies', icon: Building2 },
    { id: 'accounts', label: 'Account Management', icon: Users },
    { id: 'system', label: 'System & Backups', icon: HardDrive },
    { id: 'profile', label: 'Owner Security & 2FA', icon: UserCircle },
  ];

  const sidebarContent = (
    <div className="flex flex-col h-full bg-[#222528] text-white select-none">
      <div className="flex items-center justify-between px-4 py-3.5 border-b border-white/10">
        <div className="flex items-center gap-2.5 min-w-0">
          <BrandLogo size="xs" />
          <div className="min-w-0">
            <div className="font-display font-semibold text-xs tracking-wide truncate">
              THOR-ISO
            </div>
            <div className="text-[10px] text-[#81C784] truncate">MASTER FINANCE</div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          className="lg:hidden p-1 text-neutral-400 hover:text-white cursor-pointer"
          aria-label="Close menu"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav className="flex-1 py-2 text-[13px] space-y-0.5">
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => selectTab(item.id)}
              className={`w-full flex items-center gap-3 px-4 py-2.5 transition-colors cursor-pointer text-left ${
                isActive
                  ? 'bg-[#2E3338] text-white font-semibold border-l-2 border-[#4CAF50]'
                  : 'text-neutral-300 hover:bg-[#2C3034] hover:text-white'
              }`}
            >
              <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-[#4CAF50]' : 'text-neutral-400'}`} />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="border-t border-white/10 p-3.5 bg-[#1B1D1F] space-y-2">
        <div className="text-xs font-semibold text-white truncate">{user.name}</div>
        <div className="text-[11px] text-neutral-400 truncate">{user.email}</div>
        <div className="text-[10px] uppercase tracking-wider text-[#81C784] font-semibold">
          Exclusive Master Owner
        </div>
        <button
          type="button"
          onClick={onLogout}
          className="w-full flex items-center justify-center gap-1.5 py-1.5 px-3 rounded bg-[#2C3034] hover:bg-[#383D42] text-xs text-neutral-200 transition-colors cursor-pointer"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>Sign Out</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#ECEEF1] flex flex-col text-[#222528]">
      {/* Top Bar */}
      <header className="h-12 bg-[#222528] text-white border-b border-black/20 px-4 flex items-center justify-between sticky top-0 z-30">
        <div className="flex items-center gap-2.5 min-w-0">
          {activeTab !== 'finance' ? (
            <button
              type="button"
              onClick={handleBackTab}
              className="inline-flex items-center gap-0.5 text-xs font-medium text-white bg-white/10 hover:bg-white/20 px-2 py-1 rounded cursor-pointer shrink-0"
            >
              <ChevronLeft className="w-4 h-4" />
              <span>Back</span>
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            className="lg:hidden p-1.5 rounded hover:bg-white/10 cursor-pointer shrink-0"
            aria-label="Open menu"
          >
            <Menu className="w-5 h-5" />
          </button>
          <span className="font-display font-semibold text-sm truncate">
            Master Owner · Finance &amp; Subscriber Administration
          </span>
        </div>

        <div className="flex items-center gap-2.5 text-xs">
          <span className="hidden sm:inline text-neutral-400 tabular-nums">
            Synced {lastSyncAt}
          </span>
          <button
            type="button"
            onClick={() => void loadFinance()}
            className="px-2.5 py-1 rounded bg-[#2C3034] hover:bg-[#383D42] text-neutral-200 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5 text-[#4CAF50]" />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        </div>
      </header>

      <div className="flex flex-1 min-h-0">
        {/* Desktop Sidebar */}
        <aside className="hidden lg:block w-56 shrink-0 h-[calc(100vh-48px)] sticky top-12 border-r border-black/15">
          {sidebarContent}
        </aside>

        {/* Mobile Drawer */}
        {mobileOpen && (
          <div className="fixed inset-0 z-50 lg:hidden flex">
            <div className="fixed inset-0 bg-black/50" onClick={() => setMobileOpen(false)} />
            <aside className="relative w-64 max-w-[82vw] h-full z-10 shadow-xl">
              {sidebarContent}
            </aside>
          </div>
        )}

        {/* Main Content */}
        <main className="flex-1 min-w-0 p-4 sm:p-6">
          <div className="max-w-[1380px] mx-auto space-y-5">
            {error && (
              <div className="px-3.5 py-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-700 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{error}</span>
                </div>
                <button type="button" onClick={() => setError('')} className="text-red-500 hover:text-red-800 cursor-pointer">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {notice && (
              <div className="px-3.5 py-2.5 rounded-md bg-green-50 border border-green-200 text-xs text-green-800 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{notice}</span>
              </div>
            )}

            {activeTab === 'profile' ? (
              <SecondaryViews
                route="profile"
                user={user}
                summary={null}
                projects={[]}
                onDataChanged={() => void loadFinance()}
                onNavigate={() => selectTab('finance')}
                onUserUpdated={onUserUpdated}
                cloudSync={cloudSync}
              />
            ) : activeTab === 'system' ? (
              <MasterSystemConsole onDataRestored={() => void loadFinance()} />
            ) : loading && !data ? (
              <div className="bg-white rounded-md border border-[#E5E7EB] p-8 text-center text-xs text-neutral-500">
                Loading financial ledger and subscriber accounts...
              </div>
            ) : (
              <>
                {/* Top Finance Summary Strip (Visible on Finance, Companies & Accounts tabs) */}
                {summary && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                    <div className="bg-white rounded-md border border-[#E5E7EB] p-4 shadow-xs">
                      <div className="flex items-center justify-between text-xs text-neutral-500">
                        <span>Monthly Incoming Revenue (MRR)</span>
                        <DollarSign className="w-4 h-4 text-[#4CAF50]" />
                      </div>
                      <div className="text-2xl font-bold text-[#222528] mt-1.5 tabular-nums">
                        {currency}
                        {summary.monthlyRecurringRevenue.toLocaleString()}
                        <span className="text-xs font-normal text-neutral-500"> / mo</span>
                      </div>
                      <div className="text-[11px] text-neutral-500 mt-1 tabular-nums">
                        Annual Run Rate: {currency}
                        {summary.annualRunRate.toLocaleString()}/yr · {summary.payingCompanies} paying
                      </div>
                    </div>

                    <div className="bg-white rounded-md border border-[#E5E7EB] p-4 shadow-xs">
                      <div className="flex items-center justify-between text-xs text-neutral-500">
                        <span>14-Day Trial &amp; At-Risk Pipeline</span>
                        <TrendingUp className="w-4 h-4 text-[#2B72B8]" />
                      </div>
                      <div className="text-2xl font-bold text-[#222528] mt-1.5 tabular-nums">
                        {currency}
                        {summary.trialPipelineMonthly.toLocaleString()}
                        <span className="text-xs font-normal text-neutral-500"> / mo potential</span>
                      </div>
                      <div className="text-[11px] text-neutral-500 mt-1 tabular-nums">
                        {summary.trialCompanies} in trial · At-risk/Suspended: {currency}
                        {summary.atRiskMonthly.toLocaleString()}/mo
                      </div>
                    </div>

                    <div className="bg-white rounded-md border border-[#E5E7EB] p-4 shadow-xs">
                      <div className="flex items-center justify-between text-xs text-neutral-500">
                        <span>Subscribed Companies</span>
                        <Building2 className="w-4 h-4 text-[#4CAF50]" />
                      </div>
                      <div className="text-2xl font-bold text-[#222528] mt-1.5 tabular-nums">
                        {summary.activeCompanies}{' '}
                        <span className="text-sm font-semibold text-green-700">Active</span>
                      </div>
                      <div className="text-[11px] text-neutral-500 mt-1 tabular-nums">
                        {summary.totalCompanies} total ({summary.permanentResidentCompanies} permanent) ·{' '}
                        {(summary.pendingPaymentCompanies || 0) > 0
                          ? `${summary.pendingPaymentCompanies} awaiting payment · `
                          : ''}
                        {summary.suspendedCompanies} suspended · {summary.cancelledCompanies} canceled
                      </div>
                    </div>

                    <div className="bg-white rounded-md border border-[#E5E7EB] p-4 shadow-xs">
                      <div className="flex items-center justify-between text-xs text-neutral-500">
                        <span>Subscriber User Accounts</span>
                        <UserCheck className="w-4 h-4 text-[#4CAF50]" />
                      </div>
                      <div className="text-2xl font-bold text-[#222528] mt-1.5 tabular-nums">
                        {summary.activeAccounts}{' '}
                        <span className="text-sm font-semibold text-green-700">Active</span>
                      </div>
                      <div className="text-[11px] text-neutral-500 mt-1 tabular-nums">
                        {summary.adminAccounts} Administrators · {summary.contractorAccounts} Registered Users ·{' '}
                        {summary.suspendedAccounts} suspended
                      </div>
                    </div>
                  </div>
                )}

                {/* FINANCE OVERVIEW TAB: Bank Settlement Status, Pending Payment Verifications & Package Revenue Mix */}
                {activeTab === 'finance' && data && (
                  <div className="space-y-4">
                    {/* Automated Billing & Bank Settlement Quick Strip */}
                    <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                      <div className="flex items-start gap-3">
                        <div className="w-9 h-9 rounded-md bg-green-50 border border-green-200 flex items-center justify-center shrink-0">
                          <Landmark className="w-4 h-4 text-[#2E7D32]" />
                        </div>
                        <div className="space-y-0.5 text-xs">
                          <div className="font-semibold text-[#222528] flex flex-wrap items-center gap-2">
                            <span>Automated Billing &amp; Settlement Destination</span>
                            {data.ownerBankAccount ? (
                              <span className="px-2 py-0.5 rounded bg-green-100 text-green-800 text-[10px] font-bold">
                                {data.ownerBankAccount.autoTransferEnabled
                                  ? 'AUTO-TRANSFER ACTIVE'
                                  : 'AUTO-TRANSFER PAUSED'}
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">
                                BANK REGISTRATION REQUIRED
                              </span>
                            )}
                            {data.gatewayStatus && data.gatewayStatus.payfastLive ? (
                              <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                                PAYFAST {data.gatewayStatus.payfastSandbox ? 'SANDBOX' : 'LIVE'} GATEWAY
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 text-[10px] font-bold">
                                MANUAL EFT VERIFICATION (Set PAYFAST_MERCHANT_ID &amp; PAYFAST_MERCHANT_KEY for instant checkout)
                              </span>
                            )}
                          </div>
                          <div className="text-neutral-600 tabular-nums">
                            {data.ownerBankAccount ? (
                              <>
                                Settlement Account:{' '}
                                <strong className="text-[#222528]">
                                  {data.ownerBankAccount.bankName} ({data.ownerBankAccount.accountNumberMasked})
                                </strong>{' '}
                                · Collected:{' '}
                                <strong className="text-[#2E7D32]">
                                  {currency}
                                  {data.payoutSummary.totalCollected.toLocaleString()}
                                </strong>{' '}
                                · Auto-Transferred:{' '}
                                <strong className="text-[#222528]">
                                  {currency}
                                  {data.payoutSummary.totalTransferredToBank.toLocaleString()}
                                </strong>
                                {data.payoutSummary.pendingSettlement > 0 && (
                                  <>
                                    {' '}
                                    · Pending:{' '}
                                    <strong className="text-amber-700">
                                      {currency}
                                      {data.payoutSummary.pendingSettlement.toLocaleString()}
                                    </strong>
                                  </>
                                )}
                              </>
                            ) : (
                              'Register your settlement bank account so collected subscriber fees are automatically transferred.'
                            )}
                          </div>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={busyId === 'run-billing'}
                          onClick={() => void handleRunBillingCycle(false)}
                          className="px-3 py-1.5 rounded border border-[#4CAF50] text-[#2E7D32] hover:bg-green-50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                        >
                          <Zap className="w-3.5 h-3.5" />
                          <span>{busyId === 'run-billing' ? 'Running...' : 'Run Due Billing'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => selectTab('banking')}
                          className="px-3 py-1.5 rounded bg-[#4CAF50] hover:bg-[#43A047] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Landmark className="w-3.5 h-3.5" />
                          <span>
                            {data.ownerBankAccount ? 'Bank & Payout Ledger' : 'Register Bank Account'}
                          </span>
                        </button>
                      </div>
                    </div>

                    {pendingVerificationTxs.length > 0 && (
                      <div className="bg-amber-50/90 rounded-md border border-amber-300 shadow-xs overflow-hidden">
                        <div className="px-4 py-3 border-b border-amber-200 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <Clock className="w-4 h-4 text-amber-700" />
                            <div>
                              <h3 className="text-sm font-semibold text-amber-950">
                                Pending EFT / Bank Deposit Verifications ({pendingVerificationTxs.length})
                              </h3>
                              <p className="text-[11px] text-amber-900">
                                These accounts remain LOCKED (SUSPENDED) until verified gateway webhook confirmation or your confirmation that funds cleared into your bank account.
                              </p>
                            </div>
                          </div>
                        </div>
                        <div className="overflow-x-auto bg-white">
                          <table className="w-full text-left text-xs border-collapse">
                            <thead>
                              <tr className="bg-neutral-50 border-b border-neutral-200 text-neutral-500">
                                <th className="py-2 px-4 font-semibold">Payment Ref</th>
                                <th className="py-2 px-3 font-semibold">Company</th>
                                <th className="py-2 px-3 font-semibold">Package</th>
                                <th className="py-2 px-3 font-semibold">EFT Proof / Mandate</th>
                                <th className="py-2 px-3 font-semibold text-right">Amount Due</th>
                                <th className="py-2 px-4 font-semibold text-right">Master Verification</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-neutral-100">
                              {pendingVerificationTxs.map((tx) => {
                                const txBusy = busyId === `tx-${tx.id}`;
                                return (
                                  <tr key={tx.id} className="hover:bg-amber-50/40">
                                    <td className="py-2.5 px-4 font-mono text-[11px] font-semibold text-[#222528]">
                                      <div>{tx.paymentReference || tx.invoiceNumber}</div>
                                      <div className="text-[10px] text-neutral-400">{tx.billingDate}</div>
                                    </td>
                                    <td className="py-2.5 px-3 font-semibold text-[#222528]">{tx.companyName}</td>
                                    <td className="py-2.5 px-3 text-neutral-700">{tx.planName}</td>
                                    <td className="py-2.5 px-3 text-neutral-600">
                                      <div>{tx.paymentMethodSummary}</div>
                                      {tx.eftProofReference ? (
                                        <div className="text-[11px] font-mono font-semibold text-emerald-700">
                                          EFT Proof: {tx.eftProofReference}
                                        </div>
                                      ) : (
                                        <div className="text-[10px] text-amber-700">
                                          Awaiting subscriber EFT proof reference
                                        </div>
                                      )}
                                    </td>
                                    <td className="py-2.5 px-3 text-right font-bold text-[#222528] tabular-nums">
                                      {tx.currency}
                                      {tx.amount.toLocaleString()}
                                    </td>
                                    <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-1.5">
                                      <button
                                        type="button"
                                        disabled={txBusy}
                                        onClick={() => void handleConfirmTransaction(tx.id)}
                                        className="px-2.5 py-1 rounded bg-[#4CAF50] hover:bg-[#43A047] text-white text-[11px] font-semibold cursor-pointer disabled:opacity-60"
                                      >
                                        {txBusy ? 'Processing...' : 'Confirm Funds & Activate'}
                                      </button>
                                      <button
                                        type="button"
                                        disabled={txBusy}
                                        onClick={() => void handleRejectTransaction(tx.id)}
                                        className="px-2.5 py-1 rounded border border-red-300 text-red-700 hover:bg-red-50 text-[11px] font-semibold cursor-pointer disabled:opacity-60"
                                      >
                                        Reject
                                      </button>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}

                    <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs overflow-hidden">
                      <div className="px-4 py-3 border-b border-neutral-200 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <CreditCard className="w-4 h-4 text-[#4CAF50]" />
                          <h2 className="text-sm font-semibold text-[#222528]">
                            Monthly Revenue by Subscription Package
                          </h2>
                        </div>
                        <button
                          type="button"
                          onClick={() => selectTab('plans')}
                          className="px-2.5 py-1 rounded border border-neutral-300 hover:border-[#4CAF50] hover:bg-neutral-50 text-[11px] font-semibold text-[#222528] inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <SlidersHorizontal className="w-3.5 h-3.5 text-[#4CAF50]" />
                          <span>Edit Package Prices &amp; Rights</span>
                        </button>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 divide-y md:divide-y-0 md:divide-x divide-neutral-200">
                        {data.packageBreakdown.map((pkg) => {
                          const fullPlan = data.plans?.find((p) => p.id === pkg.planId);
                          return (
                            <div key={pkg.planId} className="p-4 space-y-2">
                              <div className="flex items-center justify-between gap-2">
                                <div>
                                  <div className="text-sm font-semibold text-[#222528]">{pkg.name}</div>
                                  <div className="text-[11px] text-neutral-500">
                                    {pkg.siteRangeLabel} · {currency}
                                    {pkg.monthlyPrice.toLocaleString()}/month
                                  </div>
                                </div>
                                <div className="text-right tabular-nums">
                                  <div className="text-lg font-bold text-[#2E7D32]">
                                    {currency}
                                    {pkg.monthlyRevenue.toLocaleString()}
                                  </div>
                                  <div className="text-[10px] text-neutral-500">incoming / mo</div>
                                </div>
                              </div>
                              <div className="pt-2 border-t border-neutral-100 flex items-center justify-between gap-2 text-[11px] tabular-nums">
                                <div className="flex items-center gap-3">
                                  <span>
                                    <span className="text-neutral-400">Paying:</span>{' '}
                                    <strong className="text-[#222528]">{pkg.payingCount}</strong>
                                  </span>
                                  <span>
                                    <span className="text-neutral-400">Trial:</span>{' '}
                                    <strong className="text-blue-700">{pkg.trialCount}</strong>
                                  </span>
                                  <span>
                                    <span className="text-neutral-400">Paused:</span>{' '}
                                    <strong className="text-red-700">{pkg.suspendedOrPastDueCount}</strong>
                                  </span>
                                </div>
                                {fullPlan && (
                                  <button
                                    type="button"
                                    onClick={() => startEditingPlan(fullPlan)}
                                    className="px-2 py-0.5 rounded border border-neutral-200 hover:border-[#4CAF50] text-[11px] font-medium text-[#222528] inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <Pencil className="w-3 h-3 text-[#4CAF50]" />
                                    <span>Edit</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

                {/* BANKING & AUTOMATED PAYOUTS TAB */}
                {activeTab === 'banking' && data && (
                  <div className="space-y-4">
                    {/* Payout Metrics Strip */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                      <div className="bg-white rounded-md border border-[#E5E7EB] p-4 shadow-xs">
                        <div className="text-xs text-neutral-500">Total Subscriber Collections</div>
                        <div className="text-2xl font-bold text-[#2E7D32] mt-1 tabular-nums">
                          {currency}
                          {data.payoutSummary.totalCollected.toLocaleString()}
                        </div>
                        <div className="text-[11px] text-neutral-500 mt-1">
                          {data.billingTransactions.length} recorded billing event(s)
                        </div>
                      </div>
                      <div className="bg-white rounded-md border border-[#E5E7EB] p-4 shadow-xs">
                        <div className="text-xs text-neutral-500">Transferred to Owner Bank</div>
                        <div className="text-2xl font-bold text-[#222528] mt-1 tabular-nums">
                          {currency}
                          {data.payoutSummary.totalTransferredToBank.toLocaleString()}
                        </div>
                        <div className="text-[11px] text-neutral-500 mt-1">
                          {data.ownerBankAccount
                            ? `${data.ownerBankAccount.bankName} ${data.ownerBankAccount.accountNumberMasked}`
                            : 'No bank registered yet'}
                        </div>
                      </div>
                      <div className="bg-white rounded-md border border-[#E5E7EB] p-4 shadow-xs">
                        <div className="text-xs text-neutral-500">Pending Bank Settlement</div>
                        <div className="text-2xl font-bold text-amber-700 mt-1 tabular-nums">
                          {currency}
                          {data.payoutSummary.pendingSettlement.toLocaleString()}
                        </div>
                        <div className="text-[11px] text-neutral-500 mt-1">
                          Auto-settles when bank &amp; auto-transfer are active
                        </div>
                      </div>
                      <div className="bg-white rounded-md border border-[#E5E7EB] p-4 shadow-xs">
                        <div className="text-xs text-neutral-500">Auto-Billing Mandates Active</div>
                        <div className="text-2xl font-bold text-[#222528] mt-1 tabular-nums">
                          {data.payoutSummary.autoBillingSubscribersCount}
                        </div>
                        <div className="text-[11px] text-neutral-500 mt-1">
                          {data.payoutSummary.lastAutomatedRunAt
                            ? `Last cycle: ${new Date(data.payoutSummary.lastAutomatedRunAt).toLocaleString()}`
                            : 'Scheduled hourly'}
                        </div>
                      </div>
                    </div>

                    {/* Bank Account Registration Form */}
                    <form
                      onSubmit={handleSaveBankAccount}
                      className="bg-white rounded-md border border-[#E5E7EB] shadow-xs p-5 space-y-4 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-neutral-200">
                        <div>
                          <h2 className="text-sm font-semibold text-[#222528] flex items-center gap-2">
                            <Landmark className="w-4 h-4 text-[#4CAF50]" />
                            <span>Master Settlement Bank Account Registration (FICA &amp; POPIA Sec. 19)</span>
                          </h2>
                          <p className="text-[11px] text-neutral-500 mt-0.5">
                            Register the receiving South African settlement bank account where collected subscriber subscription payments are automatically transferred (EFT/PASA settlement — no card CVV required for deposit accounts). Account numbers are encrypted using AES-256-GCM at rest and masked after saving.
                          </p>
                        </div>
                        {data.ownerBankAccount && (
                          <span className="px-2.5 py-1 rounded bg-green-100 text-green-800 text-[11px] font-bold">
                            VERIFIED · {data.ownerBankAccount.bankName} ({data.ownerBankAccount.accountNumberMasked})
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        <div>
                          <label className="block font-semibold text-neutral-700 mb-1">
                            Account Holder / Business Name
                          </label>
                          <input
                            type="text"
                            required
                            value={bankHolderName}
                            onChange={(e) => setBankHolderName(e.target.value)}
                            placeholder="e.g. Stephen Tjotjo / THOR Holdings"
                            className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                          />
                        </div>

                        <div>
                          <label className="block font-semibold text-neutral-700 mb-1">
                            Receiving Bank
                          </label>
                          <select
                            value={bankName}
                            onChange={(e) => {
                              const selected = e.target.value;
                              setBankName(selected);
                              const preset = SA_BANK_PRESETS.find((b) => b.name === selected);
                              if (preset) {
                                setBankBranchCode(preset.branchCode);
                              }
                            }}
                            className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                          >
                            {SA_BANK_PRESETS.map((b) => (
                              <option key={b.name} value={b.name}>
                                {b.name}
                              </option>
                            ))}
                            <option value="OTHER">Other / Custom Bank</option>
                          </select>
                        </div>

                        {bankName === 'OTHER' ? (
                          <div>
                            <label className="block font-semibold text-neutral-700 mb-1">
                              Custom Bank Name
                            </label>
                            <input
                              type="text"
                              required
                              value={bankCustomName}
                              onChange={(e) => setBankCustomName(e.target.value)}
                              placeholder="Enter bank name"
                              className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                            />
                          </div>
                        ) : (
                          <div>
                            <label className="block font-semibold text-neutral-700 mb-1">
                              Branch / Routing Code
                            </label>
                            <input
                              type="text"
                              required
                              value={bankBranchCode}
                              onChange={(e) => setBankBranchCode(e.target.value)}
                              placeholder="e.g. 250655"
                              className="w-full px-3 py-2 border border-neutral-300 rounded bg-white tabular-nums"
                            />
                          </div>
                        )}

                        {bankName === 'OTHER' && (
                          <div>
                            <label className="block font-semibold text-neutral-700 mb-1">
                              Branch / Routing Code
                            </label>
                            <input
                              type="text"
                              required
                              value={bankBranchCode}
                              onChange={(e) => setBankBranchCode(e.target.value)}
                              placeholder="e.g. 250655"
                              className="w-full px-3 py-2 border border-neutral-300 rounded bg-white tabular-nums"
                            />
                          </div>
                        )}

                        <div>
                          <label className="block font-semibold text-neutral-700 mb-1">
                            Bank Account Number{' '}
                            {data.ownerBankAccount ? (
                              <span className="font-normal text-neutral-500">
                                (Saved: {data.ownerBankAccount.accountNumberMasked})
                              </span>
                            ) : null}
                          </label>
                          <input
                            type="password"
                            autoComplete="off"
                            required={!data.ownerBankAccount}
                            value={bankAccountNumber}
                            onChange={(e) => setBankAccountNumber(e.target.value.replace(/\D/g, ''))}
                            placeholder={
                              data.ownerBankAccount
                                ? `Leave blank to keep ${data.ownerBankAccount.accountNumberMasked}`
                                : 'Enter 6–20 digit account number'
                            }
                            className="w-full px-3 py-2 border border-neutral-300 rounded bg-white tabular-nums"
                          />
                        </div>

                        <div>
                          <label className="block font-semibold text-neutral-700 mb-1">
                            Account Type
                          </label>
                          <select
                            value={bankAccountType}
                            onChange={(e) => setBankAccountType(e.target.value as BankAccountType)}
                            className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                          >
                            <option value="BUSINESS_CURRENT">Business Current</option>
                            <option value="CHEQUE">Cheque Account</option>
                            <option value="SAVINGS">Business Savings</option>
                            <option value="TRANSMISSION">Transmission Account</option>
                          </select>
                        </div>

                        <div>
                          <label className="block font-semibold text-neutral-700 mb-1">
                            Automated Transfer Schedule
                          </label>
                          <select
                            value={bankPayoutSchedule}
                            onChange={(e) => setBankPayoutSchedule(e.target.value as PayoutSchedule)}
                            className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                          >
                            <option value="IMMEDIATE">Immediate on Collection</option>
                            <option value="DAILY">Daily Batch Settlement</option>
                            <option value="WEEKLY">Weekly Settlement</option>
                            <option value="MONTHLY">Monthly Settlement</option>
                          </select>
                        </div>

                        <div>
                          <label className="block font-semibold text-neutral-700 mb-1">
                            Minimum Payout Threshold ({currency})
                          </label>
                          <input
                            type="number"
                            min={0}
                            step="1"
                            value={bankMinPayout}
                            onChange={(e) => setBankMinPayout(e.target.value)}
                            className="w-full px-3 py-2 border border-neutral-300 rounded bg-white tabular-nums"
                          />
                        </div>

                        <div>
                          <label className="block font-semibold text-neutral-700 mb-1">
                            Transfer Statement Prefix
                          </label>
                          <input
                            type="text"
                            maxLength={12}
                            value={bankRefPrefix}
                            onChange={(e) => setBankRefPrefix(e.target.value.toUpperCase())}
                            placeholder="THOR"
                            className="w-full px-3 py-2 border border-neutral-300 rounded bg-white font-mono"
                          />
                        </div>

                        <div>
                          <label className="block font-semibold text-neutral-700 mb-1">
                            SWIFT / BIC (Optional)
                          </label>
                          <input
                            type="text"
                            maxLength={16}
                            value={bankSwiftCode}
                            onChange={(e) => setBankSwiftCode(e.target.value.toUpperCase())}
                            placeholder="e.g. FIRNZAJJ"
                            className="w-full px-3 py-2 border border-neutral-300 rounded bg-white font-mono"
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-neutral-100">
                        <label className="inline-flex items-center gap-2 font-semibold text-[#222528] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={bankAutoTransfer}
                            onChange={(e) => setBankAutoTransfer(e.target.checked)}
                          />
                          <span>
                            Automatically transfer incoming subscriber billing funds to this bank account
                          </span>
                        </label>

                        <button
                          type="submit"
                          disabled={busyId === 'save-bank'}
                          className="px-4 py-2 rounded bg-[#4CAF50] hover:bg-[#43A047] text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                        >
                          <Save className="w-3.5 h-3.5" />
                          <span>
                            {busyId === 'save-bank'
                              ? 'Encrypting & Saving...'
                              : data.ownerBankAccount
                              ? 'Update Registered Bank Account'
                              : 'Register Settlement Bank Account'}
                          </span>
                        </button>
                      </div>
                    </form>

                    {/* Automated Billing Controls & Transfer Ledger */}
                    <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs overflow-hidden">
                      <div className="px-4 py-3 border-b border-neutral-200 flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <h3 className="text-sm font-semibold text-[#222528] flex items-center gap-2">
                            <ArrowRightLeft className="w-4 h-4 text-[#4CAF50]" />
                            <span>Automated Bank Transfers &amp; Settlement Ledger</span>
                          </h3>
                          <p className="text-[11px] text-neutral-500">
                            Every automated subscriber charge triggers an automatic payout transfer to your registered bank account.
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <button
                            type="button"
                            disabled={busyId === 'run-billing'}
                            onClick={() => void handleRunBillingCycle(false)}
                            className="px-3 py-1.5 rounded border border-neutral-300 hover:border-[#4CAF50] text-[#222528] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                          >
                            <Zap className="w-3.5 h-3.5 text-[#4CAF50]" />
                            <span>Run Due Billing Cycle</span>
                          </button>
                          <button
                            type="button"
                            disabled={busyId === 'run-billing'}
                            onClick={() => void handleRunBillingCycle(true)}
                            className="px-3 py-1.5 rounded bg-[#222528] hover:bg-[#2E3338] text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                          >
                            <CreditCard className="w-3.5 h-3.5 text-[#4CAF50]" />
                            <span>Collect Enrolled Subscribers Now</span>
                          </button>
                          {data.payoutSummary.pendingSettlement > 0 && data.ownerBankAccount && (
                            <button
                              type="button"
                              disabled={busyId === 'settle-payouts'}
                              onClick={() => void handleSettlePendingPayouts()}
                              className="px-3 py-1.5 rounded bg-[#4CAF50] hover:bg-[#43A047] text-white font-semibold cursor-pointer disabled:opacity-60"
                            >
                              Transfer Pending ({currency}
                              {data.payoutSummary.pendingSettlement.toLocaleString()})
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs border-collapse">
                          <thead>
                            <tr className="bg-neutral-50 border-b border-neutral-200 text-neutral-500">
                              <th className="py-2.5 px-4 font-semibold">Transfer Ref</th>
                              <th className="py-2.5 px-3 font-semibold">Subscriber Company</th>
                              <th className="py-2.5 px-3 font-semibold">Destination Bank</th>
                              <th className="py-2.5 px-3 font-semibold text-right">Amount</th>
                              <th className="py-2.5 px-3 font-semibold">Transfer Status</th>
                              <th className="py-2.5 px-4 font-semibold text-right">Timestamp</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-neutral-100">
                            {data.payoutTransfers.length === 0 ? (
                              <tr>
                                <td colSpan={6} className="py-8 text-center text-neutral-500">
                                  No automated bank transfers recorded yet. Enroll a subscriber payment mandate or click &ldquo;Collect Enrolled Subscribers Now&rdquo;.
                                </td>
                              </tr>
                            ) : (
                              data.payoutTransfers.map((pt) => (
                                <tr key={pt.id} className="hover:bg-neutral-50/70">
                                  <td className="py-2.5 px-4 font-mono text-[11px] font-semibold text-[#222528]">
                                    {pt.reference}
                                  </td>
                                  <td className="py-2.5 px-3 font-medium text-[#222528]">
                                    {pt.companyName}
                                  </td>
                                  <td className="py-2.5 px-3 text-neutral-600 tabular-nums">
                                    {pt.destinationBankName} · {pt.destinationAccountMasked}
                                  </td>
                                  <td className="py-2.5 px-3 text-right font-bold text-[#2E7D32] tabular-nums">
                                    {pt.currency}
                                    {pt.amount.toLocaleString()}
                                  </td>
                                  <td className="py-2.5 px-3">
                                    <span
                                      className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold ${
                                        pt.status === 'TRANSFERRED'
                                          ? 'bg-green-100 text-green-800'
                                          : pt.status === 'SCHEDULED'
                                          ? 'bg-blue-100 text-blue-800'
                                          : 'bg-amber-100 text-amber-800'
                                      }`}
                                    >
                                      {pt.status === 'TRANSFERRED'
                                        ? 'TRANSFERRED TO BANK'
                                        : pt.status === 'SCHEDULED'
                                        ? 'SCHEDULED BATCH'
                                        : 'AWAITING BANK SETUP'}
                                    </span>
                                  </td>
                                  <td className="py-2.5 px-4 text-right text-neutral-500 tabular-nums">
                                    {new Date(pt.settledAt || pt.initiatedAt).toLocaleString()}
                                  </td>
                                </tr>
                              ))
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    {/* Subscriber Billing Invoices History */}
                    <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs overflow-hidden">
                      <div className="px-4 py-3 border-b border-neutral-200 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Receipt className="w-4 h-4 text-[#4CAF50]" />
                          <h3 className="text-sm font-semibold text-[#222528]">
                            Subscriber Automated Invoices &amp; Collection Events ({data.billingTransactions.length})
                          </h3>
                        </div>
                        {pendingVerificationTxs.length > 0 && (
                          <span className="px-2.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[11px] font-bold">
                            {pendingVerificationTxs.length} Pending Verification
                          </span>
                        )}
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs border-collapse">
                          <thead>
                            <tr className="bg-neutral-50 border-b border-neutral-200 text-neutral-500">
                              <th className="py-2.5 px-4 font-semibold">Invoice / Ref</th>
                              <th className="py-2.5 px-3 font-semibold">Company</th>
                              <th className="py-2.5 px-3 font-semibold">Package</th>
                              <th className="py-2.5 px-3 font-semibold">Payment Mandate &amp; Proof</th>
                              <th className="py-2.5 px-3 font-semibold text-right">Amount</th>
                              <th className="py-2.5 px-3 font-semibold">Status</th>
                              <th className="py-2.5 px-4 font-semibold text-right">Date / Verify</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-neutral-100">
                            {data.billingTransactions.length === 0 ? (
                              <tr>
                                <td colSpan={7} className="py-8 text-center text-neutral-500">
                                  No subscriber billing invoices generated yet.
                                </td>
                              </tr>
                            ) : (
                              data.billingTransactions.map((tx) => {
                                const txBusy = busyId === `tx-${tx.id}`;
                                return (
                                  <tr key={tx.id} className="hover:bg-neutral-50/70">
                                    <td className="py-2.5 px-4 font-mono text-[11px] font-semibold text-[#222528]">
                                      <div>{tx.invoiceNumber}</div>
                                      {tx.paymentReference && (
                                        <div className="text-[10px] text-neutral-500">{tx.paymentReference}</div>
                                      )}
                                    </td>
                                    <td className="py-2.5 px-3 font-medium text-[#222528]">
                                      {tx.companyName}
                                    </td>
                                    <td className="py-2.5 px-3 text-neutral-600">{tx.planName}</td>
                                    <td className="py-2.5 px-3 text-neutral-600">
                                      <div>{tx.paymentMethodSummary}</div>
                                      {tx.eftProofReference && (
                                        <div className="text-[10px] font-mono text-emerald-700 font-semibold">
                                          EFT Proof: {tx.eftProofReference}
                                        </div>
                                      )}
                                      {tx.gatewayTransactionId && (
                                        <div className="text-[10px] font-mono text-neutral-500">
                                          Gateway ID: {tx.gatewayTransactionId}
                                        </div>
                                      )}
                                      {tx.reason && (
                                        <div className="text-[10px] text-red-600">{tx.reason}</div>
                                      )}
                                    </td>
                                    <td className="py-2.5 px-3 text-right font-bold text-[#222528] tabular-nums">
                                      {tx.currency}
                                      {tx.amount.toLocaleString()}
                                    </td>
                                    <td className="py-2.5 px-3">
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
                                          ? 'PENDING VERIFICATION'
                                          : tx.status}
                                      </span>
                                    </td>
                                    <td className="py-2.5 px-4 text-right text-neutral-500 tabular-nums whitespace-nowrap">
                                      <div>{tx.billingDate}</div>
                                      {tx.status === 'PENDING_VERIFICATION' && (
                                        <div className="mt-1 inline-flex items-center gap-1">
                                          <button
                                            type="button"
                                            disabled={txBusy}
                                            onClick={() => void handleConfirmTransaction(tx.id)}
                                            className="px-2 py-0.5 rounded bg-[#4CAF50] hover:bg-[#43A047] text-white text-[10px] font-semibold cursor-pointer disabled:opacity-60"
                                          >
                                            {txBusy ? '...' : 'Confirm Paid'}
                                          </button>
                                          <button
                                            type="button"
                                            disabled={txBusy}
                                            onClick={() => void handleRejectTransaction(tx.id)}
                                            className="px-2 py-0.5 rounded border border-red-300 text-red-700 hover:bg-red-50 text-[10px] font-semibold cursor-pointer disabled:opacity-60"
                                          >
                                            Reject
                                          </button>
                                        </div>
                                      )}
                                    </td>
                                  </tr>
                                );
                              })
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    {/* Immutable Double-Entry Billing Ledger */}
                    <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs overflow-hidden">
                      <div className="px-4 py-3 border-b border-neutral-200 flex items-center justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-semibold text-[#222528]">
                            Immutable Double-Entry Financial Ledger ({data.ledgerEntries?.length || 0})
                          </h3>
                          <p className="text-[11px] text-neutral-500">
                            Append-only PostgreSQL ledger enforced by database triggers (charges, revenue, 15% VAT liability, and settlements).
                          </p>
                        </div>
                      </div>
                      <div className="overflow-x-auto max-h-80">
                        <table className="w-full text-left text-xs border-collapse">
                          <thead>
                            <tr className="bg-neutral-50 border-b border-neutral-200 text-neutral-500">
                              <th className="py-2 px-4 font-semibold">Group</th>
                              <th className="py-2 px-3 font-semibold">Account</th>
                              <th className="py-2 px-3 font-semibold">Entry Type</th>
                              <th className="py-2 px-3 font-semibold">Direction</th>
                              <th className="py-2 px-3 font-semibold text-right">Amount</th>
                              <th className="py-2 px-4 font-semibold">Description</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-neutral-100">
                            {!data.ledgerEntries || data.ledgerEntries.length === 0 ? (
                              <tr>
                                <td colSpan={6} className="py-6 text-center text-neutral-500">
                                  No ledger entries recorded yet.
                                </td>
                              </tr>
                            ) : (
                              data.ledgerEntries.map((le) => (
                                <tr key={le.id} className="hover:bg-neutral-50/70">
                                  <td className="py-2 px-4 font-mono text-[10px] text-neutral-500">
                                    {le.entryGroupId.slice(0, 14)}
                                  </td>
                                  <td className="py-2 px-3 font-mono text-[11px] font-semibold text-[#222528]">
                                    {le.accountCode}
                                  </td>
                                  <td className="py-2 px-3 text-neutral-700">{le.entryType}</td>
                                  <td className="py-2 px-3">
                                    <span
                                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                        le.direction === 'DEBIT'
                                          ? 'bg-blue-100 text-blue-800'
                                          : 'bg-green-100 text-green-800'
                                      }`}
                                    >
                                      {le.direction}
                                    </span>
                                  </td>
                                  <td className="py-2 px-3 text-right font-bold tabular-nums text-[#222528]">
                                    {le.currency}
                                    {(le.amountCents / 100).toFixed(2)}
                                  </td>
                                  <td className="py-2 px-4 text-neutral-600">{le.description}</td>
                                </tr>
                              ))
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    {/* PayFast Webhook Audit Log */}
                    <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs overflow-hidden">
                      <div className="px-4 py-3 border-b border-neutral-200">
                        <h3 className="text-sm font-semibold text-[#222528]">
                          PayFast Webhook &amp; ITN Verification Log ({data.webhookEvents?.length || 0})
                        </h3>
                      </div>
                      <div className="overflow-x-auto max-h-72">
                        <table className="w-full text-left text-xs border-collapse">
                          <thead>
                            <tr className="bg-neutral-50 border-b border-neutral-200 text-neutral-500">
                              <th className="py-2 px-4 font-semibold">Event ID</th>
                              <th className="py-2 px-3 font-semibold">Payment Ref</th>
                              <th className="py-2 px-3 font-semibold">Event</th>
                              <th className="py-2 px-3 font-semibold">Verified</th>
                              <th className="py-2 px-3 font-semibold">Status</th>
                              <th className="py-2 px-4 font-semibold text-right">Received</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-neutral-100">
                            {!data.webhookEvents || data.webhookEvents.length === 0 ? (
                              <tr>
                                <td colSpan={6} className="py-6 text-center text-neutral-500">
                                  No PayFast ITN webhook notifications received yet.
                                </td>
                              </tr>
                            ) : (
                              data.webhookEvents.map((wh) => (
                                <tr key={wh.id} className="hover:bg-neutral-50/70">
                                  <td className="py-2 px-4 font-mono text-[11px] font-semibold">
                                    {wh.externalEventId}
                                  </td>
                                  <td className="py-2 px-3 font-mono text-[11px]">
                                    {wh.paymentReference || '—'}
                                  </td>
                                  <td className="py-2 px-3">{wh.eventType}</td>
                                  <td className="py-2 px-3 text-[11px]">
                                    Sig: {wh.signatureValid ? '✓' : '✕'} · Server: {wh.serverValidated ? '✓' : '✕'}
                                  </td>
                                  <td className="py-2 px-3">
                                    <span
                                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                        wh.processingStatus === 'PROCESSED'
                                          ? 'bg-green-100 text-green-800'
                                          : wh.processingStatus === 'REJECTED'
                                          ? 'bg-red-100 text-red-800'
                                          : 'bg-neutral-100 text-neutral-700'
                                      }`}
                                    >
                                      {wh.processingStatus}
                                    </span>
                                  </td>
                                  <td className="py-2 px-4 text-right text-neutral-500 tabular-nums">
                                    {new Date(wh.receivedAt).toLocaleString()}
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

                {/* PACKAGES & PRICING EDITOR TAB */}
                {activeTab === 'plans' && data && (
                  <div className="space-y-4">
                    <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs p-5">
                      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-neutral-200">
                        <div>
                          <h2 className="text-sm font-semibold text-[#222528] flex items-center gap-2">
                            <SlidersHorizontal className="w-4 h-4 text-[#4CAF50]" />
                            <span>Master Package Pricing &amp; App Rights Administration</span>
                          </h2>
                          <p className="text-xs text-neutral-500 mt-0.5">
                            Changes saved here automatically sync to all subscriber billing portals, company registration menus, site capacity enforcement, and revenue metrics in real time.
                          </p>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 pt-4">
                        {(data.plans || []).map((plan) => {
                          const isEditing = editingPlanId === plan.id;
                          return (
                            <div
                              key={plan.id}
                              className={`rounded-md border p-4 flex flex-col justify-between ${
                                isEditing
                                  ? 'border-[#4CAF50] ring-1 ring-[#4CAF50] bg-green-50/30'
                                  : 'border-[#E5E7EB] bg-white'
                              }`}
                            >
                              <div>
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-neutral-100 text-neutral-700">
                                    {plan.id}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => startEditingPlan(plan)}
                                    className="px-2.5 py-1 rounded border border-neutral-300 hover:border-[#4CAF50] hover:bg-white text-xs font-semibold text-[#222528] inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <Pencil className="w-3 h-3 text-[#4CAF50]" />
                                    <span>{isEditing ? 'Editing' : 'Edit Package'}</span>
                                  </button>
                                </div>
                                <div className="text-base font-bold text-[#222528] mt-2">
                                  {plan.name}
                                </div>
                                <div className="text-2xl font-bold text-[#2E7D32] mt-1 tabular-nums">
                                  {currency}
                                  {plan.monthlyPrice.toLocaleString()}
                                  <span className="text-xs font-normal text-neutral-500"> / month</span>
                                </div>
                                <div className="text-xs font-semibold text-neutral-700 mt-1 tabular-nums">
                                  Capacity: {plan.siteRangeLabel} (
                                  {plan.maxSites === null ? 'Unlimited' : `Max ${plan.maxSites} sites`})
                                </div>
                                <p className="text-xs text-neutral-600 mt-2">{plan.description}</p>
                                <ul className="mt-3 space-y-1.5 text-xs text-neutral-700 border-t border-neutral-100 pt-3">
                                  {plan.features.map((feat) => (
                                    <li key={feat} className="flex items-start gap-1.5">
                                      <CheckCircle2 className="w-3.5 h-3.5 text-[#4CAF50] shrink-0 mt-0.5" />
                                      <span>{feat}</span>
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {editingPlanId && (
                      <form
                        onSubmit={handleSavePlan}
                        className="bg-white rounded-md border border-[#4CAF50] shadow-xs p-5 space-y-4 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2 pb-3 border-b border-neutral-200">
                          <div>
                            <h3 className="text-sm font-bold text-[#222528]">
                              Editing {editingPlanId} Package
                            </h3>
                            <p className="text-[11px] text-neutral-500">
                              Saving updates price, site capacity rights, and included features immediately for every subscribed user.
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setEditingPlanId(null)}
                            className="px-2.5 py-1 rounded border border-neutral-300 text-neutral-700 hover:bg-neutral-50 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                          <div>
                            <label className="block font-semibold text-neutral-700 mb-1">
                              Package Name
                            </label>
                            <input
                              type="text"
                              required
                              value={draftPlanName}
                              onChange={(e) => setDraftPlanName(e.target.value)}
                              className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                            />
                          </div>
                          <div>
                            <label className="block font-semibold text-neutral-700 mb-1">
                              Monthly Price ({currency})
                            </label>
                            <input
                              type="number"
                              required
                              min={0}
                              step="0.01"
                              value={draftMonthlyPrice}
                              onChange={(e) => setDraftMonthlyPrice(e.target.value)}
                              className="w-full px-3 py-2 border border-neutral-300 rounded bg-white tabular-nums"
                            />
                          </div>
                          <div>
                            <label className="block font-semibold text-neutral-700 mb-1">
                              Max Active Sites
                            </label>
                            <div className="space-y-1.5">
                              <input
                                type="number"
                                min={1}
                                step={1}
                                disabled={draftUnlimited}
                                required={!draftUnlimited}
                                value={draftUnlimited ? '' : draftMaxSites}
                                placeholder={draftUnlimited ? 'Unlimited' : 'e.g. 5'}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setDraftMaxSites(val);
                                  if (val && Number(val) >= 1) {
                                    setDraftSiteRangeLabel(
                                      Number(val) === 1 ? '1 Site' : `1–${val} Sites`
                                    );
                                  }
                                }}
                                className="w-full px-3 py-2 border border-neutral-300 rounded bg-white disabled:bg-neutral-100 tabular-nums"
                              />
                              <label className="inline-flex items-center gap-1.5 text-[11px] text-neutral-700 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={draftUnlimited}
                                  onChange={(e) => {
                                    const checked = e.target.checked;
                                    setDraftUnlimited(checked);
                                    if (checked) {
                                      setDraftSiteRangeLabel('Unlimited Sites');
                                    } else {
                                      const fallback = draftMaxSites || '10';
                                      setDraftMaxSites(fallback);
                                      setDraftSiteRangeLabel(`1–${fallback} Sites`);
                                    }
                                  }}
                                />
                                <span>Unlimited Sites</span>
                              </label>
                            </div>
                          </div>
                          <div>
                            <label className="block font-semibold text-neutral-700 mb-1">
                              Display Site Range Label
                            </label>
                            <input
                              type="text"
                              required
                              value={draftSiteRangeLabel}
                              onChange={(e) => setDraftSiteRangeLabel(e.target.value)}
                              placeholder="e.g. 1–5 Sites"
                              className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                          <div>
                            <label className="block font-semibold text-neutral-700 mb-1">
                              Package Description (Shown to Subscribers)
                            </label>
                            <textarea
                              required
                              rows={3}
                              value={draftDescription}
                              onChange={(e) => setDraftDescription(e.target.value)}
                              className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                            />
                          </div>
                          <div>
                            <label className="block font-semibold text-neutral-700 mb-1">
                              App Rights &amp; Features (One per line)
                            </label>
                            <textarea
                              required
                              rows={4}
                              value={draftFeaturesText}
                              onChange={(e) => setDraftFeaturesText(e.target.value)}
                              className="w-full px-3 py-2 border border-neutral-300 rounded bg-white font-sans"
                            />
                          </div>
                        </div>

                        <div className="flex items-center gap-2 pt-1">
                          <button
                            type="submit"
                            disabled={busyId === `plan-${editingPlanId}`}
                            className="px-4 py-2 rounded bg-[#4CAF50] hover:bg-[#43A047] text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                          >
                            <Save className="w-3.5 h-3.5" />
                            <span>
                              {busyId === `plan-${editingPlanId}`
                                ? 'Saving & Syncing...'
                                : 'Save Package & Sync to All Users'}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingPlanId(null)}
                            className="px-3 py-2 rounded border border-neutral-300 bg-white text-neutral-700 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                )}

                {/* SUBSCRIBED COMPANIES LEDGER (Visible on Finance Overview & Subscribed Companies tabs) */}
                {(activeTab === 'finance' || activeTab === 'companies') && data && (
                  <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs overflow-hidden">
                    <div className="px-4 py-3 border-b border-neutral-200 flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="text-sm font-semibold text-[#222528]">
                          Subscribed Companies &amp; Revenue Ledger ({filteredCompanies.length})
                        </h2>
                        <p className="text-[11px] text-neutral-500">
                          Paid companies &amp; their users maintain permanent residence until deleted by the Master Owner. Non-payment cancellation automatically suspends access.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="relative">
                          <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            value={companyQuery}
                            onChange={(e) => setCompanyQuery(e.target.value)}
                            placeholder="Search company..."
                            className="pl-8 pr-3 py-1.5 text-xs border border-neutral-300 rounded bg-white focus:outline-none focus:ring-1 focus:ring-[#4CAF50]"
                          />
                        </div>
                        <select
                          value={companyFilter}
                          onChange={(e) =>
                            setCompanyFilter(
                              e.target.value as
                                | 'ALL'
                                | 'ACTIVE'
                                | 'TRIAL'
                                | 'PENDING_PAYMENT'
                                | 'CANCELLED'
                                | 'SUSPENDED'
                            )
                          }
                          className="px-2.5 py-1.5 text-xs border border-neutral-300 rounded bg-white"
                        >
                          <option value="ALL">All Statuses</option>
                          <option value="ACTIVE">Paying Active</option>
                          <option value="TRIAL">14-Day Trial</option>
                          <option value="PENDING_PAYMENT">Awaiting Payment</option>
                          <option value="CANCELLED">Canceled (Non-Payment)</option>
                          <option value="SUSPENDED">Suspended</option>
                        </select>
                        <button
                          type="button"
                          onClick={() => setShowAddCompany((v) => !v)}
                          className="px-3 py-1.5 rounded bg-[#4CAF50] hover:bg-[#43A047] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Add Company</span>
                        </button>
                      </div>
                    </div>

                    {showAddCompany && (
                      <form
                        onSubmit={handleCreateSubscriberCompany}
                        className="p-4 bg-neutral-50 border-b border-neutral-200 space-y-3 text-xs"
                      >
                        <div className="font-semibold text-[#222528]">
                          Register New Subscriber Company
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <input
                            type="text"
                            required
                            placeholder="Company Legal Name"
                            value={newCompanyName}
                            onChange={(e) => setNewCompanyName(e.target.value)}
                            className="px-3 py-2 border border-neutral-300 rounded bg-white"
                          />
                          <input
                            type="text"
                            placeholder="Registration No. (e.g. 2026/123456/07)"
                            value={newCompanyReg}
                            onChange={(e) => setNewCompanyReg(e.target.value)}
                            className="px-3 py-2 border border-neutral-300 rounded bg-white"
                          />
                          <input
                            type="text"
                            placeholder="Industry"
                            value={newCompanyIndustry}
                            onChange={(e) => setNewCompanyIndustry(e.target.value)}
                            className="px-3 py-2 border border-neutral-300 rounded bg-white"
                          />
                          <select
                            value={newCompanyPlan}
                            onChange={(e) => setNewCompanyPlan(e.target.value as SubscriptionPlanId)}
                            className="px-3 py-2 border border-neutral-300 rounded bg-white"
                          >
                            {(data.plans || []).map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name} ({p.siteRangeLabel} · {currency}
                                {p.monthlyPrice.toLocaleString()}/mo)
                              </option>
                            ))}
                          </select>
                          <label className="flex items-center gap-2 px-3 py-2 border border-neutral-300 rounded bg-white cursor-pointer">
                            <input
                              type="checkbox"
                              checked={newCompanyTrial}
                              onChange={(e) => setNewCompanyTrial(e.target.checked)}
                            />
                            <span>Start on 14-Day Free Trial</span>
                          </label>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <input
                            type="text"
                            placeholder="Initial Admin Name (optional)"
                            value={newAdminName}
                            onChange={(e) => setNewAdminName(e.target.value)}
                            className="px-3 py-2 border border-neutral-300 rounded bg-white"
                          />
                          <input
                            type="email"
                            placeholder="Initial Admin Email (optional)"
                            value={newAdminEmail}
                            onChange={(e) => setNewAdminEmail(e.target.value)}
                            className="px-3 py-2 border border-neutral-300 rounded bg-white"
                          />
                          <input
                            type="password"
                            placeholder="Initial Admin Strong Password"
                            value={newAdminPassword}
                            onChange={(e) => setNewAdminPassword(e.target.value)}
                            className="px-3 py-2 border border-neutral-300 rounded bg-white"
                          />
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="submit"
                            disabled={busyId === 'create-company'}
                            className="px-4 py-2 rounded bg-[#4CAF50] hover:bg-[#43A047] text-white font-semibold cursor-pointer disabled:opacity-60"
                          >
                            {busyId === 'create-company' ? 'Creating...' : 'Save Subscriber Company'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowAddCompany(false)}
                            className="px-3 py-2 rounded border border-neutral-300 bg-white text-neutral-700 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      </form>
                    )}

                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead>
                          <tr className="bg-neutral-50 border-b border-neutral-200 text-neutral-500">
                            <th className="py-2.5 px-4 font-semibold">Company</th>
                            <th className="py-2.5 px-3 font-semibold">Package</th>
                            <th className="py-2.5 px-3 font-semibold">Sites / Users</th>
                            <th className="py-2.5 px-3 font-semibold">Billing</th>
                            <th className="py-2.5 px-3 font-semibold text-right">Monthly Inflow</th>
                            <th className="py-2.5 px-3 font-semibold">Account State</th>
                            <th className="py-2.5 px-4 font-semibold text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-neutral-100">
                          {filteredCompanies.length === 0 ? (
                            <tr>
                              <td colSpan={7} className="py-8 text-center text-neutral-500">
                                No matching subscriber companies found.
                              </td>
                            </tr>
                          ) : (
                            filteredCompanies.map((c) => {
                              const isBusy = busyId === c.id;
                              const isConfirmingDelete = confirmDeleteCompanyId === c.id;
                              return (
                                <tr key={c.id} className="hover:bg-neutral-50/70">
                                  <td className="py-3 px-4">
                                    <div className="font-semibold text-[#222528] flex flex-wrap items-center gap-1.5">
                                      <span>{c.name}</span>
                                      {c.permanentResidence && (
                                        <span className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-semibold">
                                          Permanent Residence
                                        </span>
                                      )}
                                    </div>
                                    <div className="text-[11px] text-neutral-500">
                                      {c.registrationNumber} · {c.industry}
                                    </div>
                                  </td>
                                  <td className="py-3 px-3">
                                    <select
                                      disabled={isBusy}
                                      value={c.planId}
                                      onChange={(e) =>
                                        void handleUpdateCompanyPlan(
                                          c,
                                          e.target.value as SubscriptionPlanId
                                        )
                                      }
                                      className="px-2 py-1 text-xs border border-neutral-300 rounded bg-white"
                                    >
                                      {(data.plans || []).map((p) => (
                                        <option key={p.id} value={p.id}>
                                          {p.name.replace(' Package', '')} ({currency}
                                          {p.monthlyPrice.toLocaleString()})
                                        </option>
                                      ))}
                                    </select>
                                  </td>
                                  <td className="py-3 px-3 tabular-nums text-neutral-700">
                                    <div>
                                      {c.activeSiteCount} / {c.maxSites ?? '∞'} sites
                                    </div>
                                    <div className="text-[11px] text-neutral-500">
                                      {c.activeUserCount} active · {c.suspendedUserCount} suspended
                                    </div>
                                  </td>
                                  <td className="py-3 px-3">
                                    <select
                                      disabled={isBusy}
                                      value={c.billingStatus}
                                      onChange={(e) =>
                                        void handleUpdateCompanyBilling(
                                          c,
                                          e.target.value as
                                            | 'ACTIVE'
                                            | 'TRIAL'
                                            | 'PAST_DUE'
                                            | 'CANCELLED'
                                        )
                                      }
                                      className={`px-2 py-1 text-xs border rounded font-medium ${
                                        c.billingStatus === 'ACTIVE'
                                          ? 'bg-green-50 border-green-300 text-green-800'
                                          : c.billingStatus === 'TRIAL'
                                          ? 'bg-blue-50 border-blue-300 text-blue-800'
                                          : c.billingStatus === 'CANCELLED'
                                          ? 'bg-red-50 border-red-300 text-red-800'
                                          : 'bg-amber-50 border-amber-300 text-amber-800'
                                      }`}
                                    >
                                      {c.billingStatus === 'PENDING_PAYMENT' && (
                                        <option value="PENDING_PAYMENT" disabled>
                                          AWAITING PAYMENT VERIFICATION
                                        </option>
                                      )}
                                      <option value="ACTIVE">PAID ACTIVE</option>
                                      <option value="TRIAL">14-DAY TRIAL</option>
                                      <option value="PAST_DUE">PAST DUE</option>
                                      <option value="CANCELLED">CANCELED (NON-PAYMENT)</option>
                                    </select>
                                    {c.billingStatus === 'TRIAL' && c.trialEndsAt && (
                                      <div className="text-[10px] text-blue-700 mt-0.5 tabular-nums">
                                        Ends {c.trialEndsAt}
                                      </div>
                                    )}
                                    <div className="text-[10px] text-neutral-500 mt-0.5 tabular-nums">
                                      {c.autoBillingEnabled
                                        ? `Auto-Debit ON (${c.bankAccountSummary || c.paymentMethodSummary || 'Mandate'})`
                                        : c.bankAccountSummary
                                        ? `Paused (${c.bankAccountSummary})`
                                        : 'No Subscriber Bank Registered'}
                                      {c.nextBillingDate ? ` · Next ${c.nextBillingDate}` : ''}
                                    </div>
                                    <div className="mt-1">
                                      {c.legalConsentVersion ? (
                                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-green-50 border border-green-200 text-green-800 text-[10px] font-medium">
                                          POPIA &amp; SA Terms Accepted ({c.legalConsentVersion})
                                        </span>
                                      ) : (
                                        <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-500 text-[10px]">
                                          POPIA Mandate Pending
                                        </span>
                                      )}
                                    </div>
                                  </td>
                                  <td className="py-3 px-3 text-right tabular-nums">
                                    <div
                                      className={`font-bold ${
                                        c.monthlyRevenue > 0
                                          ? 'text-[#2E7D32]'
                                          : 'text-neutral-400'
                                      }`}
                                    >
                                      {currency}
                                      {c.monthlyRevenue.toLocaleString()}
                                    </div>
                                    <div className="text-[10px] text-neutral-400">
                                      Tier {currency}
                                      {c.monthlyPrice.toLocaleString()}/mo
                                    </div>
                                  </td>
                                  <td className="py-3 px-3">
                                    <span
                                      className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold ${
                                        c.status === 'ACTIVE'
                                          ? 'bg-green-100 text-green-800'
                                          : 'bg-red-100 text-red-800'
                                      }`}
                                    >
                                      {c.status}
                                    </span>
                                    {c.autoSuspendedForNonPayment && (
                                      <div className="text-[10px] text-red-700 font-medium mt-0.5 max-w-[190px]">
                                        Auto-suspended (non-payment)
                                      </div>
                                    )}
                                  </td>
                                  <td className="py-3 px-4 text-right whitespace-nowrap">
                                    {isConfirmingDelete ? (
                                      <div className="inline-flex items-center gap-1.5">
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => void handleDeleteCompany(c)}
                                          className="px-2.5 py-1 rounded bg-red-600 hover:bg-red-700 text-white font-semibold cursor-pointer disabled:opacity-60"
                                        >
                                          Confirm Delete
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setConfirmDeleteCompanyId(null)}
                                          className="px-2 py-1 rounded border border-neutral-300 bg-white text-neutral-700 cursor-pointer"
                                        >
                                          Cancel
                                        </button>
                                      </div>
                                    ) : (
                                      <div className="inline-flex items-center gap-1.5">
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => void handleToggleCompanyStatus(c)}
                                          className={`px-2.5 py-1 rounded border font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-60 ${
                                            c.status === 'ACTIVE'
                                              ? 'border-amber-300 text-amber-800 hover:bg-amber-50'
                                              : 'border-green-300 text-green-800 hover:bg-green-50'
                                          }`}
                                        >
                                          {c.status === 'ACTIVE' ? (
                                            <>
                                              <PauseCircle className="w-3.5 h-3.5" />
                                              <span>Suspend</span>
                                            </>
                                          ) : (
                                            <>
                                              <PlayCircle className="w-3.5 h-3.5" />
                                              <span>Activate</span>
                                            </>
                                          )}
                                        </button>
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => setConfirmDeleteCompanyId(c.id)}
                                          className="p-1.5 rounded border border-red-200 text-red-700 hover:bg-red-50 cursor-pointer disabled:opacity-60"
                                          title="Delete company and its accounts"
                                        >
                                          <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                      </div>
                                    )}
                                  </td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* SUBSCRIBER USER ACCOUNTS TABLE (Visible on Finance Overview & Account Management tabs) */}
                {(activeTab === 'finance' || activeTab === 'accounts') && data && (
                  <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs overflow-hidden">
                    <div className="px-4 py-3 border-b border-neutral-200 flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="text-sm font-semibold text-[#222528]">
                          Subscribed User Accounts ({filteredAccounts.length})
                        </h2>
                        <p className="text-[11px] text-neutral-500">
                          View all active and suspended subscribers; suspend to revoke sessions or delete permanently.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="relative">
                          <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            value={accountQuery}
                            onChange={(e) => setAccountQuery(e.target.value)}
                            placeholder="Search name, email, company..."
                            className="pl-8 pr-3 py-1.5 text-xs border border-neutral-300 rounded bg-white focus:outline-none focus:ring-1 focus:ring-[#4CAF50]"
                          />
                        </div>
                        <select
                          value={accountRoleFilter}
                          onChange={(e) =>
                            setAccountRoleFilter(e.target.value as 'ALL' | 'ADMIN' | 'CONTRACTOR')
                          }
                          className="px-2.5 py-1.5 text-xs border border-neutral-300 rounded bg-white"
                        >
                          <option value="ALL">All Roles</option>
                          <option value="ADMIN">Administrator</option>
                          <option value="CONTRACTOR">Registered User</option>
                        </select>
                        <select
                          value={accountStatusFilter}
                          onChange={(e) =>
                            setAccountStatusFilter(e.target.value as 'ALL' | 'ACTIVE' | 'SUSPENDED')
                          }
                          className="px-2.5 py-1.5 text-xs border border-neutral-300 rounded bg-white"
                        >
                          <option value="ALL">All States</option>
                          <option value="ACTIVE">Active</option>
                          <option value="SUSPENDED">Suspended</option>
                        </select>
                      </div>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead>
                          <tr className="bg-neutral-50 border-b border-neutral-200 text-neutral-500">
                            <th className="py-2.5 px-4 font-semibold">Account Holder</th>
                            <th className="py-2.5 px-3 font-semibold">Role</th>
                            <th className="py-2.5 px-3 font-semibold">Company &amp; Plan</th>
                            <th className="py-2.5 px-3 font-semibold">Last Sign-In</th>
                            <th className="py-2.5 px-3 font-semibold">Status</th>
                            <th className="py-2.5 px-4 font-semibold text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-neutral-100">
                          {filteredAccounts.length === 0 ? (
                            <tr>
                              <td colSpan={6} className="py-8 text-center text-neutral-500">
                                No subscribed accounts match the selected filters.
                              </td>
                            </tr>
                          ) : (
                            filteredAccounts.map((acct) => {
                              const isBusy = busyId === acct.id;
                              const isConfirmingDelete = confirmDeleteUserId === acct.id;
                              return (
                                <tr key={acct.id} className="hover:bg-neutral-50/70">
                                  <td className="py-3 px-4">
                                    <div className="font-semibold text-[#222528] flex flex-wrap items-center gap-1.5">
                                      <span>{acct.name}</span>
                                      {acct.permanentResidence && (
                                        <span className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-semibold">
                                          Permanent
                                        </span>
                                      )}
                                    </div>
                                    <div className="text-[11px] text-neutral-500">{acct.email}</div>
                                  </td>
                                  <td className="py-3 px-3 font-medium text-neutral-700">
                                    {acct.role === 'CONTRACTOR' ? 'Registered User' : 'Administrator'}
                                  </td>
                                  <td className="py-3 px-3">
                                    <div className="font-medium text-[#222528]">{acct.companyName}</div>
                                    <div className="text-[11px] text-neutral-500 tabular-nums">
                                      {acct.companyPlanName} · {currency}
                                      {acct.companyMonthlyPrice.toLocaleString()}/mo
                                      {acct.companyStatus === 'SUSPENDED' ? ' (Company Suspended)' : ''}
                                    </div>
                                  </td>
                                  <td className="py-3 px-3 text-neutral-500 tabular-nums">
                                    {acct.lastLoginAt
                                      ? new Date(acct.lastLoginAt).toLocaleDateString()
                                      : 'Never'}
                                  </td>
                                  <td className="py-3 px-3">
                                    <span
                                      className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold ${
                                        acct.status === 'ACTIVE'
                                          ? 'bg-green-100 text-green-800'
                                          : 'bg-red-100 text-red-800'
                                      }`}
                                    >
                                      {acct.status}
                                    </span>
                                    {acct.autoSuspendedForNonPayment && (
                                      <div className="text-[10px] text-red-700 font-medium mt-0.5">
                                        Auto-suspended (non-payment)
                                      </div>
                                    )}
                                  </td>
                                  <td className="py-3 px-4 text-right whitespace-nowrap">
                                    {isConfirmingDelete ? (
                                      <div className="inline-flex items-center gap-1.5">
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => void handleDeleteUser(acct)}
                                          className="px-2.5 py-1 rounded bg-red-600 hover:bg-red-700 text-white font-semibold cursor-pointer disabled:opacity-60"
                                        >
                                          Confirm Delete
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setConfirmDeleteUserId(null)}
                                          className="px-2 py-1 rounded border border-neutral-300 bg-white text-neutral-700 cursor-pointer"
                                        >
                                          Cancel
                                        </button>
                                      </div>
                                    ) : (
                                      <div className="inline-flex items-center gap-1.5">
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => void handleToggleUserStatus(acct)}
                                          className={`px-2.5 py-1 rounded border font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-60 ${
                                            acct.status === 'ACTIVE'
                                              ? 'border-amber-300 text-amber-800 hover:bg-amber-50'
                                              : 'border-green-300 text-green-800 hover:bg-green-50'
                                          }`}
                                        >
                                          {acct.status === 'ACTIVE' ? (
                                            <>
                                              <PauseCircle className="w-3.5 h-3.5" />
                                              <span>Suspend</span>
                                            </>
                                          ) : (
                                            <>
                                              <PlayCircle className="w-3.5 h-3.5" />
                                              <span>Activate</span>
                                            </>
                                          )}
                                        </button>
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => setConfirmDeleteUserId(acct.id)}
                                          className="p-1.5 rounded border border-red-200 text-red-700 hover:bg-red-50 cursor-pointer disabled:opacity-60"
                                          title="Permanently delete user account"
                                        >
                                          <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                      </div>
                                    )}
                                  </td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </main>
      </div>
    </div>
  );
};
