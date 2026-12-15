import React, { useState } from 'react';
import {
  ChevronDown,
  FileText,
  Video,
  QrCode,
  AlertTriangle,
  MessageSquare,
  ShieldAlert,
  ShieldCheck,
  ArrowRight,
  Building2,
  FolderKanban,
  Users,
  Clock,
  BarChart3,
  ClipboardCheck,
} from 'lucide-react';
import type { DashboardSummary, Project, UserAccount } from '../types/she';
import type { QuickModalType } from './QuickLinkModals';

interface DashboardViewProps {
  user: UserAccount;
  portalMode: 'ADMIN' | 'CONTRACTOR';
  summary: DashboardSummary | null;
  projects: Project[];
  selectedProjectId: string;
  onSelectProject: (projectId: string) => void;
  onOpenSheFile: () => void;
  onOpenKpiDashboard: () => void;
  onOpenTasks: () => void;
  onOpenAdminConsole?: () => void;
  onOpenAllocateRequirements?: () => void;
  onOpenLaggingModule?: () => void;
  onOpenLeadingModule?: () => void;
  onOpenQuickModal: (modal: QuickModalType) => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  user,
  portalMode,
  summary,
  projects,
  selectedProjectId,
  onSelectProject,
  onOpenSheFile,
  onOpenKpiDashboard,
  onOpenTasks,
  onOpenAdminConsole,
  onOpenAllocateRequirements,
  onOpenLaggingModule,
  onOpenLeadingModule,
  onOpenQuickModal,
}) => {
  const [dashboardMenuOpen, setDashboardMenuOpen] = useState(false);

  if (!summary) {
    return (
      <div className="p-6 space-y-4">
        <div className="h-8 w-44 bg-neutral-200 rounded animate-pulse" />
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="h-28 bg-white rounded border border-[#E5E7EB] animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  const { kpis, tasks, capa, training, announcements, sheCompliance, roleStats, safetyKpis } =
    summary;
  const isApproved = sheCompliance.licenseToOperate === 'APPROVED';

  return (
    <div className="p-4 sm:p-5 space-y-4 max-w-[1440px]">
      {/* Sub-header row matching "My Dashboard ▾" in the reference screenshot */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative">
          <button
            type="button"
            onClick={() => setDashboardMenuOpen((v) => !v)}
            className="flex items-center gap-1.5 text-[15px] font-medium text-[#222528] hover:text-black cursor-pointer"
          >
            <span>
              {portalMode === 'ADMIN'
                ? 'My Dashboard (Administrator)'
                : 'My Dashboard (Registered User)'}
            </span>
            <ChevronDown className="w-4 h-4 text-neutral-600" />
          </button>
          {dashboardMenuOpen && (
            <div className="absolute left-0 mt-1.5 w-64 bg-white rounded shadow-md border border-neutral-200 py-1 z-30 text-sm">
              <button
                type="button"
                onClick={() => setDashboardMenuOpen(false)}
                className="w-full text-left px-3.5 py-2 hover:bg-neutral-100 font-medium text-[#222528] cursor-pointer"
              >
                Overview Dashboard
              </button>
              <button
                type="button"
                onClick={() => {
                  setDashboardMenuOpen(false);
                  onOpenKpiDashboard();
                }}
                className="w-full text-left px-3.5 py-2 hover:bg-neutral-100 text-neutral-700 cursor-pointer"
              >
                Lagging &amp; Leading Safety KPIs
              </button>
              <button
                type="button"
                onClick={() => {
                  setDashboardMenuOpen(false);
                  onOpenSheFile();
                }}
                className="w-full text-left px-3.5 py-2 hover:bg-neutral-100 text-neutral-700 cursor-pointer"
              >
                SHE File - License To Operate (122)
              </button>
              {portalMode === 'ADMIN' && onOpenAdminConsole && (
                <button
                  type="button"
                  onClick={() => {
                    setDashboardMenuOpen(false);
                    onOpenAdminConsole();
                  }}
                  className="w-full text-left px-3.5 py-2 hover:bg-neutral-100 text-neutral-700 cursor-pointer"
                >
                  Admin
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="dash-project-select" className="text-xs text-neutral-500">
            Project Scope:
          </label>
          <select
            id="dash-project-select"
            value={selectedProjectId}
            onChange={(e) => onSelectProject(e.target.value)}
            className="text-xs bg-white border border-neutral-300 rounded px-2.5 py-1.5 text-[#222528] focus:outline-none focus:ring-1 focus:ring-[#4CAF50]"
          >
            <option value="">
              {user.role === 'MASTER'
                ? 'All Companies & Projects'
                : user.role === 'ADMIN'
                ? 'All Company Projects'
                : 'My Assigned Projects'}
            </option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code} — {p.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* TOP KPI ROW: 6 White Cards matching exact design & small blue charts */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <KpiCard label="TRIR" tag="Lagging" value={kpis.trir.toFixed(2)} chartType="area1" />
        <KpiCard label="LTIR" tag="Lagging" value={kpis.ltir.toFixed(2)} chartType="area2" />
        <KpiCard label="Near Miss" tag="Lagging" value={String(kpis.nearMiss)} chartType="bars1" />
        <KpiCard label="Environmental" tag="Lagging" value={String(kpis.environmental)} chartType="bars2" />
        <KpiCard label="Quality Event" tag="Lagging" value={String(kpis.qualityEvent)} chartType="bars3" />
        <KpiCard
          label="Work Hours"
          tag="Leading"
          value={kpis.workHours.toLocaleString('en-US')}
          chartType="area3"
        />
      </div>

      {/* TWO CORE MODULES SUMMARY STRIP: (1) Lagging & Leading Safety KPIs + (2) SHE File License To Operate */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Module 1 Banner: License To Operate */}
        <div className="lg:col-span-7 bg-white rounded-md border border-[#E5E7EB] shadow-xs overflow-hidden flex flex-col justify-between">
          <div
            className={`px-4 py-3 flex flex-wrap items-center justify-between gap-3 ${
              isApproved ? 'bg-[#E8F5E9] text-[#1B5E20]' : 'bg-[#FEE2E2] text-[#991B1B]'
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              {isApproved ? (
                <ShieldCheck className="w-5 h-5 text-[#2E7D32] shrink-0" />
              ) : (
                <ShieldAlert className="w-5 h-5 text-[#DC2626] shrink-0" />
              )}
              <div className="min-w-0">
                <div className="text-xs sm:text-sm font-bold tracking-tight">
                  {isApproved
                    ? 'LICENSE TO OPERATE: APPROVED'
                    : 'NOT AUTHORISED TO START WORK - LICENSE TO OPERATE: DENIED'}
                </div>
                <div className="text-xs opacity-90">
                  SHE Compliance: <strong className="tabular-nums">{sheCompliance.compliancePercent.toFixed(1)}%</strong>
                  {' · '}
                  Critical: <strong className="tabular-nums">{sheCompliance.criticalComplete}/{sheCompliance.criticalTotal}</strong>
                  {' · '}
                  {sheCompliance.pendingApprovalCount} Pending · {sheCompliance.expiredCount} Expired
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {portalMode === 'ADMIN' && onOpenAllocateRequirements && (
                <button
                  type="button"
                  onClick={onOpenAllocateRequirements}
                  className="px-3 py-1.5 rounded text-xs font-semibold flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer bg-[#2B72B8] hover:bg-[#1E5B99] text-white"
                >
                  <ClipboardCheck className="w-3.5 h-3.5" />
                  <span>Allocate Requirements</span>
                </button>
              )}

              <button
                type="button"
                onClick={onOpenSheFile}
                className={`px-3 py-1.5 rounded text-xs font-semibold flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer ${
                  isApproved
                    ? 'bg-[#2E7D32] hover:bg-[#1B5E20] text-white'
                    : 'bg-[#DC2626] hover:bg-[#B91C1C] text-white'
                }`}
              >
                <span>SHE File ({sheCompliance.totalRequired})</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 divide-x divide-neutral-100 bg-white">
            {portalMode === 'ADMIN' ? (
              <>
                <RoleMiniStat
                  icon={Building2}
                  label={user.role === 'MASTER' ? 'Companies' : 'Company'}
                  value={user.role === 'MASTER' ? String(roleStats.totalCompanies ?? 0) : 'Active'}
                  sub={user.role === 'MASTER' ? `${roleStats.activeCompanies ?? 0} Active` : user.companyName}
                />
                <RoleMiniStat icon={FolderKanban} label="Projects" value={String(roleStats.totalProjects)} sub="Active sites" />
                <RoleMiniStat icon={Users} label="Contractors" value={String(roleStats.totalContractors ?? 0)} sub={`${sheCompliance.pendingApprovalCount} pending`} />
                <RoleMiniStat icon={Clock} label="Expiring Docs" value={String(roleStats.licensesExpiring ?? 0)} sub="Expired / <= 30d" />
              </>
            ) : (
              <>
                <RoleMiniStat icon={FolderKanban} label="My Projects" value={String(roleStats.totalProjects)} sub="Assigned sites" />
                <RoleMiniStat icon={ShieldCheck} label="My Compliance" value={`${roleStats.overallCompliancePercent.toFixed(1)}%`} sub="SHE File Index" />
                <RoleMiniStat icon={Users} label="Pending Review" value={String(sheCompliance.pendingApprovalCount)} sub="Awaiting Admin" />
                <RoleMiniStat icon={Clock} label="My Expiring Docs" value={String(roleStats.licensesExpiring ?? 0)} sub="Requires upload" />
              </>
            )}
          </div>
        </div>

        {/* Module 2 Banner: Strictly Lagging & Leading Safety KPIs */}
        <div className="lg:col-span-5 bg-white rounded-md border border-[#E5E7EB] shadow-xs p-4 flex flex-col justify-between gap-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5 text-sm font-semibold text-[#222528]">
                <BarChart3 className="w-4 h-4 text-[#4CAF50]" />
                <span>Lagging &amp; Leading Safety KPIs</span>
              </div>
              <p className="text-[11px] text-neutral-500 mt-0.5">
                Proactive preventive controls vs reactive incident outcomes
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenKpiDashboard}
              className="px-3 py-1.5 rounded bg-[#222528] hover:bg-black text-white text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>KPI Dashboard</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <button
              type="button"
              onClick={onOpenLaggingModule || onOpenKpiDashboard}
              className="p-2.5 rounded bg-red-50/70 hover:bg-red-100/70 border border-red-100 text-left cursor-pointer transition-colors"
            >
              <div className="flex items-center justify-between text-[11px] font-semibold text-[#991B1B]">
                <span>Lagging Module</span>
                <ArrowRight className="w-3 h-3" />
              </div>
              <div className="mt-1 flex items-baseline justify-between">
                <span className="text-neutral-600">TRIR / LTIR</span>
                <span className="font-bold text-[#222528] tabular-nums">
                  {safetyKpis.lagging.trir.toFixed(2)} / {safetyKpis.lagging.ltir.toFixed(2)}
                </span>
              </div>
            </button>
            <button
              type="button"
              onClick={onOpenLeadingModule || onOpenKpiDashboard}
              className="p-2.5 rounded bg-green-50/70 hover:bg-green-100/70 border border-green-100 text-left cursor-pointer transition-colors"
            >
              <div className="flex items-center justify-between text-[11px] font-semibold text-[#1B5E20]">
                <span>Leading Module</span>
                <ArrowRight className="w-3 h-3" />
              </div>
              <div className="mt-1 flex items-baseline justify-between">
                <span className="text-neutral-600">Leading Index</span>
                <span className="font-bold text-[#2E7D32] tabular-nums">
                  {safetyKpis.leading.leadingIndexScore.toFixed(1)}%
                </span>
              </div>
            </button>
          </div>
        </div>
      </div>

      {/* MAIN 2-COLUMN DASHBOARD BODY (Exact Layout Match to Attached Picture) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* LEFT COLUMN */}
        <div className="lg:col-span-6 space-y-4">
          {/* My Tasks Card */}
          <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs">
            <div className="px-4 py-3 border-b border-neutral-100">
              <h2 className="text-sm font-medium text-[#222528]">My Tasks</h2>
            </div>
            <div className="divide-y divide-neutral-100">
              <button
                type="button"
                onClick={onOpenTasks}
                className="w-full px-4 py-3 flex items-center justify-between hover:bg-neutral-50 transition-colors cursor-pointer text-left"
              >
                <span className="text-sm text-neutral-700">Management of Change</span>
                <span className="inline-flex items-center justify-center min-w-[26px] h-5 px-2 rounded-full bg-[#E53935] text-white text-xs font-semibold tabular-nums">
                  {tasks.mocCount}
                </span>
              </button>
              <button
                type="button"
                onClick={onOpenTasks}
                className="w-full px-4 py-3 flex items-center justify-between hover:bg-neutral-50 transition-colors cursor-pointer text-left"
              >
                <span className="text-sm text-neutral-700">Work Permit</span>
                <span className="inline-flex items-center justify-center min-w-[26px] h-5 px-2 rounded-full bg-[#E53935] text-white text-xs font-semibold tabular-nums">
                  {tasks.workPermitCount}
                </span>
              </button>
            </div>
          </div>

          {/* Incomplete CAPA Breakdown Card */}
          <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs">
            <div className="px-4 py-3 border-b border-neutral-100 flex items-center justify-between">
              <h2 className="text-sm font-medium text-[#222528]">Incomplete CAPA Breakdown</h2>
              <span className="text-[11px] text-neutral-400">Lagging Indicator</span>
            </div>
            <div className="p-5 grid grid-cols-1 sm:grid-cols-2 items-center gap-6">
              <div className="flex justify-center">
                <CapaDonut percent={capa.overduePercent} />
              </div>
              <div className="space-y-4 text-center">
                <div>
                  <div className="text-lg font-medium text-[#222528] tabular-nums">
                    {capa.overdueIncomplete}
                  </div>
                  <div className="text-xs text-neutral-500">Overdue Incomplete CAPAs</div>
                </div>
                <div>
                  <div className="text-lg font-medium text-[#222528] tabular-nums">
                    {capa.totalIncomplete}
                  </div>
                  <div className="text-xs text-neutral-500">Total Incomplete CAPAs</div>
                </div>
              </div>
            </div>
          </div>

          {/* Organization-wide Training Status Card */}
          <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs">
            <div className="px-4 py-3 border-b border-neutral-100 flex items-center justify-between">
              <h2 className="text-sm font-medium text-[#222528]">
                Organization-wide Training Status
              </h2>
              <span className="text-[11px] text-neutral-400">Leading Indicator</span>
            </div>
            <div className="p-5 flex justify-center">
              <TrainingDonut percent={training.completedPercent} />
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN */}
        <div className="lg:col-span-6 space-y-4">
          {/* Quick Links Card */}
          <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs">
            <div className="px-4 py-3 border-b border-neutral-100">
              <h2 className="text-sm font-medium text-[#222528]">Quick Links</h2>
            </div>
            <div className="py-1.5 divide-y divide-neutral-50">
              <QuickLinkRow icon={FileText} label="Report an Incident" onClick={() => onOpenQuickModal('incident')} />
              <QuickLinkRow icon={FileText} label="Create a CAPA" onClick={() => onOpenQuickModal('capa')} />
              <QuickLinkRow icon={FileText} label="Complete an Audit or Inspection" onClick={() => onOpenQuickModal('audit')} />
              <QuickLinkRow icon={FileText} label="Submit Work Hours" onClick={() => onOpenQuickModal('workHours')} />
              <QuickLinkRow icon={FileText} label="Record Work Observation" onClick={() => onOpenQuickModal('observation')} />
              <QuickLinkRow icon={FileText} label="Record Safety Meeting" onClick={() => onOpenQuickModal('meeting')} />
              <QuickLinkRow icon={Video} label="View Welcome Videos" onClick={() => onOpenQuickModal('videos')} />
              <QuickLinkRow icon={QrCode} label="Scan QR Code" onClick={() => onOpenQuickModal('qr')} />
            </div>
          </div>

          {/* Announcements and Alerts Card */}
          <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs">
            <div className="px-4 py-3 border-b border-neutral-100">
              <h2 className="text-sm font-medium text-[#222528]">Announcements and Alerts</h2>
            </div>
            <div className="p-4 space-y-3">
              {announcements.map((ann) => (
                <div
                  key={ann.id}
                  className="p-3.5 rounded border border-neutral-200 bg-white flex items-start gap-3"
                >
                  {ann.severity === 'WARNING' ? (
                    <div className="w-8 h-8 rounded-full bg-[#4CAF50] flex items-center justify-center shrink-0 mt-0.5">
                      <AlertTriangle className="w-4 h-4 text-white" />
                    </div>
                  ) : (
                    <div className="w-8 h-8 rounded-full bg-neutral-400 flex items-center justify-center shrink-0 mt-0.5">
                      <MessageSquare className="w-4 h-4 text-white" />
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-[#222528]">{ann.title}</div>
                    <p className="text-xs text-neutral-600 mt-1 leading-relaxed">{ann.message}</p>
                    <div className="text-xs text-[#4CAF50] font-medium mt-2">{ann.category}</div>
                    <div className="text-[11px] text-neutral-400 mt-1">{ann.timestampLabel}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

function KpiCard({
  label,
  tag,
  value,
  chartType,
}: {
  label: string;
  tag: 'Lagging' | 'Leading';
  value: string;
  chartType: 'area1' | 'area2' | 'area3' | 'bars1' | 'bars2' | 'bars3';
}) {
  return (
    <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs px-3 pt-3.5 pb-2.5 flex flex-col items-center justify-between text-center min-h-[118px]">
      <div>
        <div className="text-[11px] text-neutral-500 font-normal mb-0.5">{label}</div>
        <div className="text-[10px] text-neutral-400 mb-1">{tag}</div>
        <div className="text-base sm:text-[17px] font-semibold text-[#222528] tabular-nums">
          {value}
        </div>
      </div>
      <div className="w-full h-5 mt-2 flex items-end justify-center">
        <MiniChart type={chartType} />
      </div>
    </div>
  );
}

function MiniChart({ type }: { type: 'area1' | 'area2' | 'area3' | 'bars1' | 'bars2' | 'bars3' }) {
  if (type === 'area1') {
    return (
      <svg viewBox="0 0 100 18" className="w-full h-4" preserveAspectRatio="none">
        <path
          d="M0,18 L0,8 L18,9 L36,6 L55,8 L72,11 L88,12 L100,13 L100,18 Z"
          fill="#2B72B8"
        />
      </svg>
    );
  }
  if (type === 'area2') {
    return (
      <svg viewBox="0 0 100 18" className="w-full h-4" preserveAspectRatio="none">
        <path
          d="M0,18 L0,13 L25,13 L48,10 L70,8 L88,5 L100,5 L100,18 Z"
          fill="#2B72B8"
        />
      </svg>
    );
  }
  if (type === 'area3') {
    return (
      <svg viewBox="0 0 100 18" className="w-full h-4" preserveAspectRatio="none">
        <path
          d="M0,18 L0,7 L30,6 L65,5 L85,4 L95,12 L100,18 Z"
          fill="#2B72B8"
        />
      </svg>
    );
  }
  const bars =
    type === 'bars1'
      ? [10, 4, 8, 12, 6, 4, 10, 8, 6, 4, 12]
      : type === 'bars2'
      ? [3, 2, 4, 2, 5, 2, 12, 8, 2, 11, 2]
      : [12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12];

  return (
    <div className="flex items-end justify-center gap-1 h-4 w-full px-1">
      {bars.map((h, i) => (
        <div
          key={i}
          className="w-1 bg-[#2B72B8] rounded-t-[1px]"
          style={{ height: `${h}px` }}
        />
      ))}
    </div>
  );
}

function CapaDonut({ percent }: { percent: number }) {
  const clamped = Math.max(0, Math.min(100, percent));
  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (clamped / 100) * circumference;

  return (
    <div className="relative w-28 h-28 flex items-center justify-center">
      <svg viewBox="0 0 112 112" className="w-full h-full -rotate-90">
        <circle cx="56" cy="56" r={radius} fill="none" stroke="#E5E7EB" strokeWidth="8" />
        <circle
          cx="56"
          cy="56"
          r={radius}
          fill="none"
          stroke="#4CAF50"
          strokeWidth="8"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          strokeLinecap="butt"
        />
      </svg>
      <span className="absolute text-lg font-medium text-[#222528] tabular-nums">{clamped}%</span>
    </div>
  );
}

function TrainingDonut({ percent }: { percent: number }) {
  const greenPct = Math.max(0, Math.min(100, percent));
  const radius = 46;
  const circumference = 2 * Math.PI * radius;
  const greenLen = (greenPct / 100) * circumference;
  const redLen = circumference - greenLen;

  return (
    <div className="relative flex items-center justify-center py-2">
      <div className="flex items-center gap-2">
        <div className="flex items-center gap-1.5 -mt-6">
          <span className="text-xs font-medium text-[#222528] tabular-nums">
            {greenPct.toFixed(1)}%
          </span>
          <span className="w-6 h-[1px] bg-neutral-400 inline-block rotate-[18deg]" />
        </div>
        <svg viewBox="0 0 140 140" className="w-36 h-36 -rotate-90">
          <circle
            cx="70"
            cy="70"
            r={radius}
            fill="none"
            stroke="#D92D20"
            strokeWidth="36"
            strokeDasharray={`${redLen} ${circumference}`}
            strokeDashoffset={-greenLen}
          />
          <circle
            cx="70"
            cy="70"
            r={radius}
            fill="none"
            stroke="#4CAF50"
            strokeWidth="36"
            strokeDasharray={`${greenLen} ${circumference}`}
          />
        </svg>
      </div>
    </div>
  );
}

function QuickLinkRow({
  icon: Icon,
  label,
  onClick,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-neutral-50 transition-colors text-left cursor-pointer"
    >
      <Icon className="w-4 h-4 text-neutral-700 shrink-0" />
      <span className="text-xs sm:text-[13px] font-medium text-[#222528]">{label}</span>
    </button>
  );
}

function RoleMiniStat({
  icon: Icon,
  label,
  value,
  sub,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <div className="px-3.5 py-2.5 flex items-center gap-2.5">
      <Icon className="w-4 h-4 text-[#4CAF50] shrink-0" />
      <div className="min-w-0">
        <div className="text-[11px] text-neutral-500 truncate">{label}</div>
        <div className="text-sm font-semibold text-[#222528] tabular-nums">{value}</div>
        <div className="text-[11px] text-neutral-400 truncate">{sub}</div>
      </div>
    </div>
  );
}
