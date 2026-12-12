import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  FlaskConical,
  HelpCircle,
  Landmark,
  RefreshCw,
  ShieldCheck,
  UserCircle,
  Cloud,
  AlertTriangle,
  KeyRound,
  Lock,
  Copy,
  Check,
  LogOut,
  Smartphone,
} from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api';
import { exportSheIndexExcel, exportSheIndexPdf } from '../lib/exports';
import type { CloudSyncProps } from '../App';
import type {
  DashboardSummary,
  IncidentRecord,
  MergedSheItem,
  Project,
  SafetyActivityLog,
  UserAccount,
  WorkHoursLog,
} from '../types/she';
export type ActiveRoute =
  | 'dashboard'
  | 'she-file'
  | 'tasks'
  | 'acknowledgments'
  | 'training'
  | 'sds'
  | 'sustainability'
  | 'lists'
  | 'reports'
  | 'admin'
  | 'offline-sync'
  | 'profile'
  | 'help';

interface SecondaryViewsProps {
  route: Exclude<ActiveRoute, 'dashboard' | 'she-file' | 'admin'>;
  user: UserAccount;
  summary: DashboardSummary | null;
  projects: Project[];
  onDataChanged: () => void;
  onNavigate: (route: ActiveRoute) => void;
  onUserUpdated?: (user: UserAccount) => void;
  cloudSync?: CloudSyncProps;
}

