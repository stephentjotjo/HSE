import React, { useState } from 'react';
import {
  Activity,
  AlertOctagon,
  CheckCircle2,
  Clock,
  Flame,
  Plus,
  ShieldAlert,
  TrendingDown,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type { CapaRecord, DashboardSummary } from '../../types/she';
import type { QuickModalType } from '../QuickLinkModals';

interface LaggingIndicatorsModuleProps {
  summary: DashboardSummary;
  onOpenQuickModal: (modal: QuickModalType) => void;
  onDataChanged: () => void;
}

export const LaggingIndicatorsModule: React.FC<LaggingIndicatorsModuleProps> = ({
  summary,
  onOpenQuickModal,
  onDataChanged,
}) => {
  const { lagging } = summary.safetyKpis;
  const { rollingTotalHours, daysSinceLastLti } = summary.safetyKpis;
  const [hoveredMonthIdx, setHoveredMonthIdx] = useState<number | null>(null);
  const [updatingCapaId, setUpdatingCapaId] = useState<string | null>(null);

  const trirDelta = Number((lagging.trir - lagging.trirTarget).toFixed(2));
  const ltirDelta = Number((lagging.ltir - lagging.ltirTarget).toFixed(2));
  const activeMonth =
    hoveredMonthIdx !== null
      ? lagging.monthlyTrend[hoveredMonthIdx]
      : lagging.monthlyTrend[lagging.monthlyTrend.length - 1];

  const incompleteCapas = summary.capa.items.filter((c) => c.status !== 'COMPLETE').slice(0, 6);

  async function handleUpdateCapaStatus(capa: CapaRecord, nextStatus: CapaRecord['status']) {
    setUpdatingCapaId(capa.id);
    try {
      await apiFetch(`/api/capas/${capa.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      onDataChanged();
    } finally {
      setUpdatingCapaId(null);
    }
  }

  return (
    <section className="space-y-4">
      {/* Module Header */}
      <div className="bg-white rounded-md border border-[#E5E7EB] px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-md bg-red-50 border border-red-200 text-[#DC2626] flex items-center justify-center shrink-0">
            <TrendingDown className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-500">
              <span className="font-semibold text-[#991B1B]">Lagging Indicators Module</span>
              <span aria-hidden="true">·</span>
              <span>Reactive Post-Incident Outcomes</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                Rolling Exposure: {rollingTotalHours.toLocaleString('en-US')} hrs
              </span>
            </div>
            <h2 className="font-display text-base font-semibold text-[#222528] mt-0.5">
              Injury Rates, Loss Severity &amp; Corrective Action Lag
            </h2>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onOpenQuickModal('incident')}
            className="px-3 py-2 bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-medium rounded inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Report Incident</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenQuickModal('capa')}
            className="px-3 py-2 bg-[#222528] hover:bg-black text-white text-xs font-medium rounded inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Create CAPA</span>
          </button>
        </div>
      </div>

      {/* 6 Executive Lagging Scorecards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
        <ProLaggingCard
          label="TRIR"
          subtitle="Total Recordable Rate"
          value={lagging.trir.toFixed(2)}
          benchmark={`Target <= ${lagging.trirTarget.toFixed(2)}`}
          variance={`${trirDelta <= 0 ? '' : '+'}${trirDelta.toFixed(2)} vs target`}
          status={lagging.trir <= lagging.trirTarget ? 'NOMINAL' : 'BREACH'}
          spark={lagging.monthlyTrend.map((m) => m.trir)}
          icon={AlertOctagon}
        />
        <ProLaggingCard
          label="LTIR"
          subtitle="Lost Time Injury Rate"
          value={lagging.ltir.toFixed(2)}
          benchmark={`Target <= ${lagging.ltirTarget.toFixed(2)}`}
          variance={`${ltirDelta <= 0 ? '' : '+'}${ltirDelta.toFixed(2)} vs target`}
          status={lagging.ltir <= lagging.ltirTarget ? 'NOMINAL' : 'BREACH'}
          spark={lagging.monthlyTrend.map((m) => m.ltir)}
          icon={Activity}
        />
        <ProLaggingCard
          label="Severity Rate"
          subtitle="Days Lost / 200k hrs"
          value={lagging.severityRate.toFixed(2)}
          benchmark={`${lagging.lostTimeCount} LTI case(s)`}
          variance={`DART ${lagging.dartRate.toFixed(2)}`}
          status={lagging.lostTimeCount === 0 ? 'NOMINAL' : 'WATCH'}
          spark={lagging.monthlyTrend.map((m) => m.severity)}
          icon={Flame}
        />
        <ProLaggingCard
          label="IFR"
          subtitle="All-Incident Freq. Rate"
          value={lagging.incidentFrequencyRate.toFixed(2)}
          benchmark={`${lagging.recordableCount} Recordable · ${lagging.nearMissCount} Near Miss`}
          variance="Per 200k exposure hrs"
          status={lagging.incidentFrequencyRate <= 6 ? 'NOMINAL' : 'WATCH'}
          spark={lagging.monthlyTrend.map((m) => m.incidents)}
          icon={ShieldAlert}
        />
        <ProLaggingCard
          label="LTI-Free Streak"
          subtitle="Days Since Last LTI"
          value={`${daysSinceLastLti}d`}
          benchmark="Goal >= 180 days"
          variance={lagging.lostTimeCount === 0 ? 'Zero LTI recorded' : `${lagging.lostTimeCount} active period LTI`}
          status={daysSinceLastLti >= 90 ? 'NOMINAL' : 'WATCH'}
          spark={[90, 102, 114, 120, 125, daysSinceLastLti]}
          icon={CheckCircle2}
        />
        <ProLaggingCard
          label="Overdue CAPAs"
          subtitle="Incomplete Past Due"
          value={`${lagging.capaOverduePercent}%`}
          benchmark={`${lagging.overdueCapaCount} overdue of ${lagging.totalIncompleteCapaCount}`}
          variance={`Closure rate ${lagging.capaClosureRatePercent.toFixed(1)}%`}
          status={lagging.overdueCapaCount === 0 ? 'NOMINAL' : 'BREACH'}
          spark={[45, 50, 60, 65, 70, lagging.capaOverduePercent]}
          icon={Clock}
        />
      </div>

      {/* Main Analytics Row: Dual-Series SVG Chart + Heinrich Safety Pyramid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Precision SVG Combo Chart */}
        <div className="lg:col-span-7 bg-white rounded-md border border-[#E5E7EB] p-4 flex flex-col justify-between">
          <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
            <div>
              <h3 className="text-sm font-semibold text-[#222528]">
                6-Month Lagging Rate Trajectory vs Target Benchmark
              </h3>
              <p className="text-[11px] text-neutral-500">
                TRIR &amp; LTIR calculated per 200,000 rolling work hours · Dashed line marks TRIR limit (2.50)
              </p>
            </div>
            <div className="text-right text-[11px] tabular-nums">
              <div className="font-semibold text-[#222528]">
                {activeMonth.month} · TRIR {activeMonth.trir.toFixed(2)} / LTIR{' '}
                {activeMonth.ltir.toFixed(2)}
              </div>
              <div className="text-neutral-500">
                Incidents: {activeMonth.incidents} · Severity: {activeMonth.severity.toFixed(1)}
              </div>
            </div>
          </div>

          <LaggingSvgTrendChart
            data={lagging.monthlyTrend}
            trirTarget={lagging.trirTarget}
            hoveredIdx={hoveredMonthIdx}
            onHover={setHoveredMonthIdx}
          />

          <div className="mt-3 pt-2.5 border-t border-neutral-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-neutral-600">
            <div className="flex items-center gap-4">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#DC2626] inline-block" />
                TRIR (Recordable Rate)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#2563EB] inline-block" />
                LTIR (Lost Time Rate)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-4 border-t-2 border-dashed border-[#D97706] inline-block" />
                TRIR Target ({lagging.trirTarget.toFixed(2)})
              </span>
            </div>
            <span className="text-neutral-400">Hover bars to inspect monthly values</span>
          </div>
        </div>

        {/* Heinrich Safety Pyramid & Loss Distribution */}
        <div className="lg:col-span-5 bg-white rounded-md border border-[#E5E7EB] p-4 flex flex-col justify-between space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-[#222528]">
              Safety Incident Pyramid &amp; Loss Classification
            </h3>
            <p className="text-[11px] text-neutral-500">
              Live severity stratification across scoped projects
            </p>
          </div>

          <div className="space-y-2.5 text-xs">
            <PyramidTier
              label="Lost Time Injuries (LTI)"
              count={lagging.lostTimeCount}
              max={Math.max(8, lagging.recordableCount + lagging.nearMissCount)}
              widthPct={42}
              barColor="bg-[#991B1B]"
              meta="OSHA / COIDA Lost Workday"
            />
            <PyramidTier
              label="Recordable Injuries (incl. LTI)"
              count={lagging.recordableCount}
              max={Math.max(8, lagging.recordableCount + lagging.nearMissCount)}
              widthPct={58}
              barColor="bg-[#DC2626]"
              meta="Medical Treatment / Restricted"
            />
            <PyramidTier
              label="Near Miss Incidents"
              count={lagging.nearMissCount}
              max={Math.max(8, lagging.recordableCount + lagging.nearMissCount)}
              widthPct={74}
              barColor="bg-[#EA580C]"
              meta="High-Potential Hazard Catches"
            />
            <PyramidTier
              label="Environmental Releases"
              count={lagging.environmentalCount}
              max={Math.max(8, lagging.environmentalCount + 4)}
              widthPct={88}
              barColor="bg-[#D97706]"
              meta="Spills, Dust & Waste Contraventions"
            />
            <PyramidTier
              label="Quality Non-Conformance Events"
              count={lagging.qualityEventCount}
              max={Math.max(8, lagging.qualityEventCount + 4)}
              widthPct={100}
              barColor="bg-[#2563EB]"
              meta="NCRs & Rework Triggers"
            />
          </div>

          <div className="pt-2.5 border-t border-neutral-100 flex items-center justify-between text-[11px] text-neutral-500 tabular-nums">
            <span>
              CAPA Closure: <strong className="text-[#222528]">{lagging.closedCapaCount}</strong> /{' '}
              {lagging.totalCapaCount} closed ({lagging.capaClosureRatePercent.toFixed(1)}%)
            </span>
            <span>
              Overdue: <strong className="text-[#DC2626]">{lagging.overdueCapaCount}</strong>
            </span>
          </div>
        </div>
      </div>

      {/* Live Registers Row: Recent Incidents + Actionable Open/Overdue CAPAs */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Recent Lagging Incidents Register */}
        <div className="lg:col-span-6 bg-white rounded-md border border-[#E5E7EB] overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-neutral-200 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-[#222528]">
                Live Lagging Events Register
              </h3>
              <p className="text-[11px] text-neutral-500">
                Updates immediately when incidents or near misses are logged
              </p>
            </div>
            <button
              type="button"
              onClick={() => onOpenQuickModal('incident')}
              className="text-xs font-medium text-[#DC2626] hover:underline cursor-pointer whitespace-nowrap"
            >
              + Log Event
            </button>
          </div>
          {lagging.recentIncidents.length === 0 ? (
            <div className="p-8 text-center text-xs text-neutral-500 space-y-2">
              <div>No lagging incidents recorded in this project scope.</div>
              <button
                type="button"
                onClick={() => onOpenQuickModal('incident')}
                className="px-3 py-1.5 rounded bg-[#222528] text-white text-xs font-medium cursor-pointer"
              >
                Log First Incident / Near Miss
              </button>
            </div>
          ) : (
            <div className="divide-y divide-neutral-100 text-xs">
              {lagging.recentIncidents.map((inc) => (
                <div key={inc.id} className="px-4 py-2.5 flex items-start justify-between gap-3 hover:bg-neutral-50">
                  <div className="min-w-0">
                    <div className="font-medium text-[#222528] truncate">{inc.title}</div>
                    <div className="text-[11px] text-neutral-500 mt-0.5 flex flex-wrap items-center gap-1.5 tabular-nums">
                      <span>{inc.category.replace('_', ' ')}</span>
                      <span aria-hidden="true">·</span>
                      <span>{inc.location}</span>
                      <span aria-hidden="true">·</span>
                      <span>{inc.dateOccurred}</span>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div
                      className={`text-[11px] font-semibold ${
                        inc.severity === 'CRITICAL' || inc.severity === 'HIGH'
                          ? 'text-[#DC2626]'
                          : inc.severity === 'MEDIUM'
                          ? 'text-[#D97706]'
                          : 'text-neutral-600'
                      }`}
                    >
                      {inc.severity}
                    </div>
                    <div className="text-[11px] text-neutral-400">{inc.status}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Actionable Open & Overdue CAPA Queue */}
        <div className="lg:col-span-6 bg-white rounded-md border border-[#E5E7EB] overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-neutral-200 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-[#222528]">
                Open &amp; Overdue CAPA Action Queue
              </h3>
              <p className="text-[11px] text-neutral-500">
                Close corrective actions directly to reduce overdue lag in real time
              </p>
            </div>
            <button
              type="button"
              onClick={() => onOpenQuickModal('capa')}
              className="text-xs font-medium text-[#222528] hover:underline cursor-pointer whitespace-nowrap"
            >
              + New CAPA
            </button>
          </div>

          {incompleteCapas.length === 0 ? (
            <div className="p-8 text-center text-xs text-neutral-500">
              All corrective &amp; preventive actions in this scope are complete.
            </div>
          ) : (
            <div className="divide-y divide-neutral-100 text-xs">
              {incompleteCapas.map((capa) => {
                const isOverdue = capa.dueDate < new Date().toISOString().slice(0, 10);
                return (
                  <div
                    key={capa.id}
                    className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 hover:bg-neutral-50"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-[#222528] truncate">{capa.title}</div>
                      <div className="text-[11px] text-neutral-500 mt-0.5 tabular-nums flex flex-wrap items-center gap-1.5">
                        <span>Owner: {capa.assignedTo}</span>
                        <span aria-hidden="true">·</span>
                        <span className={isOverdue ? 'text-[#DC2626] font-semibold' : ''}>
                          Due {capa.dueDate}
                          {isOverdue ? ' (Overdue)' : ''}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={updatingCapaId === capa.id}
                        onClick={() => void handleUpdateCapaStatus(capa, 'COMPLETE')}
                        className="px-2.5 py-1 rounded bg-[#16A34A] hover:bg-[#15803D] text-white text-[11px] font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap"
                      >
                        Mark Complete
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
};

function ProLaggingCard({
  label,
  subtitle,
  value,
  benchmark,
  variance,
  status,
  spark,
  icon: Icon,
}: {
  label: string;
  subtitle: string;
  value: string;
  benchmark: string;
  variance: string;
  status: 'NOMINAL' | 'WATCH' | 'BREACH';
  spark: number[];
  icon: React.ComponentType<{ className?: string }>;
}) {
  const accentText =
    status === 'NOMINAL'
      ? 'text-[#16A34A]'
      : status === 'WATCH'
      ? 'text-[#D97706]'
      : 'text-[#DC2626]';
  const strokeColor =
    status === 'NOMINAL' ? '#16A34A' : status === 'WATCH' ? '#D97706' : '#DC2626';

  return (
    <div className="bg-white rounded-md border border-[#E5E7EB] p-3.5 flex flex-col justify-between gap-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-[#222528] truncate">{label}</div>
          <div className="text-[11px] text-neutral-500 truncate">{subtitle}</div>
        </div>
        <Icon className={`w-4 h-4 shrink-0 ${accentText}`} />
      </div>

      <div className="flex items-end justify-between gap-2">
        <div>
          <div className="text-xl font-bold text-[#222528] tabular-nums leading-tight">
            {value}
          </div>
          <div className={`text-[11px] font-medium tabular-nums mt-0.5 ${accentText}`}>
            {variance}
          </div>
        </div>
        <MiniSparkline values={spark} stroke={strokeColor} />
      </div>

      <div className="pt-1.5 border-t border-neutral-100 text-[11px] text-neutral-500 tabular-nums truncate">
        {benchmark}
      </div>
    </div>
  );
}

function MiniSparkline({ values, stroke }: { values: number[]; stroke: string }) {
  const safe = values.length > 1 ? values : [0, 0];
  const min = Math.min(...safe);
  const max = Math.max(...safe);
  const span = max - min || 1;
  const pts = safe
    .map((v, idx) => {
      const x = (idx / (safe.length - 1)) * 56;
      const y = 20 - ((v - min) / span) * 16;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <svg viewBox="0 0 56 24" className="w-14 h-6 shrink-0" aria-hidden="true">
      <polyline
        fill="none"
        stroke={stroke}
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={pts}
      />
    </svg>
  );
}

function LaggingSvgTrendChart({
  data,
  trirTarget,
  hoveredIdx,
  onHover,
}: {
  data: { month: string; trir: number; ltir: number; incidents: number; severity: number }[];
  trirTarget: number;
  hoveredIdx: number | null;
  onHover: (idx: number | null) => void;
}) {
  const maxVal = Math.max(4.0, ...data.map((d) => d.trir + 0.5));
  const width = 560;
  const height = 190;
  const padL = 32;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const colW = plotW / Math.max(1, data.length);
  const targetY = padT + plotH - (trirTarget / maxVal) * plotH;

  const trirPoints = data
    .map((d, i) => {
      const x = padL + i * colW + colW * 0.5;
      const y = padT + plotH - (d.trir / maxVal) * plotH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <div className="w-full">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-48 overflow-visible">
        {[0, 1, 2, 3, 4].map((tick) => {
          const y = padT + plotH - (tick / maxVal) * plotH;
          if (y < padT - 2) return null;
          return (
            <g key={tick}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke="#E5E7EB"
                strokeWidth="1"
              />
              <text
                x={padL - 6}
                y={y + 3}
                textAnchor="end"
                fontSize="10"
                fill="#6B7280"
                fontFamily="monospace"
              >
                {tick.toFixed(1)}
              </text>
            </g>
          );
        })}

        {/* Target Benchmark Threshold Line */}
        <line
          x1={padL}
          y1={targetY}
          x2={width - padR}
          y2={targetY}
          stroke="#D97706"
          strokeWidth="1.5"
          strokeDasharray="4 4"
        />

        {/* Month Column Bars */}
        {data.map((d, i) => {
          const cx = padL + i * colW + colW * 0.5;
          const trirH = (d.trir / maxVal) * plotH;
          const ltirH = (d.ltir / maxVal) * plotH;
          const isHovered = hoveredIdx === i;
          return (
            <g
              key={d.month}
              onMouseEnter={() => onHover(i)}
              onMouseLeave={() => onHover(null)}
              className="cursor-pointer"
            >
              {isHovered && (
                <rect
                  x={padL + i * colW + 4}
                  y={padT}
                  width={colW - 8}
                  height={plotH}
                  fill="#F3F4F6"
                  rx="3"
                />
              )}
              <rect
                x={cx - 14}
                y={padT + plotH - trirH}
                width="12"
                height={Math.max(2, trirH)}
                fill="#DC2626"
                opacity={isHovered ? 1 : 0.85}
                rx="2"
              />
              <rect
                x={cx + 2}
                y={padT + plotH - ltirH}
                width="12"
                height={Math.max(2, ltirH)}
                fill="#2563EB"
                opacity={isHovered ? 1 : 0.85}
                rx="2"
              />
              <text
                x={cx}
                y={height - 6}
                textAnchor="middle"
                fontSize="11"
                fill={isHovered ? '#111827' : '#6B7280'}
                fontWeight={isHovered ? '600' : '400'}
              >
                {d.month}
              </text>
            </g>
          );
        })}

        {/* Smooth TRIR Trajectory Overlay */}
        <polyline
          fill="none"
          stroke="#991B1B"
          strokeWidth="2"
          points={trirPoints}
        />
        {data.map((d, i) => {
          const x = padL + i * colW + colW * 0.5;
          const y = padT + plotH - (d.trir / maxVal) * plotH;
          return (
            <circle
              key={`pt-${d.month}`}
              cx={x}
              cy={y}
              r={hoveredIdx === i ? 4.5 : 3}
              fill="#FFFFFF"
              stroke="#991B1B"
              strokeWidth="2"
            />
          );
        })}
      </svg>
    </div>
  );
}

function PyramidTier({
  label,
  count,
  max,
  widthPct,
  barColor,
  meta,
}: {
  label: string;
  count: number;
  max: number;
  widthPct: number;
  barColor: string;
  meta: string;
}) {
  const fillPct = Math.min(100, Math.round((count / Math.max(1, max)) * 100));
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-[#222528] truncate">{label}</span>
        <span className="text-[11px] text-neutral-500 tabular-nums shrink-0">
          <strong className="text-[#222528]">{count}</strong> · {meta}
        </span>
      </div>
      <div className="flex justify-center">
        <div
          className="h-3 bg-neutral-100 rounded overflow-hidden"
          style={{ width: `${widthPct}%` }}
        >
          <div className={`h-full ${barColor}`} style={{ width: `${Math.max(8, fillPct)}%` }} />
        </div>
      </div>
    </div>
  );
}
