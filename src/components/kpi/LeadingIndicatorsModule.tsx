import React, { useState } from 'react';
import {
  Award,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Eye,
  Plus,
  ShieldCheck,
  TrendingUp,
  Users,
} from 'lucide-react';
import type { DashboardSummary } from '../../types/she';
import type { QuickModalType } from '../QuickLinkModals';

interface LeadingIndicatorsModuleProps {
  summary: DashboardSummary;
  onOpenQuickModal: (modal: QuickModalType) => void;
  onOpenSheFile: () => void;
}

export const LeadingIndicatorsModule: React.FC<LeadingIndicatorsModuleProps> = ({
  summary,
  onOpenQuickModal,
  onOpenSheFile,
}) => {
  const { leading } = summary.safetyKpis;
  const { rollingTotalHours } = summary.safetyKpis;
  const [hoveredMonthIdx, setHoveredMonthIdx] = useState<number | null>(null);

  const auditPct = Math.min(100, Math.round((leading.auditsCompleted / Math.max(1, leading.auditsTarget)) * 100));
  const obsPct = Math.min(100, Math.round((leading.observationsLogged / Math.max(1, leading.observationsTarget)) * 100));
  const meetingPct = Math.min(100, Math.round((leading.safetyMeetingsCount / Math.max(1, leading.safetyMeetingsTarget)) * 100));

  const activeMonth =
    hoveredMonthIdx !== null
      ? leading.monthlyTrend[hoveredMonthIdx]
      : leading.monthlyTrend[leading.monthlyTrend.length - 1];

  return (
    <section className="space-y-4">
      {/* Module Header */}
      <div className="bg-white rounded-md border border-[#E5E7EB] px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-md bg-green-50 border border-green-200 text-[#16A34A] flex items-center justify-center shrink-0">
            <TrendingUp className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-500">
              <span className="font-semibold text-[#166534]">Leading Indicators Module</span>
              <span aria-hidden="true">·</span>
              <span>Proactive Preventive Controls</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                Composite Control Score: {leading.leadingIndexScore.toFixed(1)}%
              </span>
            </div>
            <h2 className="font-display text-base font-semibold text-[#222528] mt-0.5">
              Preventive Inspections, Hazard Observations, Training &amp; SHE Readiness
            </h2>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onOpenQuickModal('workHours')}
            className="px-3 py-2 bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium rounded inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Clock className="w-3.5 h-3.5" />
            <span>Submit Hours</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenQuickModal('audit')}
            className="px-3 py-2 bg-[#16A34A] hover:bg-[#15803D] text-white text-xs font-medium rounded inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Log Audit</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenQuickModal('observation')}
            className="px-3 py-2 bg-[#222528] hover:bg-black text-white text-xs font-medium rounded inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Observation</span>
          </button>
        </div>
      </div>

      {/* 6 Executive Leading Scorecards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
        <ProLeadingCard
          label="Leading Index"
          subtitle="5-Pillar Proactive Score"
          value={`${leading.leadingIndexScore.toFixed(1)}%`}
          benchmark="Target >= 80.0%"
          attainment={leading.leadingIndexScore}
          icon={TrendingUp}
        />
        <ProLeadingCard
          label="Safe Work Hours"
          subtitle="Current Period Exposure"
          value={leading.workHours.toLocaleString('en-US')}
          benchmark={`Rolling: ${rollingTotalHours.toLocaleString('en-US')} hrs`}
          attainment={100}
          icon={Users}
        />
        <ProLeadingCard
          label="Site Audits"
          subtitle="Inspections Completed"
          value={`${leading.auditsCompleted} / ${leading.auditsTarget}`}
          benchmark={`${auditPct}% of target`}
          attainment={auditPct}
          icon={ClipboardCheck}
        />
        <ProLeadingCard
          label="Observations"
          subtitle="Proactive Hazard Hunts"
          value={`${leading.observationsLogged} / ${leading.observationsTarget}`}
          benchmark={`${obsPct}% of target`}
          attainment={obsPct}
          icon={Eye}
        />
        <ProLeadingCard
          label="Safety Meetings"
          subtitle="Toolbox Talks & DSTIs"
          value={`${leading.safetyMeetingsCount} / ${leading.safetyMeetingsTarget}`}
          benchmark={`${meetingPct}% of target`}
          attainment={meetingPct}
          icon={Award}
        />
        <ProLeadingCard
          label="SHE File LTO"
          subtitle="Statutory Readiness"
          value={`${leading.sheCompliancePercent.toFixed(1)}%`}
          benchmark={`Training: ${leading.trainingCompletionPercent.toFixed(1)}% (${leading.trainingCompletedCount}/${leading.trainingTotalCount})`}
          attainment={leading.sheCompliancePercent}
          icon={ShieldCheck}
        />
      </div>

      {/* Main Analytics Row: Semi-Circular Readiness Gauge + Multi-Series Proactive Velocity Chart */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Semi-Circular Proactive Control Gauge & Attainment Matrix */}
        <div className="lg:col-span-5 bg-white rounded-md border border-[#E5E7EB] p-4 flex flex-col justify-between space-y-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[#222528]">
                Proactive Control Readiness Gauge
              </h3>
              <p className="text-[11px] text-neutral-500">
                Real-time weighted attainment across 5 leading safety pillars
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenSheFile}
              className="text-xs font-semibold text-[#16A34A] hover:underline cursor-pointer whitespace-nowrap"
            >
              SHE File &rarr;
            </button>
          </div>

          <div className="flex flex-col items-center py-1">
            <LeadingArcGauge percent={leading.leadingIndexScore} />
            <div className="grid grid-cols-2 gap-4 w-full mt-2 pt-3 border-t border-neutral-100 text-xs tabular-nums">
              <div>
                <div className="text-[11px] text-neutral-500">Work Permit Velocity</div>
                <div className="font-semibold text-[#222528]">
                  {leading.permitClosureRatePercent.toFixed(1)}% closed ({leading.permitsCompleted}/
                  {leading.permitsCompleted + leading.permitsPending})
                </div>
              </div>
              <div>
                <div className="text-[11px] text-neutral-500">Training Certified</div>
                <div className="font-semibold text-[#222528]">
                  {leading.trainingCompletionPercent.toFixed(1)}% ({leading.trainingCompletedCount}/
                  {leading.trainingTotalCount})
                </div>
              </div>
            </div>
          </div>

          <div className="space-y-2 text-xs">
            <PillarProgress label="SHE File License To Operate" percent={leading.sheCompliancePercent} />
            <PillarProgress label="Workforce Induction & Training" percent={leading.trainingCompletionPercent} />
            <PillarProgress label="Audits & Site Inspections" percent={auditPct} />
            <PillarProgress label="Safety Observations" percent={obsPct} />
            <PillarProgress label="Toolbox Safety Meetings" percent={meetingPct} />
          </div>
        </div>

        {/* Multi-Series Leading Velocity SVG Chart */}
        <div className="lg:col-span-7 bg-white rounded-md border border-[#E5E7EB] p-4 flex flex-col justify-between">
          <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
            <div>
              <h3 className="text-sm font-semibold text-[#222528]">
                6-Month Preventive Activity Velocity
              </h3>
              <p className="text-[11px] text-neutral-500">
                Monthly preventive observations, safety meetings, and site audits vs exposure hours
              </p>
            </div>
            <div className="text-right text-[11px] tabular-nums">
              <div className="font-semibold text-[#222528]">
                {activeMonth.month} · {activeMonth.observations} Obs / {activeMonth.meetings} Mtgs /{' '}
                {activeMonth.audits} Audits
              </div>
              <div className="text-neutral-500">
                Exposure: {activeMonth.workHours.toLocaleString('en-US')} hrs
              </div>
            </div>
          </div>

          <LeadingSvgVelocityChart
            data={leading.monthlyTrend}
            hoveredIdx={hoveredMonthIdx}
            onHover={setHoveredMonthIdx}
          />

          <div className="mt-3 pt-2.5 border-t border-neutral-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-neutral-600">
            <div className="flex items-center gap-4">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#16A34A] inline-block" />
                Observations
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#2563EB] inline-block" />
                Toolbox Meetings
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#0F172A] inline-block" />
                Audits &amp; Inspections
              </span>
            </div>
            <span className="text-neutral-400">Hover months to inspect proactive counts</span>
          </div>
        </div>
      </div>

      {/* Live Leading Feeds Row: Recent Preventive Activities + Recent Work Hours Submissions */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        <div className="lg:col-span-7 bg-white rounded-md border border-[#E5E7EB] overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-neutral-200 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-[#222528]">
                Live Proactive Safety Activity Feed
              </h3>
              <p className="text-[11px] text-neutral-500">
                Audits, hazard observations, and toolbox meetings logged across visible sites
              </p>
            </div>
            <button
              type="button"
              onClick={() => onOpenQuickModal('meeting')}
              className="text-xs font-medium text-[#16A34A] hover:underline cursor-pointer whitespace-nowrap"
            >
              + Record Meeting
            </button>
          </div>
          {leading.recentActivities.length === 0 ? (
            <div className="p-8 text-center text-xs text-neutral-500 space-y-2">
              <div>No proactive safety activities logged yet for this scope.</div>
              <button
                type="button"
                onClick={() => onOpenQuickModal('audit')}
                className="px-3 py-1.5 rounded bg-[#16A34A] text-white text-xs font-medium cursor-pointer"
              >
                Record First Audit or Observation
              </button>
            </div>
          ) : (
            <div className="divide-y divide-neutral-100 text-xs">
              {leading.recentActivities.map((act) => (
                <div
                  key={act.id}
                  className="px-4 py-2.5 flex items-start justify-between gap-3 hover:bg-neutral-50"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-[#222528] truncate">{act.title}</div>
                    <div className="text-[11px] text-neutral-500 mt-0.5 flex flex-wrap items-center gap-1.5 tabular-nums">
                      <span>{act.type.replace('_', ' ')}</span>
                      <span aria-hidden="true">·</span>
                      <span>By {act.recordedBy}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {act.recordedAt}
                        {act.recordedTime ? ` at ${act.recordedTime}` : ''}
                      </span>
                    </div>
                  </div>
                  <div className="text-[11px] font-semibold text-[#16A34A] shrink-0 text-right">
                    {act.scoreOrOutcome}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="lg:col-span-5 bg-white rounded-md border border-[#E5E7EB] overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-neutral-200 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-[#222528]">
                Work Hours Exposure Log
              </h3>
              <p className="text-[11px] text-neutral-500">
                Exposure denominator used to recalculate TRIR &amp; LTIR live
              </p>
            </div>
            <button
              type="button"
              onClick={() => onOpenQuickModal('workHours')}
              className="text-xs font-medium text-[#2563EB] hover:underline cursor-pointer whitespace-nowrap"
            >
              + Submit Hours
            </button>
          </div>
          {leading.recentWorkHours.length === 0 ? (
            <div className="p-8 text-center text-xs text-neutral-500">
              No work hours logs submitted for this project scope yet.
            </div>
          ) : (
            <div className="divide-y divide-neutral-100 text-xs">
              {leading.recentWorkHours.map((log) => (
                <div
                  key={log.id}
                  className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-neutral-50"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-[#222528] tabular-nums">
                      {log.hoursWorked.toLocaleString('en-US')} hrs · {log.headcount} workers
                    </div>
                    <div className="text-[11px] text-neutral-500 mt-0.5 tabular-nums">
                      {log.periodLabel} · {log.submittedBy} · {log.submittedAt}
                      {log.submittedTime ? ` at ${log.submittedTime}` : ''}
                    </div>
                  </div>
                  <CheckCircle2 className="w-4 h-4 text-[#16A34A] shrink-0" />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
};

function ProLeadingCard({
  label,
  subtitle,
  value,
  benchmark,
  attainment,
  icon: Icon,
}: {
  label: string;
  subtitle: string;
  value: string;
  benchmark: string;
  attainment: number;
  icon: React.ComponentType<{ className?: string }>;
}) {
  const clamped = Math.max(0, Math.min(100, attainment));
  const tone =
    clamped >= 80 ? 'text-[#16A34A]' : clamped >= 50 ? 'text-[#2563EB]' : 'text-[#D97706]';
  const barBg =
    clamped >= 80 ? 'bg-[#16A34A]' : clamped >= 50 ? 'bg-[#2563EB]' : 'bg-[#D97706]';

  return (
    <div className="bg-white rounded-md border border-[#E5E7EB] p-3.5 flex flex-col justify-between gap-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-[#222528] truncate">{label}</div>
          <div className="text-[11px] text-neutral-500 truncate">{subtitle}</div>
        </div>
        <Icon className={`w-4 h-4 shrink-0 ${tone}`} />
      </div>

      <div>
        <div className="text-xl font-bold text-[#222528] tabular-nums leading-tight">{value}</div>
        <div className="mt-2 h-1.5 w-full bg-neutral-100 rounded-full overflow-hidden">
          <div className={`h-full ${barBg}`} style={{ width: `${clamped}%` }} />
        </div>
      </div>

      <div className="text-[11px] text-neutral-500 tabular-nums truncate">{benchmark}</div>
    </div>
  );
}

function LeadingArcGauge({ percent }: { percent: number }) {
  const clamped = Math.max(0, Math.min(100, percent));
  const r = 68;
  const cx = 90;
  const cy = 84;
  const semiCircumference = Math.PI * r;
  const filled = (clamped / 100) * semiCircumference;
  const strokeColor = clamped >= 80 ? '#16A34A' : clamped >= 55 ? '#2563EB' : '#D97706';

  return (
    <div className="relative flex flex-col items-center">
      <svg viewBox="0 0 180 100" className="w-48 h-28">
        <path
          d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`}
          fill="none"
          stroke="#E5E7EB"
          strokeWidth="12"
          strokeLinecap="round"
        />
        <path
          d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`}
          fill="none"
          stroke={strokeColor}
          strokeWidth="12"
          strokeLinecap="round"
          strokeDasharray={`${filled} ${semiCircumference}`}
        />
        <text
          x={cx}
          y={cy - 14}
          textAnchor="middle"
          fontSize="22"
          fontWeight="700"
          fill="#111827"
          style={{ fontVariantNumeric: 'tabular-nums' }}
        >
          {clamped.toFixed(1)}%
        </text>
        <text x={cx} y={cy + 3} textAnchor="middle" fontSize="10" fill="#6B7280">
          Leading Safety Index
        </text>
      </svg>
    </div>
  );
}

function LeadingSvgVelocityChart({
  data,
  hoveredIdx,
  onHover,
}: {
  data: { month: string; audits: number; observations: number; meetings: number; workHours: number }[];
  hoveredIdx: number | null;
  onHover: (idx: number | null) => void;
}) {
  const maxCount = Math.max(12, ...data.flatMap((d) => [d.observations, d.meetings, d.audits]));
  const width = 560;
  const height = 210;
  const padL = 30;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const colW = plotW / Math.max(1, data.length);

  const ticks = [0, Math.round(maxCount * 0.33), Math.round(maxCount * 0.66), maxCount];

  return (
    <div className="w-full">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-52 overflow-visible">
        {ticks.map((tick) => {
          const y = padT + plotH - (tick / maxCount) * plotH;
          return (
            <g key={tick}>
              <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="#E5E7EB" strokeWidth="1" />
              <text
                x={padL - 6}
                y={y + 3}
                textAnchor="end"
                fontSize="10"
                fill="#6B7280"
                fontFamily="monospace"
              >
                {tick}
              </text>
            </g>
          );
        })}

        {data.map((d, i) => {
          const cx = padL + i * colW + colW * 0.5;
          const obsH = (d.observations / maxCount) * plotH;
          const mtgH = (d.meetings / maxCount) * plotH;
          const audH = (d.audits / maxCount) * plotH;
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
                x={cx - 17}
                y={padT + plotH - obsH}
                width="10"
                height={Math.max(3, obsH)}
                fill="#16A34A"
                rx="2"
              />
              <rect
                x={cx - 5}
                y={padT + plotH - mtgH}
                width="10"
                height={Math.max(3, mtgH)}
                fill="#2563EB"
                rx="2"
              />
              <rect
                x={cx + 7}
                y={padT + plotH - audH}
                width="10"
                height={Math.max(3, audH)}
                fill="#0F172A"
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
      </svg>
    </div>
  );
}

function PillarProgress({ label, percent }: { label: string; percent: number }) {
  const clamped = Math.max(0, Math.min(100, percent));
  const barColor =
    clamped >= 80 ? 'bg-[#16A34A]' : clamped >= 50 ? 'bg-[#2563EB]' : 'bg-[#D97706]';

  return (
    <div>
      <div className="flex justify-between text-[11px] mb-1">
        <span className="text-neutral-700">{label}</span>
        <span className="font-semibold text-[#222528] tabular-nums">{clamped.toFixed(1)}%</span>
      </div>
      <div className="h-1.5 bg-neutral-100 rounded-full overflow-hidden">
        <div className={`h-full ${barColor}`} style={{ width: `${clamped}%` }} />
      </div>
    </div>
  );
}