export const SecondaryViews: React.FC<SecondaryViewsProps> = ({
  route,
  user,
  summary,
  projects,
  onDataChanged,
  onNavigate,
  onUserUpdated,
  cloudSync,
}) => {
  const [incidents, setIncidents] = useState<IncidentRecord[]>([]);
  const [activities, setActivities] = useState<SafetyActivityLog[]>([]);
  const [workHours, setWorkHours] = useState<WorkHoursLog[]>([]);
  const [syncMessage, setSyncMessage] = useState('');
  const [acknowledgedIds, setAcknowledgedIds] = useState<string[]>(['ack-1']);

  // Strong Authentication & Profile Security state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwNotice, setPwNotice] = useState('');
  const [pwError, setPwError] = useState('');
  const [pwBusy, setPwBusy] = useState(false);

  const [twoFactorSetup, setTwoFactorSetup] = useState<{
    secret: string;
    qrCodeDataUrl: string;
  } | null>(null);
  const [twoFactorPassword, setTwoFactorPassword] = useState('');
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [copiedBackup, setCopiedBackup] = useState(false);
  const [tfaNotice, setTfaNotice] = useState('');
  const [tfaError, setTfaError] = useState('');
  const [tfaBusy, setTfaBusy] = useState(false);

  const [sessionNotice, setSessionNotice] = useState('');
  const [sessionBusy, setSessionBusy] = useState(false);

  useEffect(() => {
    if (route === 'reports' || route === 'tasks' || route === 'training') {
      void Promise.all([
        apiFetch<{ incidents: IncidentRecord[] }>('/api/incidents').then((r) => setIncidents(r.incidents)),
        apiFetch<{ activities: SafetyActivityLog[]; workHoursLogs: WorkHoursLog[] }>('/api/activities').then((r) => {
          setActivities(r.activities);
          setWorkHours(r.workHoursLogs);
        }),
      ]).catch(() => undefined);
    }
  }, [route]);

  async function toggleTaskStatus(taskId: string, current: 'PENDING' | 'COMPLETED') {
    await apiFetch(`/api/tasks/${taskId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: current === 'PENDING' ? 'COMPLETED' : 'PENDING' }),
    });
    onDataChanged();
  }

  async function completeCapa(capaId: string) {
    await apiFetch(`/api/capas/${capaId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'COMPLETE' }),
    });
    onDataChanged();
  }

  async function handleExportProjectReport(kind: 'pdf' | 'excel') {
    const pid = projects[0]?.id;
    if (!pid) return;
    const res = await apiFetch<{
      items: MergedSheItem[];
      project: Project | null;
      summary: { compliancePercent: number; licenseToOperate: 'APPROVED' | 'DENIED' };
    }>(`/api/she/items?projectId=${encodeURIComponent(pid)}`);
    if (kind === 'pdf') {
      exportSheIndexPdf(
        res.items,
        res.project,
        res.summary.compliancePercent,
        res.summary.licenseToOperate
      );
    } else {
      exportSheIndexExcel(
        res.items,
        res.project,
        res.summary.compliancePercent,
        res.summary.licenseToOperate
      );
    }
  }

  if (route === 'tasks') {
    return (
      <div className="p-4 sm:p-5 space-y-4 max-w-[1200px]">
        <h1 className="font-display text-lg font-semibold text-[#222528]">My Tasks &amp; CAPAs</h1>

        <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs overflow-hidden">
          <div className="px-4 py-3 border-b border-neutral-200 text-sm font-semibold">
            Management of Change &amp; Work Permits
          </div>
          <div className="divide-y divide-neutral-100 text-xs">
            {summary?.tasks.items.map((t) => (
              <div key={t.id} className="p-3.5 flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-[#222528]">{t.title}</div>
                  <div className="text-neutral-500">
                    Type: {t.type.replace('_', ' ')} · Assigned: {t.assignedTo} · Due: {t.dueDate}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void toggleTaskStatus(t.id, t.status)}
                  className={`px-3 py-1.5 rounded font-medium cursor-pointer ${
                    t.status === 'COMPLETED'
                      ? 'bg-green-100 text-green-800'
                      : 'bg-[#4CAF50] text-white hover:bg-[#43A047]'
                  }`}
                >
                  {t.status === 'COMPLETED' ? 'Completed' : 'Mark Complete'}
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs overflow-hidden">
          <div className="px-4 py-3 border-b border-neutral-200 text-sm font-semibold">
            Active CAPA Register
          </div>
          <div className="divide-y divide-neutral-100 text-xs">
            {summary?.capa.items.map((c) => (
              <div key={c.id} className="p-3.5 flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-[#222528]">{c.title}</div>
                  <div className="text-neutral-500">
                    Source: {c.source} · Owner: {c.assignedTo} · Due: {c.dueDate}
                  </div>
                </div>
                {c.status === 'COMPLETE' ? (
                  <span className="px-2.5 py-1 rounded bg-green-100 text-green-800 font-semibold">
                    COMPLETE
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => void completeCapa(c.id)}
                    className="px-3 py-1.5 rounded bg-[#2B72B8] hover:bg-[#1E5B99] text-white font-medium cursor-pointer"
                  >
                    Close CAPA
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (route === 'acknowledgments') {
    const items = [
      { id: 'ack-1', title: 'OHSA Section 37(2) Mandatory Safety Agreement', date: '2026-11-01' },
      { id: 'ack-2', title: '2026 Company SHE Policy Statement (Signed by Sec 16.1)', date: '2026-11-15' },
      { id: 'ack-3', title: 'Zero-Tolerance Substance Abuse & Fitness Policy', date: '2026-12-01' },
    ];
    return (
      <div className="p-4 sm:p-5 space-y-4 max-w-[1000px]">
        <h1 className="font-display text-lg font-semibold text-[#222528]">My Acknowledgments</h1>
        <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs divide-y divide-neutral-100 text-xs">
          {items.map((it) => {
            const done = acknowledgedIds.includes(it.id);
            return (
              <div key={it.id} className="p-4 flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-[#222528]">{it.title}</div>
                  <div className="text-neutral-500">Issued: {it.date}</div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setAcknowledgedIds((prev) =>
                      prev.includes(it.id) ? prev : [...prev, it.id]
                    )
                  }
                  className={`px-3 py-1.5 rounded font-medium cursor-pointer ${
                    done ? 'bg-green-100 text-green-800' : 'bg-[#4CAF50] text-white'
                  }`}
                >
                  {done ? 'Acknowledged' : 'Sign & Acknowledge'}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (route === 'training') {
    return (
      <div className="p-4 sm:p-5 space-y-4 max-w-[1200px]">
        <h1 className="font-display text-lg font-semibold text-[#222528]">
          Organization Training &amp; Competency Status ({summary?.training.completedPercent.toFixed(1)}%)
        </h1>
        <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs overflow-hidden">
          <div className="divide-y divide-neutral-100 text-xs">
            {summary?.training.items.map((tr) => (
              <div key={tr.id} className="p-3.5 flex items-center justify-between">
                <div>
                  <div className="font-semibold text-[#222528]">{tr.workerName}</div>
                  <div className="text-neutral-500">{tr.courseName}</div>
                </div>
                <span
                  className={`px-2 py-0.5 rounded font-semibold ${
                    tr.status === 'COMPLETED'
                      ? 'bg-green-100 text-green-800'
                      : 'bg-red-100 text-red-800'
                  }`}
                >
                  {tr.status}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (route === 'sds') {
    const sdsList = [
      { name: 'Ultra-Low Sulphur Diesel (50ppm)', cas: '68476-34-6', hazard: 'Flammable Liquid · Cat 3', updated: '2026-08-12' },
      { name: 'Portland Cement (CEM II 42.5N)', cas: '65997-15-1', hazard: 'Skin & Eye Irritant · Silica', updated: '2026-09-03' },
      { name: 'Acetylene Gas (Welding Cylinders)', cas: '74-86-2', hazard: 'Extremely Flammable Gas', updated: '2026-10-19' },
      { name: 'Epoxy Floor Primer Part A/B', cas: '25068-38-6', hazard: 'Skin Sensitizer · PPE Required', updated: '2026-11-02' },
    ];
    return (
      <div className="p-4 sm:p-5 space-y-4 max-w-[1100px]">
        <h1 className="font-display text-lg font-semibold text-[#222528] flex items-center gap-2">
          <FlaskConical className="w-5 h-5 text-[#4CAF50]" />
          <span>Safety Data Sheets (HCS Reg 9A Register)</span>
        </h1>
        <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs divide-y divide-neutral-100 text-xs">
          {sdsList.map((s) => (
            <div key={s.cas} className="p-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-semibold text-[#222528]">{s.name}</div>
                <div className="text-neutral-500">CAS: {s.cas} · {s.hazard}</div>
              </div>
              <div className="text-neutral-400">16-Point SDS Verified {s.updated}</div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (route === 'sustainability') {
    return (
      <div className="p-4 sm:p-5 space-y-4 max-w-[1100px]">
        <h1 className="font-display text-lg font-semibold text-[#222528] flex items-center gap-2">
          <Landmark className="w-5 h-5 text-[#4CAF50]" />
          <span>Sustainability &amp; NEMA Environmental Disclosure</span>
        </h1>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
          <div className="bg-white p-4 rounded-md border border-[#E5E7EB] shadow-xs">
            <div className="text-neutral-500">Construction Waste Recycled</div>
            <div className="text-2xl font-bold text-[#222528] mt-1 tabular-nums">78.4%</div>
          </div>
          <div className="bg-white p-4 rounded-md border border-[#E5E7EB] shadow-xs">
            <div className="text-neutral-500">Environmental Incidents Logged</div>
            <div className="text-2xl font-bold text-[#222528] mt-1 tabular-nums">
              {summary?.kpis.environmental ?? 0}
            </div>
          </div>
          <div className="bg-white p-4 rounded-md border border-[#E5E7EB] shadow-xs">
            <div className="text-neutral-500">NEMA Water &amp; Dust Audits</div>
            <div className="text-2xl font-bold text-[#4CAF50] mt-1">Compliant</div>
          </div>
        </div>
      </div>
    );
  }

  if (route === 'lists') {
    return (
      <div className="p-4 sm:p-5 space-y-4 max-w-[1200px]">
        <h1 className="font-display text-lg font-semibold text-[#222528]">Projects Directory</h1>
        <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs divide-y divide-neutral-100 text-xs">
          {projects.map((p) => (
            <div key={p.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="font-semibold text-[#222528]">
                  {p.code} — {p.name}
                </div>
                <div className="text-neutral-500">
                  {p.location} · Client: {p.clientName}
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('she-file')}
                className="px-3 py-1.5 bg-[#4CAF50] hover:bg-[#43A047] text-white rounded font-medium cursor-pointer"
              >
                Open SHE File
              </button>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (route === 'reports') {
    return (
      <div className="p-4 sm:p-5 space-y-4 max-w-[1200px]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="font-display text-lg font-semibold text-[#222528]">
            EHS Reports &amp; Audit Logs
          </h1>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleExportProjectReport('pdf')}
              className="px-3 py-2 bg-[#222528] text-white rounded text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Export SHE Index PDF</span>
            </button>
            <button
              type="button"
              onClick={() => void handleExportProjectReport('excel')}
              className="px-3 py-2 bg-[#4CAF50] text-white rounded text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Export SHE Index Excel</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
          <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs overflow-hidden">
            <div className="px-4 py-3 border-b border-neutral-200 font-semibold text-sm">
              Incident &amp; Event Register ({incidents.length})
            </div>
            <div className="max-h-80 overflow-y-auto divide-y divide-neutral-100">
              {incidents.map((inc) => (
                <div key={inc.id} className="p-3">
                  <div className="font-semibold text-[#222528]">{inc.title}</div>
                  <div className="text-neutral-500">
                    {inc.category} · {inc.severity} · {inc.dateOccurred}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs overflow-hidden">
            <div className="px-4 py-3 border-b border-neutral-200 font-semibold text-sm">
              Audits, Observations &amp; Work Hours ({activities.length + workHours.length})
            </div>
            <div className="max-h-80 overflow-y-auto divide-y divide-neutral-100">
              {activities.map((a) => (
                <div key={a.id} className="p-3">
                  <div className="font-semibold text-[#222528]">{a.title}</div>
                  <div className="text-neutral-500 tabular-nums">
                    {a.type} · {a.scoreOrOutcome} · {a.recordedAt}
                    {a.recordedTime ? ` at ${a.recordedTime}` : ''}
                  </div>
                </div>
              ))}
              {workHours.map((w) => (
                <div key={w.id} className="p-3">
                  <div className="font-semibold text-[#222528]">
                    Work Hours Log: {w.hoursWorked.toLocaleString()} hrs ({w.headcount} workers)
                  </div>
                  <div className="text-neutral-500 tabular-nums">
                    {w.periodLabel} · Submitted by {w.submittedBy} · {w.submittedAt}
                    {w.submittedTime ? ` at ${w.submittedTime}` : ''}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (route === 'offline-sync') {
    const isLinked = Boolean(cloudSync?.cloudEmail);
    return (
      <div className="p-4 sm:p-5 max-w-2xl">
        <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs p-5 space-y-4 text-xs">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#222528]">
              <Cloud className="w-4 h-4 text-[#4CAF50]" />
              <span>Cloud Backup &amp; Crash Recovery (Firestore)</span>
            </div>
            <span
              className={`px-2 py-0.5 rounded font-semibold text-[11px] ${
                cloudSync?.cloudStatus === 'synced'
                  ? 'bg-green-100 text-green-800'
                  : cloudSync?.cloudStatus === 'syncing'
                  ? 'bg-blue-100 text-blue-800'
                  : cloudSync?.cloudStatus === 'error'
                  ? 'bg-red-100 text-red-800'
                  : 'bg-neutral-100 text-neutral-700'
              }`}
            >
              {cloudSync?.cloudStatus === 'synced'
                ? 'CLOUD CONNECTED'
                : cloudSync?.cloudStatus === 'syncing'
                ? 'SYNCING'
                : cloudSync?.cloudStatus === 'error'
                ? 'SYNC ERROR'
                : 'NOT LINKED'}
            </span>
          </div>

          <p className="text-neutral-600 leading-relaxed">
            All logged Leading Indicators (with Date &amp; Time), Incidents, CAPAs, SHE File records, Projects, and Allocations are backed up to Cloud Firestore so your data can be retrieved even after a server restart or system crash.
          </p>

          {isLinked ? (
            <div className="p-3 rounded bg-neutral-50 border border-neutral-200 space-y-1.5">
              <div className="text-neutral-500">
                Linked Cloud Account: <strong className="text-[#222528]">{cloudSync?.cloudEmail}</strong>
              </div>
              {cloudSync?.lastCloudResult && (
                <div className="text-neutral-600 tabular-nums">
                  Last Cloud Sync: <strong>{cloudSync.lastCloudResult.syncedAt}</strong> ·{' '}
                  {cloudSync.lastCloudResult.cloudRecordCount} records protected ·{' '}
                  {cloudSync.lastCloudResult.pushedCount} backed up ·{' '}
                  {cloudSync.lastCloudResult.restoredCount} retrieved from cloud
                </div>
              )}
            </div>
          ) : (
            <div className="p-3 rounded bg-amber-50 border border-amber-200 text-amber-900">
              Connect your Google account to activate automatic Cloud Firestore backup and crash recovery.
            </div>
          )}

          {cloudSync?.cloudError && (
            <div className="p-3 rounded bg-red-50 border border-red-200 text-red-800 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span className="break-all">{cloudSync.cloudError}</span>
            </div>
          )}

          {syncMessage && (
            <div className="p-3 rounded bg-green-50 border border-green-200 text-green-800 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{syncMessage}</span>
            </div>
          )}

          <div className="flex flex-wrap gap-2.5 pt-1">
            {!isLinked ? (
              <button
                type="button"
                onClick={async () => {
                  await cloudSync?.onConnectCloud();
                  setSyncMessage(`Google Cloud backup connected and synced at ${new Date().toLocaleTimeString()}`);
                }}
                className="px-4 py-2 bg-[#4CAF50] hover:bg-[#43A047] text-white rounded font-semibold inline-flex items-center gap-2 cursor-pointer"
              >
                <Cloud className="w-3.5 h-3.5" />
                <span>Connect Google Cloud Backup</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={async () => {
                  const res = await cloudSync?.onSyncCloudNow();
                  onDataChanged();
                  if (res) {
                    setSyncMessage(
                      `Cloud sync complete at ${res.syncedAt}: ${res.pushedCount} backed up, ${res.restoredCount} retrieved.`
                    );
                  } else {
                    setSyncMessage(`Server synchronized at ${new Date().toLocaleTimeString()}`);
                  }
                }}
                className="px-4 py-2 bg-[#4CAF50] hover:bg-[#43A047] text-white rounded font-semibold inline-flex items-center gap-2 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Backup &amp; Retrieve from Cloud Now</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (route === 'profile') {
    const pwChecks = {
      length: newPassword.length >= 8,
      upper: /[A-Z]/.test(newPassword),
      lower: /[a-z]/.test(newPassword),
      digit: /[0-9]/.test(newPassword),
      special: /[^A-Za-z0-9]/.test(newPassword),
    };
    const pwStrong =
      pwChecks.length && pwChecks.upper && pwChecks.lower && pwChecks.digit && pwChecks.special;

    async function handleChangePassword(e: React.FormEvent) {
      e.preventDefault();
      setPwError('');
      setPwNotice('');
      if (!pwStrong) {
        setPwError('New password must satisfy all 5 strength requirements below.');
        return;
      }
      if (newPassword !== confirmPassword) {
        setPwError('New password confirmation does not match.');
        return;
      }
      setPwBusy(true);
      try {
        const res = await apiFetch<{ ok: boolean; token: string; user: UserAccount }>(
          '/api/auth/password',
          {
            method: 'POST',
            body: JSON.stringify({ currentPassword, newPassword }),
          }
        );
        setAuthToken(res.token);
        onUserUpdated?.(res.user);
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
        setPwNotice('Password updated and all previous sessions rotated.');
      } catch (err) {
        setPwError(err instanceof Error ? err.message : 'Unable to update password');
      } finally {
        setPwBusy(false);
      }
    }

    async function handleStart2faSetup() {
      setTfaError('');
      setTfaNotice('');
      setBackupCodes(null);
      setTfaBusy(true);
      try {
        const res = await apiFetch<{ secret: string; qrCodeDataUrl: string }>(
          '/api/auth/2fa/setup',
          { method: 'POST' }
        );
        setTwoFactorSetup(res);
      } catch (err) {
        setTfaError(err instanceof Error ? err.message : 'Failed to start 2FA setup');
      } finally {
        setTfaBusy(false);
      }
    }

    async function handleEnable2fa(e: React.FormEvent) {
      e.preventDefault();
      setTfaError('');
      setTfaNotice('');
      setTfaBusy(true);
      try {
        const res = await apiFetch<{
          ok: boolean;
          user: UserAccount;
          backupCodes: string[];
        }>('/api/auth/2fa/enable', {
          method: 'POST',
          body: JSON.stringify({
            currentPassword: twoFactorPassword,
            code: twoFactorCode.trim(),
          }),
        });
        onUserUpdated?.(res.user);
        setBackupCodes(res.backupCodes);
        setTwoFactorSetup(null);
        setTwoFactorPassword('');
        setTwoFactorCode('');
        setTfaNotice('Two-Factor Authentication is now active on your account.');
      } catch (err) {
        setTfaError(err instanceof Error ? err.message : 'Failed to activate 2FA');
      } finally {
        setTfaBusy(false);
      }
    }

    async function handleDisable2fa(e: React.FormEvent) {
      e.preventDefault();
      setTfaError('');
      setTfaNotice('');
      setTfaBusy(true);
      try {
        const res = await apiFetch<{
          ok: boolean;
          token: string;
          user: UserAccount;
        }>('/api/auth/2fa/disable', {
          method: 'POST',
          body: JSON.stringify({
            currentPassword: twoFactorPassword,
            code: twoFactorCode.trim(),
          }),
        });
        setAuthToken(res.token);
        onUserUpdated?.(res.user);
        setTwoFactorPassword('');
        setTwoFactorCode('');
        setBackupCodes(null);
        setTfaNotice('Two-Factor Authentication has been disabled.');
      } catch (err) {
        setTfaError(err instanceof Error ? err.message : 'Failed to disable 2FA');
      } finally {
        setTfaBusy(false);
      }
    }

    async function handleLogoutOtherDevices() {
      setSessionNotice('');
      setSessionBusy(true);
      try {
        const res = await apiFetch<{ ok: boolean; token: string; user: UserAccount }>(
          '/api/auth/logout-all',
          { method: 'POST' }
        );
        setAuthToken(res.token);
        onUserUpdated?.(res.user);
        setSessionNotice('All other active devices and browsers have been signed out.');
      } catch {
        setSessionNotice('Unable to revoke other sessions right now.');
      } finally {
        setSessionBusy(false);
      }
    }

    async function handleCopyBackupCodes() {
      if (!backupCodes) return;
      try {
        await navigator.clipboard.writeText(backupCodes.join('\n'));
        setCopiedBackup(true);
        setTimeout(() => setCopiedBackup(false), 2000);
      } catch {
        setCopiedBackup(false);
      }
    }

    return (
      <div className="p-4 sm:p-5 max-w-4xl space-y-4">
        {/* Account Overview */}
        <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs p-5 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-neutral-100">
            <div className="flex items-center gap-3">
              <UserCircle className="w-10 h-10 text-[#4CAF50]" />
              <div>
                <div className="text-base font-semibold text-[#222528]">{user.name}</div>
                <div className="text-neutral-500">{user.jobTitle}</div>
              </div>
            </div>
            <span
              className={`px-2.5 py-1 rounded text-[11px] font-semibold inline-flex items-center gap-1.5 ${
                user.twoFactorEnabled
                  ? 'bg-green-100 text-green-800 border border-green-200'
                  : 'bg-amber-50 text-amber-800 border border-amber-200'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{user.twoFactorEnabled ? '2FA Protected' : 'Password Only (2FA Off)'}</span>
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
            <div>
              <div className="text-neutral-400">Role</div>
              <div className="font-semibold text-[#222528]">{user.role}</div>
            </div>
            <div>
              <div className="text-neutral-400">Company</div>
              <div className="font-semibold text-[#222528]">{user.companyName}</div>
            </div>
            <div>
              <div className="text-neutral-400">Email</div>
              <div className="font-semibold text-[#222528] break-all">{user.email}</div>
            </div>
            <div>
              <div className="text-neutral-400">Account Status</div>
              <div className="font-semibold text-green-700">{user.status}</div>
            </div>
          </div>
          {user.lastLoginAt && (
            <div className="pt-2 border-t border-neutral-100 text-[11px] text-neutral-500 tabular-nums">
              Last Verified Sign-In: {new Date(user.lastLoginAt).toLocaleString()}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Two-Factor Authentication Card */}
          <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs p-5 space-y-3 text-xs">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#222528]">
              <Smartphone className="w-4 h-4 text-[#4CAF50]" />
              <span>Two-Factor Authentication (Authenticator App)</span>
            </div>
            <p className="text-neutral-600 leading-relaxed">
              Require a time-based 6-digit code (Google Authenticator, Microsoft Authenticator, or Authy) every time you sign in with your password.
            </p>

            {tfaError && (
              <div className="p-2.5 rounded bg-red-50 border border-red-200 text-red-700">
                {tfaError}
              </div>
            )}
            {tfaNotice && (
              <div className="p-2.5 rounded bg-green-50 border border-green-200 text-green-800">
                {tfaNotice}
              </div>
            )}

            {backupCodes && (
              <div className="p-3 rounded-md bg-amber-50 border border-amber-200 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <strong className="text-amber-900">
                    Save Your 8 One-Time Recovery Codes
                  </strong>
                  <button
                    type="button"
                    onClick={() => void handleCopyBackupCodes()}
                    className="px-2 py-1 rounded bg-white border border-amber-300 text-amber-900 hover:bg-amber-100 inline-flex items-center gap-1 cursor-pointer"
                  >
                    {copiedBackup ? (
                      <Check className="w-3 h-3 text-green-700" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    <span>{copiedBackup ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                <p className="text-[11px] text-amber-800">
                  Store these securely offline. Each code works once if you lose access to your phone.
                </p>
                <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px]">
                  {backupCodes.map((c) => (
                    <div
                      key={c}
                      className="px-2 py-1 rounded bg-white border border-amber-200 text-center text-[#222528]"
                    >
                      {c}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {!user.twoFactorEnabled && !twoFactorSetup && (
              <button
                type="button"
                disabled={tfaBusy}
                onClick={() => void handleStart2faSetup()}
                className="px-4 py-2 rounded bg-[#4CAF50] hover:bg-[#43A047] text-white font-semibold inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>{tfaBusy ? 'Generating Secret...' : 'Enable Two-Factor Authentication'}</span>
              </button>
            )}

            {!user.twoFactorEnabled && twoFactorSetup && (
              <form onSubmit={handleEnable2fa} className="space-y-3 pt-1">
                <div className="p-3 rounded-md bg-neutral-50 border border-neutral-200 flex flex-col items-center gap-2 text-center">
                  <img
                    src={twoFactorSetup.qrCodeDataUrl}
                    alt="Scan 2FA QR Code"
                    className="w-40 h-40 rounded border border-neutral-200 bg-white"
                  />
                  <div className="text-[11px] text-neutral-600">
                    Scan with your Authenticator app, or enter secret manually:
                  </div>
                  <div className="px-2.5 py-1 rounded bg-white border border-neutral-200 font-mono text-[11px] text-[#222528] select-all break-all">
                    {twoFactorSetup.secret}
                  </div>
                </div>

                <div>
                  <label className="block font-medium text-neutral-700 mb-1">
                    Confirm Current Password
                  </label>
                  <input
                    type="password"
                    required
                    value={twoFactorPassword}
                    onChange={(e) => setTwoFactorPassword(e.target.value)}
                    className="w-full px-3 py-2 border border-neutral-300 rounded"
                  />
                </div>
                <div>
                  <label className="block font-medium text-neutral-700 mb-1">
                    Enter 6-Digit Authenticator Code
                  </label>
                  <input
                    type="text"
                    required
                    value={twoFactorCode}
                    onChange={(e) => setTwoFactorCode(e.target.value)}
                    placeholder="123456"
                    className="w-full px-3 py-2 border border-neutral-300 rounded font-mono tracking-widest"
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="submit"
                    disabled={tfaBusy}
                    className="px-4 py-2 rounded bg-[#4CAF50] hover:bg-[#43A047] text-white font-semibold cursor-pointer disabled:opacity-60"
                  >
                    {tfaBusy ? 'Activating...' : 'Verify & Enable 2FA'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTwoFactorSetup(null);
                      setTwoFactorCode('');
                      setTwoFactorPassword('');
                    }}
                    className="px-3 py-2 rounded border border-neutral-300 text-neutral-700 hover:bg-neutral-50 cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}

            {user.twoFactorEnabled && (
              <form onSubmit={handleDisable2fa} className="space-y-2.5 pt-2 border-t border-neutral-100">
                <div className="font-semibold text-[#222528]">Disable Two-Factor Authentication</div>
                <div>
                  <label className="block font-medium text-neutral-700 mb-1">
                    Current Password
                  </label>
                  <input
                    type="password"
                    required
                    value={twoFactorPassword}
                    onChange={(e) => setTwoFactorPassword(e.target.value)}
                    className="w-full px-3 py-2 border border-neutral-300 rounded"
                  />
                </div>
                <div>
                  <label className="block font-medium text-neutral-700 mb-1">
                    Current 6-Digit Authenticator or Recovery Code
                  </label>
                  <input
                    type="text"
                    required
                    value={twoFactorCode}
                    onChange={(e) => setTwoFactorCode(e.target.value)}
                    placeholder="123456"
                    className="w-full px-3 py-2 border border-neutral-300 rounded font-mono tracking-widest"
                  />
                </div>
                <button
                  type="submit"
                  disabled={tfaBusy}
                  className="px-3.5 py-2 rounded border border-red-200 text-red-700 hover:bg-red-50 font-semibold cursor-pointer disabled:opacity-60"
                >
                  {tfaBusy ? 'Disabling...' : 'Disable 2FA'}
                </button>
              </form>
            )}
          </div>

          {/* Strong Password & Session Control Card */}
          <div className="space-y-4">
            <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs p-5 space-y-3 text-xs">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#222528]">
                <Lock className="w-4 h-4 text-[#4CAF50]" />
                <span>
                  {user.role === 'MASTER' && user.passwordClaimed === false
                    ? 'Set Master Owner Password'
                    : 'Update Password'}
                </span>
              </div>

              {pwError && (
                <div className="p-2.5 rounded bg-red-50 border border-red-200 text-red-700">
                  {pwError}
                </div>
              )}
              {pwNotice && (
                <div className="p-2.5 rounded bg-green-50 border border-green-200 text-green-800">
                  {pwNotice}
                </div>
              )}

              <form onSubmit={handleChangePassword} className="space-y-2.5">
                {!(user.role === 'MASTER' && user.passwordClaimed === false) && (
                  <div>
                    <label className="block font-medium text-neutral-700 mb-1">
                      Current Password
                    </label>
                    <input
                      type="password"
                      required
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      className="w-full px-3 py-2 border border-neutral-300 rounded"
                    />
                  </div>
                )}
                <div>
                  <label className="block font-medium text-neutral-700 mb-1">
                    New Strong Password
                  </label>
                  <input
                    type="password"
                    required
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className="w-full px-3 py-2 border border-neutral-300 rounded"
                  />
                </div>
                <div className="grid grid-cols-2 gap-1.5 text-[11px] pt-0.5">
                  <div className={pwChecks.length ? 'text-green-700 font-medium' : 'text-neutral-500'}>
                    {pwChecks.length ? '✓' : '○'} 8+ characters
                  </div>
                  <div className={pwChecks.upper ? 'text-green-700 font-medium' : 'text-neutral-500'}>
                    {pwChecks.upper ? '✓' : '○'} Uppercase (A–Z)
                  </div>
                  <div className={pwChecks.lower ? 'text-green-700 font-medium' : 'text-neutral-500'}>
                    {pwChecks.lower ? '✓' : '○'} Lowercase (a–z)
                  </div>
                  <div className={pwChecks.digit ? 'text-green-700 font-medium' : 'text-neutral-500'}>
                    {pwChecks.digit ? '✓' : '○'} Number (0–9)
                  </div>
                  <div className={pwChecks.special ? 'text-green-700 font-medium' : 'text-neutral-500'}>
                    {pwChecks.special ? '✓' : '○'} Special symbol (!@#$)
                  </div>
                </div>
                <div>
                  <label className="block font-medium text-neutral-700 mb-1">
                    Confirm New Password
                  </label>
                  <input
                    type="password"
                    required
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="w-full px-3 py-2 border border-neutral-300 rounded"
                  />
                </div>
                <button
                  type="submit"
                  disabled={pwBusy}
                  className="px-4 py-2 rounded bg-[#222528] hover:bg-[#31363B] text-white font-semibold cursor-pointer disabled:opacity-60"
                >
                  {pwBusy ? 'Updating...' : 'Update Password'}
                </button>
              </form>
            </div>

            <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs p-5 space-y-2.5 text-xs">
              <div className="text-sm font-semibold text-[#222528]">Session Security</div>
              <p className="text-neutral-600">
                Sessions expire automatically after 12 hours. Immediately sign out all other phones or computers if a device is lost.
              </p>
              {sessionNotice && (
                <div className="p-2.5 rounded bg-green-50 border border-green-200 text-green-800">
                  {sessionNotice}
                </div>
              )}
              <button
                type="button"
                disabled={sessionBusy}
                onClick={() => void handleLogoutOtherDevices()}
                className="px-3.5 py-2 rounded border border-neutral-300 hover:bg-neutral-50 text-[#222528] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <LogOut className="w-3.5 h-3.5 text-[#DC2626]" />
                <span>{sessionBusy ? 'Revoking...' : 'Sign Out All Other Devices'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Help view
  return (
    <div className="p-4 sm:p-5 max-w-2xl">
      <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs p-5 space-y-3 text-xs">
        <div className="flex items-center gap-2 text-sm font-semibold text-[#222528]">
          <HelpCircle className="w-4 h-4 text-[#4CAF50]" />
          <span>EHS Insight &amp; License To Operate Help</span>
        </div>
        <div className="space-y-2 text-neutral-600 leading-relaxed">
          <p>
            <strong>1. SHE File - License To Operate:</strong> Open <em>Documents &rarr; SHE File - License To Operate</em> to view all 122 statutory requirements grouped into 12 South African Construction Regulations 2014 sections.
          </p>
          <p>
            <strong>2. Contractor Approval Workflow:</strong> When a Contractor uploads a document, its status becomes <strong>PENDING APPROVAL</strong>. A Company Admin or Master must review and Approve or Reject it.
          </p>
          <p>
            <strong>3. Critical Gate Logic:</strong> If any Critical requirement (COID, Insurance, Section 16.1/16.2/CR 8.1/8.5 Appointments, SHE Plan, Baseline Risk Assessment) is Missing, Expired, or Pending, the License To Operate banner displays <strong>DENIED</strong>.
          </p>
          <div className="pt-2 flex items-center gap-2 text-[#4CAF50] font-semibold">
            <ShieldCheck className="w-4 h-4" />
            <span>Need audit sign-off? Use Download PDF Index or Download Excel Index inside SHE File.</span>
          </div>
        </div>
      </div>
    </div>
  );
};
