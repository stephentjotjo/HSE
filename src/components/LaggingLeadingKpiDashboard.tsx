import React, { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { LaggingIndicatorsModule } from './kpi/LaggingIndicatorsModule';
import { LeadingIndicatorsModule } from './kpi/LeadingIndicatorsModule';
import type { DashboardSummary, Project, UserAccount } from '../types/she';
import type { QuickModalType } from './QuickLinkModals';

export type KpiModuleMode = 'BOTH' | 'LAGGING' | 'LEADING';

interface LaggingLeadingKpiDashboardProps {
  user: UserAccount;
  summary: DashboardSummary | null;
  projects: Project[];
  selectedProjectId: string;
  onSelectProject: (projectId: string) => void;
  onOpenQuickModal: (modal: QuickModalType) => void;
  onOpenSheFile: () => void;
  onDataChanged: () => void;
  initialMode?: KpiModuleMode;
  liveStatus?: 'connected' | 'reconnecting';
  lastSyncAt?: string;
}

export const LaggingLeadingKpiDashboard: React.FC<LaggingLeadingKpiDashboardProps> = ({
  user,
  summary,
  projects,
  selectedProjectId,
  onSelectProject,
  onOpenQuickModal,
  onOpenSheFile,
  onDataChanged,
  initialMode = 'BOTH',
  liveStatus = 'connected',
  lastSyncAt,
}) => {
  const [kpiFilter, setKpiFilter] = useState<KpiModuleMode>(initialMode);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    setKpiFilter(initialMode);
  }, [initialMode]);

  function handleManualRefresh() {
    setRefreshing(true);
    onDataChanged();
    setTimeout(() => setRefreshing(false), 350);
  }

  if (!summary) {
    return (
      <div className="p-6 space-y-4">
        <div className="h-10 w-72 bg-neutral-200 rounded animate-pulse" />
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="h-72 bg-white rounded border border-neutral-200 animate-pulse" />
          <div className="h-72 bg-white rounded border border-neutral-200 animate-pulse" />
        </div>
      </div>
    );
  }

  const { lagging, leading, proactiveToReactiveRatio, daysSinceLastLti, rollingTotalHours } =
    summary.safetyKpis;
  const formattedSyncTime =
    lastSyncAt ||
    new Date(summary.safetyKpis.generatedAt).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });

  return (
    <div className="p-4 sm:p-5 space-y-5 max-w-[1440px]">
      {/* Executive Header & Real-Time Telemetry Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-lg font-semibold text-[#222528]">
            {kpiFilter === 'LAGGING'
              ? 'Lagging Indicators Module'
              : kpiFilter === 'LEADING'
              ? 'Leading Indicators Module'
              : 'Safety Key Metrics — Executive Pro Suite'}
          </h1>
          <div className="text-xs text-neutral-500 flex flex-wrap items-center gap-2 mt-0.5">
            <span>
              Scope:{' '}
              <strong className="text-[#222528]">
                {user.role === 'CONTRACTOR' ? 'My Assigned Projects' : user.companyName}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1.5">
              <span
                className={`w-2 h-2 rounded-full ${
                  liveStatus === 'connected' ? 'bg-[#16A34A]' : 'bg-[#D97706]'
                }`}
              />
              <span>
                {liveStatus === 'connected' ? 'Live Real-Time Stream' : 'Reconnecting Stream'}
              </span>
            </span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">Updated {formattedSyncTime}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={selectedProjectId}
            onChange={(e) => onSelectProject(e.target.value)}
            className="text-xs bg-white border border-neutral-300 rounded px-2.5 py-2 text-[#222528] focus:outline-none focus:ring-1 focus:ring-[#4CAF50]"
            aria-label="Filter KPIs by project"
          >
            <option value="">
              {user.role === 'CONTRACTOR' ? 'All My Assigned Projects' : 'All Visible Projects'}
            </option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code} — {p.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={handleManualRefresh}
            className="px-3 py-2 bg-white hover:bg-neutral-50 border border-neutral-300 text-[#222528] text-xs font-medium rounded inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>Sync Now</span>
          </button>
        </div>
      </div>

      {/* Segmented Module Switcher + Executive Correlation Strip */}
      <div className="bg-white rounded-md border border-[#E5E7EB] p-3.5 flex flex-wrap items-center justify-between gap-4">
        <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-neutral-100 rounded-md">
          <button
            type="button"
            onClick={() => setKpiFilter('BOTH')}
            className={`px-3 py-1.5 rounded text-xs font-medium cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
              kpiFilter === 'BOTH'
                ? 'bg-[#222528] text-white shadow-xs'
                : 'text-neutral-700 hover:text-black'
            }`}
          >
            Executive Overview (Both Modules)
          </button>
          <button
            type="button"
            onClick={() => setKpiFilter('LAGGING')}
            className={`px-3 py-1.5 rounded text-xs font-medium cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
              kpiFilter === 'LAGGING'
                ? 'bg-[#DC2626] text-white shadow-xs'
                : 'text-neutral-700 hover:text-black'
            }`}
          >
            Lagging Indicators Module
          </button>
          <button
            type="button"
            onClick={() => setKpiFilter('LEADING')}
            className={`px-3 py-1.5 rounded text-xs font-medium cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
              kpiFilter === 'LEADING'
                ? 'bg-[#16A34A] text-white shadow-xs'
                : 'text-neutral-700 hover:text-black'
            }`}
          >
            Leading Indicators Module
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-5 text-xs tabular-nums">
          <div>
            <span className="text-neutral-500">TRIR / LTIR:</span>{' '}
            <strong className="text-[#222528]">
              {lagging.trir.toFixed(2)} / {lagging.ltir.toFixed(2)}
            </strong>
          </div>
          <div>
            <span className="text-neutral-500">Leading Index:</span>{' '}
            <strong className="text-[#16A34A]">{leading.leadingIndexScore.toFixed(1)}%</strong>
          </div>
          <div>
            <span className="text-neutral-500">Proactive Ratio:</span>{' '}
            <strong className="text-[#2563EB]">{proactiveToReactiveRatio} : 1</strong>
          </div>
          <div>
            <span className="text-neutral-500">LTI-Free:</span>{' '}
            <strong className="text-[#222528]">{daysSinceLastLti} days</strong>
          </div>
          <div>
            <span className="text-neutral-500">Rolling Hrs:</span>{' '}
            <strong className="text-[#222528]">
              {rollingTotalHours.toLocaleString('en-US')}
            </strong>
          </div>
        </div>
      </div>

      {/* Modular Views */}
      {(kpiFilter === 'BOTH' || kpiFilter === 'LEADING') && (
        <LeadingIndicatorsModule
          summary={summary}
          onOpenQuickModal={onOpenQuickModal}
          onOpenSheFile={onOpenSheFile}
        />
      )}

      {(kpiFilter === 'BOTH' || kpiFilter === 'LAGGING') && (
        <LaggingIndicatorsModule
          summary={summary}
          onOpenQuickModal={onOpenQuickModal}
          onDataChanged={onDataChanged}
        />
      )}
    </div>
  );
};
