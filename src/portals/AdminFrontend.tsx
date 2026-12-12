import React, { useState } from 'react';
import {
  Gauge,
  BarChart3,
  FolderOpen,
  Settings,
  CheckSquare,
  GraduationCap,
  FlaskConical,
  Landmark,
  List,
  FileText,
  RefreshCw,
  UserCircle,
  HelpCircle,
  LogOut,
  ChevronLeft,
  Menu,
  X,
  TrendingDown,
  TrendingUp,
  Cloud,
  CreditCard,
} from 'lucide-react';
import { DashboardView } from '../components/DashboardView';
import { LaggingLeadingKpiDashboard } from '../components/LaggingLeadingKpiDashboard';
import { SheFileView } from '../components/SheFileView';
import { AdminConsoleView } from '../components/AdminConsoleView';
import { SecondaryViews } from '../components/SecondaryViews';
import { SubscriptionBillingView } from '../components/SubscriptionBillingView';
import { PWAInstallButton } from '../components/PWAInstallButton';
import { BrandLogo } from '../components/BrandLogo';
import type { QuickModalType } from '../components/QuickLinkModals';
import type { CloudSyncProps } from '../App';
import type { DashboardSummary, Project, UserAccount } from '../types/she';

export type AdminRoute =
  | 'dashboard'
  | 'kpis'
  | 'lagging'
  | 'leading'
  | 'she-file'
  | 'admin'
  | 'billing'
  | 'tasks'
  | 'acknowledgments'
  | 'training'
  | 'sds'
  | 'sustainability'
  | 'lists'
  | 'reports'
  | 'offline-sync'
  | 'profile'
  | 'help';

