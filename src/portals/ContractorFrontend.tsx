import React, { useState } from 'react';
import {
  Gauge,
  BarChart3,
  FolderOpen,
  CheckSquare,
  Clock,
  AlertTriangle,
  ClipboardCheck,
  UserCircle,
  HelpCircle,
  LogOut,
  ChevronLeft,
  Menu,
  X,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
  Cloud,
  RefreshCw,
  CreditCard,
} from 'lucide-react';
import { DashboardView } from '../components/DashboardView';
import { LaggingLeadingKpiDashboard } from '../components/LaggingLeadingKpiDashboard';
import { SheFileView } from '../components/SheFileView';
import { SecondaryViews } from '../components/SecondaryViews';
import { SubscriptionBillingView } from '../components/SubscriptionBillingView';
import { PWAInstallButton } from '../components/PWAInstallButton';
import { BrandLogo } from '../components/BrandLogo';
import type { QuickModalType } from '../components/QuickLinkModals';
import type { CloudSyncProps } from '../App';
import type { DashboardSummary, Project, UserAccount } from '../types/she';

export type ContractorRoute =
  | 'dashboard'
  | 'kpis'
  | 'lagging'
  | 'leading'
  | 'she-file'
  | 'tasks'
  | 'billing'
  | 'offline-sync'
  | 'profile'
  | 'help'
  | 'admin';

interface ContractorFrontendProps {
  user: UserAccount;
  activeRoute: ContractorRoute;
  onNavigate: (route: ContractorRoute) => void;
  onBack?: () => void;
  summary: DashboardSummary | null;
  projects: Project[];
  selectedProjectId: string;
  onSelectProject: (pid: string) => void;
  onDataChanged: () => void;
  onOpenQuickModal: (modal: QuickModalType) => void;
  onLogout: () => void;
  onUserUpdated?: (user: UserAccount) => void;
  liveStatus?: 'connected' | 'reconnecting';
  liveRevision?: number;
  lastSyncAt?: string;
  cloudSync?: CloudSyncProps;
}

