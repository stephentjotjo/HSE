import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Database,
  Download,
  HardDrive,
  History,
  Lock,
  RefreshCw,
  RotateCcw,
  Scale,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { apiFetch, downloadWithAuth } from '../lib/api';
import type { MasterSystemDiagnostics } from '../types/she';

interface MasterIpCertificateSummary {
  productName: string;
  appVersion: string;
  rightsHolder: string;
  contactEmail: string;
  copyrightNotice: string;
  licenseType: string;
  primaryJurisdiction: string;
  internationalScope: string;
  codeFingerprintSha256: string;
  protectedFilesCount: number;
  digitalProtectionsActive: string[];
  applicableStatutes: {
    jurisdiction: 'South Africa' | 'International';
    statute: string;
    scope: string;
    remedies: string;
  }[];
  attestationSignatureHmac: string;
  generatedAt: string;
}

interface MasterSystemConsoleProps {
  onDataRestored: () => void;
}

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return 'N/A';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

function formatUptime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m ${rem}s`;
  return `${mins}m ${rem}s`;
}

export const MasterSystemConsole: React.FC<MasterSystemConsoleProps> = ({ onDataRestored }) => {
  const [diag, setDiag] = useState<MasterSystemDiagnostics | null>(null);
  const [ipCert, setIpCert] = useState<MasterIpCertificateSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const [pendingArchive, setPendingArchive] = useState<{
    fileName: string;
    payload: unknown;
    summaryText: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadDiagnostics = useCallback(async () => {
    setError('');
    try {
      const [res, certRes] = await Promise.all([
        apiFetch<MasterSystemDiagnostics>('/api/master/system/diagnostics'),
        apiFetch<MasterIpCertificateSummary>('/api/master/system/ip-certificate'),
      ]);
      setDiag(res);
      setIpCert(certRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load system diagnostics');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDiagnostics();
  }, [loadDiagnostics]);

  function flash(msg: string) {
    setNotice(msg);
    setTimeout(() => setNotice(''), 6000);
  }

  async function handleCreateBackup() {
    setBusy('backup');
    setError('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        snapshot: { fileName: string; checksumSha256: string };
      }>('/api/master/system/backup', {
        method: 'POST',
        body: JSON.stringify({ reason: 'manual' }),
      });
      await loadDiagnostics();
      flash(
        `Verified snapshot created: ${res.snapshot.fileName} (SHA-256 ${res.snapshot.checksumSha256.slice(0, 12)}...).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create backup snapshot');
    } finally {
      setBusy(null);
    }
  }

  async function handleExportArchive() {
    setBusy('export');
    setError('');
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      const ver = diag?.appVersion || '1.2.0';
      await downloadWithAuth(
        '/api/master/system/export',
        `thor_iso_backup_v${ver}_${stamp}.json`
      );
      flash('Downloaded full signed portable backup archive.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export backup archive');
    } finally {
      setBusy(null);
    }
  }

  async function handleDownloadIpCertificate(format: 'txt' | 'json') {
    setBusy(`ip-${format}`);
    setError('');
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      const url =
        format === 'txt'
          ? '/api/master/system/ip-certificate?format=txt'
          : '/api/master/system/ip-certificate?download=1';
      await downloadWithAuth(url, `THOR_ISO_IP_Ownership_Certificate_${stamp}.${format}`);
      flash(`Downloaded signed Digital & Legal IP Ownership Certificate (.${format}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download IP ownership certificate');
    } finally {
      setBusy(null);
    }
  }

  async function handleSelectRestoreFile(e: React.ChangeEvent<HTMLInputElement>) {
    setError('');
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as {
        format?: string;
        appVersion?: string;
        schemaVersion?: number;
        exportedAt?: string;
        database?: {
          companies?: unknown[];
          projects?: unknown[];
          users?: unknown[];
          sheRecords?: unknown[];
        };
        companies?: unknown[];
        projects?: unknown[];
        users?: unknown[];
      };

      const dbObj = parsed.format === 'thor-iso-backup-v1' ? parsed.database : parsed;
      if (
        !dbObj ||
        !Array.isArray(dbObj.companies) ||
        !Array.isArray(dbObj.projects) ||
        !Array.isArray(dbObj.users)
      ) {
        setError('Selected file is not a valid THOR_ISO backup archive.');
        return;
      }

      const ver = parsed.appVersion || '1.0.0';
      const schema = parsed.schemaVersion || 1;
      setPendingArchive({
        fileName: file.name,
        payload: parsed,
        summaryText: `Archive v${ver} (schema v${schema}) · ${dbObj.companies.length} companies · ${dbObj.projects.length} sites · ${dbObj.users.length} accounts`,
      });
    } catch {
      setError('Unable to parse JSON backup archive. Ensure the file is intact.');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  async function handleConfirmRestore() {
    if (!pendingArchive) return;
    setBusy('restore');
    setError('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        restoredFromAppVersion: string;
        currentSchemaVersion: number;
        migrationsExecuted: string[];
        recordCounts: { companies: number; projects: number; users: number; sheRecords: number };
      }>('/api/master/system/restore', {
        method: 'POST',
        body: JSON.stringify({ archive: pendingArchive.payload }),
      });
      setPendingArchive(null);
      await loadDiagnostics();
      onDataRestored();
      flash(
        `Restored archive (v${res.restoredFromAppVersion} -> schema v${res.currentSchemaVersion}). Pre-restore safety snapshot saved automatically.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Restore failed checksum or schema verification');
    } finally {
      setBusy(null);
    }
  }

  if (loading && !diag) {
    return (
      <div className="bg-white rounded-md border border-[#E5E7EB] p-8 text-center text-xs text-neutral-500">
        Loading system health, storage metrics, and verified backups...
      </div>
    );
  }

  if (!diag) {
    return (
      <div className="bg-white rounded-md border border-red-200 p-6 text-xs text-red-700">
        {error || 'System diagnostics unavailable.'}
      </div>
    );
  }

  const freePct =
    diag.storage.diskTotalBytes && diag.storage.diskFreeBytes !== null
      ? Math.round((diag.storage.diskFreeBytes / diag.storage.diskTotalBytes) * 100)
      : null;

  return (
    <div className="space-y-5">
      {error && (
        <div className="px-3.5 py-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="px-3.5 py-2.5 rounded-md bg-green-50 border border-green-200 text-xs text-green-800 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {diag.lastRecoveryNotice && (
        <div className="px-4 py-3 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2.5">
          <ShieldCheck className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">Automatic Crash Recovery Executed on Startup</div>
            <div className="mt-0.5 text-[11px]">{diag.lastRecoveryNotice}</div>
          </div>
        </div>
      )}

      {/* Version, Schema & Runtime Health Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white rounded-md border border-[#E5E7EB] p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs text-neutral-500">
            <span>Platform &amp; Schema Version</span>
            <ShieldCheck className="w-4 h-4 text-[#4CAF50]" />
          </div>
          <div className="text-xl font-bold text-[#222528] mt-1.5 tabular-nums">
            v{diag.appVersion}{' '}
            <span className="text-xs font-semibold text-[#2E7D32]">Schema v{diag.schemaVersion}</span>
          </div>
          <div className="text-[11px] text-neutral-500 mt-1">
            Node {diag.nodeVersion} · {diag.migrationsApplied.length} migrations active
          </div>
        </div>

        <div className="bg-white rounded-md border border-[#E5E7EB] p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs text-neutral-500">
            <span>Server Uptime &amp; Memory</span>
            <RefreshCw className="w-4 h-4 text-[#2B72B8]" />
          </div>
          <div className="text-xl font-bold text-[#222528] mt-1.5 tabular-nums">
            {formatUptime(diag.uptimeSec)}
          </div>
          <div className="text-[11px] text-neutral-500 mt-1 tabular-nums">
            Heap: {diag.memoryHeapUsedMb} MB · Process RSS: {diag.memoryRssMb} MB
          </div>
        </div>

        <div className="bg-white rounded-md border border-[#E5E7EB] p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs text-neutral-500">
            <span>Database &amp; Deduplicated Files</span>
            <Database className="w-4 h-4 text-[#4CAF50]" />
          </div>
          <div className="text-xl font-bold text-[#222528] mt-1.5 tabular-nums">
            {formatBytes(diag.storage.dbFileBytes)}
          </div>
          <div className="text-[11px] text-neutral-500 mt-1 tabular-nums">
            {diag.storage.uploadsCount} evidence links ({diag.storage.uniqueDiskFilesCount} unique files ·{' '}
            {formatBytes(diag.storage.deduplicatedBytesSaved)} saved)
          </div>
        </div>

        <div className="bg-white rounded-md border border-[#E5E7EB] p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs text-neutral-500">
            <span>Host Disk Capacity &amp; Backups</span>
            <HardDrive className="w-4 h-4 text-[#4CAF50]" />
          </div>
          <div className="text-xl font-bold text-[#222528] mt-1.5 tabular-nums">
            {formatBytes(diag.storage.diskFreeBytes)}{' '}
            <span className="text-xs font-normal text-neutral-500">
              {freePct !== null ? `free (${freePct}%)` : 'free'}
            </span>
          </div>
          <div className="text-[11px] text-neutral-500 mt-1 tabular-nums">
            {diag.storage.backupsCount} verified rolling snapshots ({formatBytes(diag.storage.backupsTotalBytes)})
          </div>
        </div>
      </div>

      {/* Actions Toolbar: Snapshot, Export, Safe Restore */}
      <div className="bg-white rounded-md border border-[#E5E7EB] p-4 shadow-xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#222528]">
              Crash Protection, Atomic Persistence &amp; Portable Restore
            </h2>
            <p className="text-[11px] text-neutral-500 mt-0.5">
              Every write uses atomic temp-file flush + fsync + rename with automatic rolling SHA-256 backups and startup corruption recovery.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleCreateBackup()}
              className="px-3 py-1.5 rounded bg-[#4CAF50] hover:bg-[#43A047] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              <Archive className="w-3.5 h-3.5" />
              <span>{busy === 'backup' ? 'Creating...' : 'Create Backup Snapshot'}</span>
            </button>

            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleExportArchive()}
              className="px-3 py-1.5 rounded bg-[#222528] hover:bg-[#33383C] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{busy === 'export' ? 'Exporting...' : 'Download Full Archive'}</span>
            </button>

            <label className="px-3 py-1.5 rounded border border-neutral-300 bg-white hover:bg-neutral-50 text-xs font-semibold text-[#222528] inline-flex items-center gap-1.5 cursor-pointer">
              <Upload className="w-3.5 h-3.5 text-[#2B72B8]" />
              <span>Restore From Archive</span>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={(e) => void handleSelectRestoreFile(e)}
                className="hidden"
              />
            </label>
          </div>
        </div>

        {pendingArchive && (
          <div className="p-3.5 rounded-md bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="text-xs text-amber-950 space-y-0.5">
              <div className="font-semibold">Confirm Restore: {pendingArchive.fileName}</div>
              <div className="text-[11px] text-amber-800">{pendingArchive.summaryText}</div>
              <div className="text-[11px] text-amber-800">
                A pre-restore safety snapshot of your current live database will be saved automatically before applying migrations.
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleConfirmRestore()}
                className="px-3 py-1.5 rounded bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{busy === 'restore' ? 'Restoring...' : 'Verify & Restore'}</span>
              </button>
              <button
                type="button"
                onClick={() => setPendingArchive(null)}
                className="px-3 py-1.5 rounded border border-amber-300 bg-white text-xs font-medium text-amber-900 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Record Capacity Overview */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5 pt-1 border-t border-neutral-100 text-xs">
          <div className="bg-neutral-50 rounded p-2.5">
            <div className="text-[10px] text-neutral-500">Companies</div>
            <div className="font-bold text-[#222528] tabular-nums">{diag.recordCounts.companies}</div>
          </div>
          <div className="bg-neutral-50 rounded p-2.5">
            <div className="text-[10px] text-neutral-500">Active / Total Sites</div>
            <div className="font-bold text-[#222528] tabular-nums">{diag.recordCounts.projects}</div>
          </div>
          <div className="bg-neutral-50 rounded p-2.5">
            <div className="text-[10px] text-neutral-500">User Accounts</div>
            <div className="font-bold text-[#222528] tabular-nums">{diag.recordCounts.users}</div>
          </div>
          <div className="bg-neutral-50 rounded p-2.5">
            <div className="text-[10px] text-neutral-500">SHE Records</div>
            <div className="font-bold text-[#222528] tabular-nums">{diag.recordCounts.sheRecords}</div>
          </div>
          <div className="bg-neutral-50 rounded p-2.5">
            <div className="text-[10px] text-neutral-500">KPI Activities / Hours</div>
            <div className="font-bold text-[#222528] tabular-nums">
              {diag.recordCounts.activities + diag.recordCounts.workHoursLogs}
            </div>
          </div>
          <div className="bg-neutral-50 rounded p-2.5">
            <div className="text-[10px] text-neutral-500">Billing Ledger Rows</div>
            <div className="font-bold text-[#222528] tabular-nums">
              {diag.recordCounts.billingTransactions}
            </div>
          </div>
        </div>
      </div>

      {/* Rolling Backup Snapshots & Version Migration History */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
        <div className="xl:col-span-2 bg-white rounded-md border border-[#E5E7EB] shadow-xs overflow-hidden">
          <div className="px-4 py-3 border-b border-neutral-200 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-[#222528]">
                Verified Rolling Backup Snapshots ({diag.backups.length})
              </h3>
              <p className="text-[11px] text-neutral-500">
                Auto-retained up to 12 SHA-256 verified snapshots for instant corruption recovery.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadDiagnostics()}
              className="px-2.5 py-1 rounded border border-neutral-300 bg-white hover:bg-neutral-50 text-xs text-neutral-700 inline-flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Reload</span>
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-neutral-50 border-b border-neutral-200 text-neutral-500">
                  <th className="py-2 px-4 font-semibold">Snapshot File</th>
                  <th className="py-2 px-3 font-semibold">Trigger</th>
                  <th className="py-2 px-3 font-semibold">Version</th>
                  <th className="py-2 px-3 font-semibold">Size</th>
                  <th className="py-2 px-3 font-semibold">Integrity</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {diag.backups.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-neutral-500">
                      No backup snapshots recorded yet.
                    </td>
                  </tr>
                ) : (
                  diag.backups.map((b) => (
                    <tr key={b.fileName} className="hover:bg-neutral-50/70">
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-[#222528] truncate max-w-[260px]">
                          {b.fileName}
                        </div>
                        <div className="text-[10px] text-neutral-500 tabular-nums">
                          {new Date(b.createdAt).toLocaleString()}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 uppercase text-[10px] font-semibold text-neutral-600">
                        {b.reason}
                      </td>
                      <td className="py-2.5 px-3 tabular-nums text-neutral-700">
                        v{b.appVersion} (s{b.schemaVersion})
                      </td>
                      <td className="py-2.5 px-3 tabular-nums text-neutral-700">
                        {formatBytes(b.sizeBytes)}
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold ${
                            b.checksumValid
                              ? 'bg-green-100 text-green-800'
                              : 'bg-red-100 text-red-800'
                          }`}
                        >
                          {b.checksumValid ? 'SHA-256 OK' : 'CHECKSUM ERROR'}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs overflow-hidden">
          <div className="px-4 py-3 border-b border-neutral-200 flex items-center gap-2">
            <History className="w-4 h-4 text-[#4CAF50]" />
            <div>
              <h3 className="text-sm font-semibold text-[#222528]">Release &amp; Upgrade Log</h3>
              <p className="text-[11px] text-neutral-500">
                Active schema migrations: {diag.migrationsApplied.join(', ')}
              </p>
            </div>
          </div>
          <div className="p-4 space-y-4">
            {diag.versionHistory.map((rel) => (
              <div key={rel.version} className="space-y-1.5 border-b border-neutral-100 last:border-b-0 pb-3 last:pb-0">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-[#222528]">
                    v{rel.version} (Schema v{rel.schemaVersion})
                  </span>
                  <span className="text-[11px] text-neutral-500 tabular-nums">{rel.releasedAt}</span>
                </div>
                <ul className="space-y-1 text-[11px] text-neutral-600 list-disc pl-4">
                  {rel.highlights.map((h) => (
                    <li key={h}>{h}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Digital & Legal Intellectual Property Protection Registry */}
      {ipCert && (
        <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs overflow-hidden">
          <div className="px-4 py-3.5 border-b border-neutral-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <div className="w-8 h-8 rounded bg-[#222528] flex items-center justify-center shrink-0 mt-0.5">
                <Scale className="w-4 h-4 text-[#4CAF50]" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-[#222528]">
                  Digital &amp; Legal Intellectual Property Protection (South Africa &amp; International)
                </h3>
                <p className="text-[11px] text-neutral-500 mt-0.5">
                  {ipCert.copyrightNotice} · {ipCert.licenseType}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleDownloadIpCertificate('txt')}
                className="px-3 py-1.5 rounded bg-[#4CAF50] hover:bg-[#43A047] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{busy === 'ip-txt' ? 'Generating...' : 'Download IP Certificate (.txt)'}</span>
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleDownloadIpCertificate('json')}
                className="px-3 py-1.5 rounded bg-[#222528] hover:bg-[#33383C] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <Lock className="w-3.5 h-3.5 text-[#4CAF50]" />
                <span>{busy === 'ip-json' ? 'Signing...' : 'Signed Attestation (.json)'}</span>
              </button>
            </div>
          </div>

          <div className="p-4 space-y-4 text-xs">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 bg-neutral-50 border border-neutral-200 rounded p-3">
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
                  Cryptographic Codebase Fingerprint (SHA-256 · {ipCert.protectedFilesCount} Core Modules)
                </div>
                <div className="font-mono text-[11px] text-[#222528] break-all mt-1">
                  {ipCert.codeFingerprintSha256}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
                  HMAC-SHA256 Ownership Attestation Seal
                </div>
                <div className="font-mono text-[11px] text-[#2E7D32] break-all mt-1">
                  {ipCert.attestationSignatureHmac}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="space-y-2">
                <div className="font-semibold text-[#222528]">Active Digital Technical Protections</div>
                <ul className="space-y-1.5 text-[11px] text-neutral-700">
                  {ipCert.digitalProtectionsActive.map((item) => (
                    <li key={item} className="flex items-start gap-2">
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#4CAF50] shrink-0 mt-0.5" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="space-y-2">
                <div className="font-semibold text-[#222528]">Applicable South African &amp; International Law</div>
                <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {ipCert.applicableStatutes.map((st) => (
                    <div key={st.statute} className="border border-neutral-200 rounded p-2.5 bg-neutral-50/50">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#222528] text-[11px]">{st.statute}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0 ${
                            st.jurisdiction === 'South Africa'
                              ? 'bg-green-100 text-green-800'
                              : 'bg-blue-100 text-blue-800'
                          }`}
                        >
                          {st.jurisdiction}
                        </span>
                      </div>
                      <div className="text-[11px] text-neutral-600 mt-1">{st.scope}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