interface AdminFrontendProps {
  user: UserAccount;
  activeRoute: AdminRoute;
  onNavigate: (route: AdminRoute) => void;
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

export const AdminFrontend: React.FC<AdminFrontendProps> = ({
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
  liveRevision,
  lastSyncAt,
  cloudSync,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [requestedAdminTab, setRequestedAdminTab] = useState<'approvals' | 'allocations'>('approvals');
  const [welcomeBanner, setWelcomeBanner] = useState<{
    companyName: string;
    planName: string;
    invoiceNumber?: string;
  } | null>(() => {
    try {
      const raw = localStorage.getItem(`thor_welcome_pending:${user.id}`);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });

  function dismissWelcomeBanner() {
    setWelcomeBanner(null);
    try {
      localStorage.removeItem(`thor_welcome_pending:${user.id}`);
    } catch {
      // Ignore storage errors
    }
  }

  const navItems: {
    id: AdminRoute;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: 'dashboard', label: 'Dashboard', icon: Gauge },
    { id: 'kpis', label: 'Safety Key Metrics (Pro)', icon: BarChart3 },
    { id: 'lagging', label: 'Lagging Indicators', icon: TrendingDown },
    { id: 'leading', label: 'Leading Indicators', icon: TrendingUp },
    { id: 'she-file', label: 'SHE File (License To Operate)', icon: FolderOpen },
    { id: 'admin', label: 'Admin', icon: Settings },
    { id: 'billing', label: 'Packages & Billing', icon: CreditCard },
    { id: 'tasks', label: 'My Tasks & CAPAs', icon: CheckSquare },
    { id: 'training', label: 'Training & Competency', icon: GraduationCap },
    { id: 'sds', label: 'Safety Data Sheets', icon: FlaskConical },
    { id: 'sustainability', label: 'Sustainability Disclosure', icon: Landmark },
    { id: 'lists', label: 'Projects Directory', icon: List },
    { id: 'reports', label: 'Reports & Audit Exports', icon: FileText },
    { id: 'offline-sync', label: 'Cloud Backup & Recovery', icon: RefreshCw },
    { id: 'profile', label: 'My Profile', icon: UserCircle },
    { id: 'help', label: 'Help', icon: HelpCircle },
  ];

  function handleNav(route: AdminRoute) {
    if (route === 'admin') {
      setRequestedAdminTab('approvals');
    }
    onNavigate(route);
    setMobileMenuOpen(false);
  }

  const headerTitleTablet =
    activeRoute === 'dashboard'
      ? 'Dashboard'
      : activeRoute === 'kpis'
      ? 'Safety Key Metrics — Executive Pro Suite'
      : activeRoute === 'lagging'
      ? 'Lagging Indicators Module'
      : activeRoute === 'leading'
      ? 'Leading Indicators Module'
      : activeRoute === 'she-file'
      ? 'SHE File — License To Operate'
      : activeRoute === 'admin'
      ? 'Admin'
      : activeRoute === 'billing'
      ? 'Packages & Play Store App'
      : navItems.find((n) => n.id === activeRoute)?.label || 'Admin';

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
              ADMIN PORTAL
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

      <nav className="flex-1 overflow-y-auto sidebar-scroll py-1.5 text-[13px]">
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeRoute === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleNav(item.id)}
              className={`w-full flex items-center gap-3 px-4 py-2.5 text-left transition-colors cursor-pointer ${
                isActive
                  ? 'bg-[#2E3338] text-white font-medium border-r-2 border-[#4CAF50]'
                  : 'text-neutral-200 hover:bg-[#2C3034] hover:text-white'
              }`}
            >
              <Icon className="w-4 h-4 text-neutral-300 shrink-0" />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="border-t border-white/10 p-3.5 bg-[#1B1D1F]">
        <div className="text-xs font-semibold text-white truncate">{user.name}</div>
        <div className="text-[11px] text-[#81C784] truncate mt-0.5">
          {user.role} · {user.companyName}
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
            {user.role}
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
          {welcomeBanner && (
            <div className="mx-3 sm:mx-5 mt-3 rounded-lg bg-[#222528] text-white border border-[#4CAF50]/45 p-3.5 sm:p-4 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start sm:items-center gap-3 min-w-0">
                <BrandLogo size="sm" />
                <div className="text-xs min-w-0">
                  <div className="font-bold text-white">
                    Welcome to THOR_ISO ESH Compliance, {user.name}
                  </div>
                  <p className="text-neutral-300 mt-0.5 leading-relaxed">
                    Your <strong className="text-[#81C784]">{welcomeBanner.planName}</strong> workspace for{' '}
                    <strong className="text-white">{welcomeBanner.companyName}</strong> is active
                    {welcomeBanner.invoiceNumber ? ` (${welcomeBanner.invoiceNumber})` : ''}. Start by adding your first construction site or allocating SHE File requirements.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    dismissWelcomeBanner();
                    handleNav('lists');
                  }}
                  className="px-3 py-1.5 rounded bg-[#4CAF50] hover:bg-[#43A047] text-white text-xs font-semibold cursor-pointer"
                >
                  Add First Site
                </button>
                <button
                  type="button"
                  onClick={dismissWelcomeBanner}
                  className="px-2.5 py-1.5 rounded bg-white/10 hover:bg-white/20 text-neutral-200 text-xs font-medium cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {activeRoute === 'dashboard' && (
            <DashboardView
              user={user}
              portalMode="ADMIN"
              summary={summary}
              projects={projects}
              selectedProjectId={selectedProjectId}
              onSelectProject={onSelectProject}
              onOpenSheFile={() => handleNav('she-file')}
              onOpenKpiDashboard={() => handleNav('kpis')}
              onOpenTasks={() => handleNav('tasks')}
              onOpenAdminConsole={() => handleNav('admin')}
              onOpenAllocateRequirements={() => {
                setRequestedAdminTab('allocations');
                onNavigate('admin');
                setMobileMenuOpen(false);
              }}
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

          {activeRoute === 'admin' && (
            <AdminConsoleView
              user={user}
              initialTab={requestedAdminTab}
              onDataChanged={onDataChanged}
              liveRevision={liveRevision}
            />
          )}

          {activeRoute === 'billing' && (
            <SubscriptionBillingView
              user={user}
              onDataChanged={onDataChanged}
              liveRevision={liveRevision}
            />
          )}

          {activeRoute !== 'dashboard' &&
            activeRoute !== 'kpis' &&
            activeRoute !== 'lagging' &&
            activeRoute !== 'leading' &&
            activeRoute !== 'she-file' &&
            activeRoute !== 'admin' &&
            activeRoute !== 'billing' && (
              <SecondaryViews
                route={activeRoute}
                user={user}
                summary={summary}
                projects={projects}
                onDataChanged={onDataChanged}
                onNavigate={(r) => handleNav(r as AdminRoute)}
                onUserUpdated={onUserUpdated}
                cloudSync={cloudSync}
              />
            )}
        </main>
      </div>
    </div>
  );
};