export const ContractorFrontend: React.FC<ContractorFrontendProps> = ({
  user,
  activeRoute,
  onNavigate,
  onBack,
  summary,
  projects,
  selectedProjectId,
  onSelectProject,
  onDataChanged,
  onOpenQuickModal,
  onLogout,
  onUserUpdated,
  liveStatus,
  liveRevision = 0,
  lastSyncAt,
  cloudSync,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const isIndependentPaid = user.contractorAccessMode === 'INDEPENDENT_PAID';

  function handleNav(route: ContractorRoute) {
    onNavigate(route);
    setMobileMenuOpen(false);
  }

  const headerTitleTablet =
    activeRoute === 'dashboard'
      ? 'Home — Registered User'
      : activeRoute === 'kpis'
      ? 'My Safety Key Metrics (Pro)'
      : activeRoute === 'lagging'
      ? 'My Lagging Indicators Module'
      : activeRoute === 'leading'
      ? 'My Leading Indicators Module'
      : activeRoute === 'she-file'
      ? 'My SHE File — License To Operate'
      : activeRoute === 'tasks'
      ? 'My CAPAs & Work Permits'
      : activeRoute === 'billing'
      ? 'Contractor Pro Subscription & Billing'
      : activeRoute === 'offline-sync'
      ? 'Cloud Backup & Crash Recovery'
      : activeRoute === 'admin'
      ? 'Access Denied'
      : activeRoute === 'profile'
      ? 'My Profile'
      : 'Registered User Help';

  const headerTitlePhone =
    activeRoute === 'dashboard' ? 'Dashboard' : headerTitleTablet;

  const sidebarBody = (
    <div className="flex flex-col h-full bg-[#222528] text-white select-none">
      <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between">
        <div className="flex items-center gap-2.5 min-w-0">
          <BrandLogo size="xs" />
          <div className="min-w-0">
            <div className="text-xs font-bold tracking-wide text-white truncate">
              THOR_ISO ESH
            </div>
            <div className="text-[10px] text-[#81C784] font-semibold truncate">
              REGISTERED USER
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          className="lg:hidden text-neutral-400 hover:text-white cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Strictly Contractor-Scoped Navigation (No Admin Settings, No Other Contractors) */}
      <nav className="flex-1 overflow-y-auto sidebar-scroll py-1.5 text-[13px]">
        <NavBtn
          icon={Gauge}
          label="My Dashboard"
          active={activeRoute === 'dashboard'}
          onClick={() => handleNav('dashboard')}
        />
        <NavBtn
          icon={BarChart3}
          label="My Safety Key Metrics (Pro)"
          active={activeRoute === 'kpis'}
          onClick={() => handleNav('kpis')}
        />
        <NavBtn
          icon={TrendingDown}
          label="Lagging Indicators"
          active={activeRoute === 'lagging'}
          onClick={() => handleNav('lagging')}
        />
        <NavBtn
          icon={TrendingUp}
          label="Leading Indicators"
          active={activeRoute === 'leading'}
          onClick={() => handleNav('leading')}
        />
        <NavBtn
          icon={FolderOpen}
          label="My SHE File (License To Operate)"
          active={activeRoute === 'she-file'}
          onClick={() => handleNav('she-file')}
        />
        <NavBtn
          icon={CheckSquare}
          label="My CAPAs & Work Permits"
          active={activeRoute === 'tasks'}
          onClick={() => handleNav('tasks')}
        />

        <div className="px-4 pt-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
          Site Field Actions
        </div>
        <NavBtn
          icon={Clock}
          label="Submit Work Hours"
          active={false}
          onClick={() => {
            onOpenQuickModal('workHours');
            setMobileMenuOpen(false);
          }}
        />
        <NavBtn
          icon={AlertTriangle}
          label="Report Incident / Near Miss"
          active={false}
          onClick={() => {
            onOpenQuickModal('incident');
            setMobileMenuOpen(false);
          }}
        />
        <NavBtn
          icon={ClipboardCheck}
          label="Log Audit / Safety Meeting"
          active={false}
          onClick={() => {
            onOpenQuickModal('audit');
            setMobileMenuOpen(false);
          }}
        />

        <div className="px-4 pt-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
          Account &amp; Backup
        </div>
        {isIndependentPaid && (
          <NavBtn
            icon={CreditCard}
            label="Packages & Billing"
            active={activeRoute === 'billing'}
            onClick={() => handleNav('billing')}
          />
        )}
        <NavBtn
          icon={RefreshCw}
          label="Cloud Backup & Recovery"
          active={activeRoute === 'offline-sync'}
          onClick={() => handleNav('offline-sync')}
        />
        <NavBtn
          icon={UserCircle}
          label="My Profile"
          active={activeRoute === 'profile'}
          onClick={() => handleNav('profile')}
        />
        <NavBtn
          icon={HelpCircle}
          label="Help"
          active={activeRoute === 'help'}
          onClick={() => handleNav('help')}
        />
      </nav>

      <div className="border-t border-white/10 p-3.5 bg-[#1B1D1F]">
        <div className="text-xs font-semibold text-white truncate">{user.name}</div>
        <div className="text-[11px] text-amber-300 truncate mt-0.5">
          REGISTERED USER · {user.companyName}
        </div>
        <div className="text-[10px] text-[#81C784] mt-0.5 truncate">
          {isIndependentPaid ? 'Independent Contractor Pro' : 'Invited Projects · Free Access'}
        </div>
        <button
          type="button"
          onClick={onLogout}
          className="mt-2.5 w-full flex items-center justify-center gap-1.5 py-1.5 px-3 rounded bg-[#2C3034] hover:bg-[#383D42] text-xs text-neutral-200 cursor-pointer"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>Switch Portal / Logout</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#F5F5F5] flex flex-col">
      {/* Bright Green Top Bar */}
      <header className="h-12 bg-[#4CAF50] text-white sticky top-0 z-40 px-3 sm:px-4 flex items-center justify-between shadow-xs">
        <div className="flex items-center gap-1 min-w-[90px]">
          {activeRoute !== 'dashboard' ? (
            <button
              type="button"
              onClick={() => (onBack ? onBack() : handleNav('dashboard'))}
              className="inline-flex items-center gap-0.5 text-sm font-medium text-white bg-white/15 hover:bg-white/25 px-2 py-1 rounded cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
              <span>Back</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden inline-flex items-center gap-1.5 text-sm font-medium text-white cursor-pointer"
            >
              <Menu className="w-5 h-5" />
              <span className="text-xs">Menu</span>
            </button>
          )}
        </div>

        <div className="font-display font-medium text-[16px] text-center truncate">
          <span className="hidden lg:inline">{headerTitleTablet}</span>
          <span className="lg:hidden">{headerTitlePhone}</span>
        </div>

        <div className="flex items-center justify-end gap-2 min-w-[90px]">
          <PWAInstallButton variant="header" />
          {cloudSync && (
            <button
              type="button"
              onClick={() => handleNav('offline-sync')}
              className="hidden md:inline-flex items-center gap-1 text-[11px] font-medium bg-white/15 hover:bg-white/25 px-2 py-0.5 rounded cursor-pointer whitespace-nowrap"
              title={cloudSync.cloudEmail ? `Backed up to ${cloudSync.cloudEmail}` : 'Connect Google Cloud Backup'}
            >
              <Cloud className="w-3.5 h-3.5" />
              <span>
                {cloudSync.cloudStatus === 'synced'
                  ? 'Cloud Backed Up'
                  : cloudSync.cloudStatus === 'syncing'
                  ? 'Syncing...'
                  : 'Cloud Backup'}
              </span>
            </button>
          )}
          <span className="hidden sm:inline text-[11px] font-semibold bg-white/20 px-2 py-0.5 rounded">
            CONTRACTOR
          </span>
          {activeRoute !== 'dashboard' && (
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 text-white cursor-pointer ml-1"
            >
              <Menu className="w-5 h-5" />
            </button>
          )}
        </div>
      </header>

      <div className="flex-1 flex min-w-0">
        <aside className="hidden lg:block w-60 shrink-0 h-[calc(100vh-48px)] sticky top-12 border-r border-black/15">
          {sidebarBody}
        </aside>

        {mobileMenuOpen && (
          <div className="fixed inset-0 z-50 lg:hidden flex">
            <div className="fixed inset-0 bg-black/50" onClick={() => setMobileMenuOpen(false)} />
            <aside className="relative w-64 max-w-[82vw] h-full z-10 shadow-xl">
              {sidebarBody}
            </aside>
          </div>
        )}

        <main className="flex-1 min-w-0">
          {activeRoute === 'admin' && (
            <div className="p-6 sm:p-10 max-w-2xl mx-auto">
              <div className="bg-white rounded-md border border-red-200 shadow-xs p-8 text-center">
                <div className="w-14 h-14 rounded-full bg-red-100 text-red-600 flex items-center justify-center mx-auto mb-4">
                  <ShieldAlert className="w-8 h-8" />
                </div>
                <h1 className="font-display text-xl font-bold text-[#991B1B] mb-2">
                  Access Denied
                </h1>
                <p className="text-sm text-neutral-600 mb-4">
                  You are signed into the <strong>Registered User</strong> portal ({user.companyName}). Registered Users cannot access Administrator pages, view other contractors, or approve their own SHE File documents.
                </p>
                <button
                  type="button"
                  onClick={() => handleNav('dashboard')}
                  className="px-4 py-2 bg-[#4CAF50] hover:bg-[#43A047] text-white text-xs font-semibold rounded cursor-pointer"
                >
                  Return to Contractor Dashboard
                </button>
              </div>
            </div>
          )}

          {activeRoute === 'dashboard' && (
            <DashboardView
              user={user}
              portalMode="CONTRACTOR"
              summary={summary}
              projects={projects}
              selectedProjectId={selectedProjectId}
              onSelectProject={onSelectProject}
              onOpenSheFile={() => handleNav('she-file')}
              onOpenKpiDashboard={() => handleNav('kpis')}
              onOpenTasks={() => handleNav('tasks')}
              onOpenLaggingModule={() => handleNav('lagging')}
              onOpenLeadingModule={() => handleNav('leading')}
              onOpenQuickModal={onOpenQuickModal}
            />
          )}

          {(activeRoute === 'kpis' || activeRoute === 'lagging' || activeRoute === 'leading') && (
            <LaggingLeadingKpiDashboard
              user={user}
              summary={summary}
              projects={projects}
              selectedProjectId={selectedProjectId}
              onSelectProject={onSelectProject}
              onOpenQuickModal={onOpenQuickModal}
              onOpenSheFile={() => handleNav('she-file')}
              onDataChanged={onDataChanged}
              initialMode={
                activeRoute === 'lagging'
                  ? 'LAGGING'
                  : activeRoute === 'leading'
                  ? 'LEADING'
                  : 'BOTH'
              }
              liveStatus={liveStatus}
              lastSyncAt={lastSyncAt}
            />
          )}

          {activeRoute === 'she-file' && (
            <SheFileView
              user={user}
              projects={projects}
              selectedProjectId={selectedProjectId}
              onSelectProject={onSelectProject}
              onDataChanged={onDataChanged}
            />
          )}

          {activeRoute === 'billing' && isIndependentPaid && (
            <SubscriptionBillingView
              user={user}
              onDataChanged={onDataChanged}
              liveRevision={liveRevision}
            />
          )}

          {(activeRoute === 'tasks' ||
            activeRoute === 'offline-sync' ||
            activeRoute === 'profile' ||
            activeRoute === 'help') && (
            <SecondaryViews
              route={activeRoute}
              user={user}
              summary={summary}
              projects={projects}
              onDataChanged={onDataChanged}
              onNavigate={(r) =>
                handleNav(
                  r === 'she-file'
                    ? 'she-file'
                    : r === 'offline-sync'
                    ? 'offline-sync'
                    : 'dashboard'
                )
              }
              onUserUpdated={onUserUpdated}
              cloudSync={cloudSync}
            />
          )}
        </main>
      </div>
    </div>
  );
};

function NavBtn({
  icon: Icon,
  label,
  active,
  onClick,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`w-full flex items-center gap-3 px-4 py-2.5 text-left transition-colors cursor-pointer ${
        active
          ? 'bg-[#2E3338] text-white font-medium border-r-2 border-[#4CAF50]'
          : 'text-neutral-200 hover:bg-[#2C3034] hover:text-white'
      }`}
    >
      <Icon className="w-4 h-4 text-neutral-300 shrink-0" />
      <span className="truncate">{label}</span>
    </button>
  );
}
