import React, { useEffect, useMemo, useState } from 'react';
import {
  ShieldAlert,
  ShieldCheck,
  Search,
  Download,
  Upload,
  FileSpreadsheet,
  FileText,
  CheckCircle2,
  XCircle,
  Clock,
  AlertCircle,
  ExternalLink,
  X,
  ClipboardCheck,
  Eye,
  MessageSquare,
} from 'lucide-react';
import { apiFetch, downloadWithAuth } from '../lib/api';
import { exportSheIndexExcel, exportSheIndexPdf } from '../lib/exports';
import { SHE_SECTIONS } from '../data/sheRequirements';
import { AllocateRequirementsModal } from './AllocateRequirementsModal';
import { DocumentReviewModal } from './DocumentReviewModal';
import type {
  MergedSheItem,
  Project,
  SheItemStatus,
  UserAccount,
} from '../types/she';

interface SheFileViewProps {
  user: UserAccount;
  projects: Project[];
  selectedProjectId: string;
  onSelectProject: (projectId: string) => void;
  onDataChanged: () => void;
}

interface SheApiResponse {
  items: MergedSheItem[];
  project: Project | null;
  contractors: UserAccount[];
  activeContractorId: string;
  totalMasterRequirements: number;
  summary: {
    totalRequired: number;
    completeCount: number;
    missingCount: number;
    expiredCount: number;
    pendingApprovalCount: number;
    compliancePercent: number;
    criticalTotal: number;
    criticalComplete: number;
    licenseToOperate: 'APPROVED' | 'DENIED';
    expiringSoonCount: number;
  };
}

export const SheFileView: React.FC<SheFileViewProps> = ({
  user,
  projects,
  selectedProjectId,
  onSelectProject,
  onDataChanged,
}) => {
  const activeProjectId = selectedProjectId || projects[0]?.id || '';
  const [selectedContractorId, setSelectedContractorId] = useState('');
  const [data, setData] = useState<SheApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Filters
  const [statusFilter, setStatusFilter] = useState<'ALL' | SheItemStatus>('ALL');
  const [sectionFilter, setSectionFilter] = useState<string>('ALL');
  const [criticalOnly, setCriticalOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Upload modal state
  const [uploadTarget, setUploadTarget] = useState<MergedSheItem | null>(null);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadExpiry, setUploadExpiry] = useState('');
  const [uploadNotes, setUploadNotes] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');

  // Reject modal state (Admin / Master)
  const [rejectTarget, setRejectTarget] = useState<MergedSheItem | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [allocModalOpen, setAllocModalOpen] = useState(false);
  const [reviewModalState, setReviewModalState] = useState<{
    item: MergedSheItem;
    focus: 'review' | 'comment';
  } | null>(null);

  async function loadItems(pid: string, cid = '') {
    if (!pid) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ projectId: pid });
      if (cid) qs.set('contractorId', cid);
      const res = await apiFetch<SheApiResponse>(`/api/she/items?${qs.toString()}`);
      setData(res);
      if (res.activeContractorId && res.activeContractorId !== cid) {
        setSelectedContractorId(res.activeContractorId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load SHE File');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setSelectedContractorId('');
    void loadItems(activeProjectId, '');
  }, [activeProjectId]);

  const filteredItems = useMemo(() => {
    if (!data) return [];
    const q = searchQuery.trim().toLowerCase();
    return data.items.filter((item) => {
      if (statusFilter !== 'ALL' && item.effectiveStatus !== statusFilter) return false;
      if (sectionFilter !== 'ALL' && item.section !== sectionFilter) return false;
      if (criticalOnly && !item.critical) return false;
      if (
        q &&
        !item.name.toLowerCase().includes(q) &&
        !item.code.toLowerCase().includes(q) &&
        !item.regulationRef.toLowerCase().includes(q) &&
        !item.section.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [data, statusFilter, sectionFilter, criticalOnly, searchQuery]);

  function openUploadModal(item: MergedSheItem) {
    setUploadTarget(item);
    setUploadFile(null);
    setUploadError('');
    setUploadNotes(item.notes || '');
    if (item.expiryDate && item.expiryDate >= new Date().toISOString().slice(0, 10)) {
      setUploadExpiry(item.expiryDate);
    } else if (item.defaultValidityDays) {
      const d = new Date();
      d.setDate(d.getDate() + item.defaultValidityDays);
      setUploadExpiry(d.toISOString().slice(0, 10));
    } else {
      setUploadExpiry('');
    }
  }

  async function handleUploadSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!uploadTarget || !uploadFile) {
      setUploadError('Please select a file (PDF, JPG, PNG, DOCX, XLSX)');
      return;
    }
    setUploading(true);
    setUploadError('');
    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read selected file'));
        reader.readAsDataURL(uploadFile);
      });

      await apiFetch('/api/she/upload', {
        method: 'POST',
        body: JSON.stringify({
          projectId: activeProjectId,
          contractorId: data?.activeContractorId || undefined,
          templateId: uploadTarget.id,
          fileName: uploadFile.name,
          mimeType: uploadFile.type || 'application/octet-stream',
          base64Data,
          expiryDate: uploadExpiry || null,
          notes: uploadNotes,
        }),
      });
      setUploadTarget(null);
      await loadItems(activeProjectId, selectedContractorId);
      onDataChanged();
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  }

  async function handleApprove(item: MergedSheItem) {
    setReviewingId(item.id);
    try {
      await apiFetch('/api/admin/she/review', {
        method: 'POST',
        body: JSON.stringify({
          projectId: activeProjectId,
          contractorId: data?.activeContractorId || item.contractorId || undefined,
          templateId: item.id,
          decision: 'APPROVE',
        }),
      });
      await loadItems(activeProjectId, selectedContractorId);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approval failed');
    } finally {
      setReviewingId(null);
    }
  }

  async function handleRejectSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!rejectTarget || !rejectReason.trim()) return;
    setReviewingId(rejectTarget.id);
    try {
      await apiFetch('/api/admin/she/review', {
        method: 'POST',
        body: JSON.stringify({
          projectId: activeProjectId,
          contractorId: data?.activeContractorId || rejectTarget.contractorId || undefined,
          templateId: rejectTarget.id,
          decision: 'REJECT',
          reason: rejectReason.trim(),
        }),
      });
      setRejectTarget(null);
      setRejectReason('');
      await loadItems(activeProjectId, selectedContractorId);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Rejection failed');
    } finally {
      setReviewingId(null);
    }
  }

  if (loading && !data) {
    return (
      <div className="p-6 space-y-4">
        <div className="h-20 bg-white rounded border border-[#E5E7EB] animate-pulse" />
        <div className="h-96 bg-white rounded border border-[#E5E7EB] animate-pulse" />
      </div>
    );
  }

  const summary = data?.summary;
  const isApproved = summary?.licenseToOperate === 'APPROVED';
  const activeContractor =
    data?.contractors?.find((c) => c.id === (selectedContractorId || data.activeContractorId)) ||
    data?.contractors?.[0] ||
    null;

  return (
    <div className="p-4 sm:p-5 space-y-4 max-w-[1440px]">
      {/* Page Header & Export Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-lg font-semibold text-[#222528]">
            SHE File — License To Operate
          </h1>
          <p className="text-xs text-neutral-500">
            South Africa Construction Regulations 2014 · OHSA 85 of 1993 · COIDA · NEMA ·{' '}
            <strong className="text-[#222528] tabular-nums">
              {data?.items.length ?? 0} allocated
            </strong>{' '}
            of {data?.totalMasterRequirements ?? 122} statutory requirements
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={activeProjectId}
            onChange={(e) => onSelectProject(e.target.value)}
            className="text-xs bg-white border border-neutral-300 rounded px-3 py-2 text-[#222528] focus:outline-none focus:ring-1 focus:ring-[#4CAF50]"
            aria-label="Select Project"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code} — {p.name}
              </option>
            ))}
          </select>

          {user.role !== 'CONTRACTOR' && data?.contractors && data.contractors.length > 0 && (
            <>
              <select
                value={selectedContractorId || data.activeContractorId}
                onChange={(e) => {
                  const nextCid = e.target.value;
                  setSelectedContractorId(nextCid);
                  void loadItems(activeProjectId, nextCid);
                }}
                className="text-xs bg-white border border-neutral-300 rounded px-3 py-2 text-[#222528] focus:outline-none focus:ring-1 focus:ring-[#4CAF50]"
                aria-label="Select Contractor"
              >
                {data.contractors.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.companyName} ({c.name})
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => setAllocModalOpen(true)}
                className="px-3 py-2 bg-[#2B72B8] hover:bg-[#1E5B99] text-white text-xs font-medium rounded flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <ClipboardCheck className="w-3.5 h-3.5" />
                <span>Allocate Requirements</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() =>
              data &&
              exportSheIndexPdf(
                data.items,
                data.project,
                data.summary.compliancePercent,
                data.summary.licenseToOperate
              )
            }
            className="px-3 py-2 bg-[#222528] hover:bg-black text-white text-xs font-medium rounded flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Download PDF Index</span>
          </button>

          <button
            type="button"
            onClick={() =>
              data &&
              exportSheIndexExcel(
                data.items,
                data.project,
                data.summary.compliancePercent,
                data.summary.licenseToOperate
              )
            }
            className="px-3 py-2 bg-[#4CAF50] hover:bg-[#43A047] text-white text-xs font-medium rounded flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>Download Excel Index</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="px-4 py-3 rounded bg-red-50 border border-red-200 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* LICENSE TO OPERATE BANNER */}
      {summary && (
        <div
          className={`rounded-md border p-4 sm:p-5 shadow-xs ${
            isApproved
              ? 'bg-[#E8F5E9] border-[#A5D6A7] text-[#1B5E20]'
              : 'bg-[#FEE2E2] border-[#FCA5A5] text-[#991B1B]'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              {isApproved ? (
                <ShieldCheck className="w-8 h-8 text-[#2E7D32] shrink-0" />
              ) : (
                <ShieldAlert className="w-8 h-8 text-[#DC2626] shrink-0" />
              )}
              <div>
                <div className="text-sm sm:text-base font-bold tracking-tight">
                  {isApproved
                    ? 'LICENSE TO OPERATE: APPROVED'
                    : 'NOT AUTHORISED TO START WORK - LICENSE TO OPERATE: DENIED'}
                </div>
                <p className="text-xs sm:text-sm mt-0.5 opacity-90">
                  {isApproved
                    ? `All ${summary.criticalTotal} Critical Gate requirements (COID, Insurance, Mandatory Appointments, SHE Plan & Risk Assessment) are complete and approved.`
                    : `${summary.criticalTotal - summary.criticalComplete} of ${summary.criticalTotal} Critical Gate requirements are incomplete, expired, or awaiting Admin approval.`}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-5">
              <div className="text-right">
                <div className="text-xs opacity-80">Overall Compliance</div>
                <div className="text-2xl font-bold tabular-nums">
                  {summary.compliancePercent.toFixed(1)}%
                </div>
                <div className="text-[11px] opacity-80 tabular-nums">
                  {summary.completeCount} / {summary.totalRequired} Required
                </div>
              </div>
            </div>
          </div>

          {/* Compliance Progress Bar */}
          <div className="mt-3.5 h-2.5 w-full bg-white/70 rounded-full overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${
                isApproved ? 'bg-[#4CAF50]' : 'bg-[#DC2626]'
              }`}
              style={{ width: `${Math.min(100, summary.compliancePercent)}%` }}
            />
          </div>
        </div>
      )}

      {/* Filter & Search Toolbar */}
      <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Status Filter Buttons */}
          <div className="flex flex-wrap items-center gap-1.5">
            <FilterTab
              label={`All (${data?.items.length || 0})`}
              active={statusFilter === 'ALL'}
              onClick={() => setStatusFilter('ALL')}
            />
            <FilterTab
              label={`Missing (${summary?.missingCount || 0})`}
              active={statusFilter === 'MISSING'}
              tone="red"
              onClick={() => setStatusFilter('MISSING')}
            />
            <FilterTab
              label={`Complete (${summary?.completeCount || 0})`}
              active={statusFilter === 'COMPLETE'}
              tone="green"
              onClick={() => setStatusFilter('COMPLETE')}
            />
            <FilterTab
              label={`Expired (${summary?.expiredCount || 0})`}
              active={statusFilter === 'EXPIRED'}
              tone="orange"
              onClick={() => setStatusFilter('EXPIRED')}
            />
            <FilterTab
              label={`Pending Approval (${summary?.pendingApprovalCount || 0})`}
              active={statusFilter === 'PENDING_APPROVAL'}
              tone="yellow"
              onClick={() => setStatusFilter('PENDING_APPROVAL')}
            />
          </div>

          <label className="inline-flex items-center gap-2 text-xs font-medium text-[#222528] cursor-pointer">
            <input
              type="checkbox"
              checked={criticalOnly}
              onChange={(e) => setCriticalOnly(e.target.checked)}
              className="rounded border-neutral-300 text-[#4CAF50] focus:ring-[#4CAF50]"
            />
            <span>Critical Gate Items Only ({summary?.criticalTotal || 0})</span>
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search requirement name, code (e.g. LEG-03), or regulation (e.g. CR 7)..."
              className="w-full pl-9 pr-3 py-2 text-xs border border-neutral-300 rounded focus:outline-none focus:ring-1 focus:ring-[#4CAF50]"
            />
          </div>

          <select
            value={sectionFilter}
            onChange={(e) => setSectionFilter(e.target.value)}
            className="w-full px-3 py-2 text-xs border border-neutral-300 rounded bg-white text-[#222528] focus:outline-none focus:ring-1 focus:ring-[#4CAF50]"
            aria-label="Filter by Section"
          >
            <option value="ALL">All SHE File Sections ({data?.items.length || 0} allocated)</option>
            {SHE_SECTIONS.map((sec) => (
              <option key={sec} value={sec}>
                {sec}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* SHE Requirements Table */}
      <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs overflow-hidden">
        <div className="px-4 py-2.5 border-b border-neutral-200 flex items-center justify-between text-xs text-neutral-500">
          <span>
            Showing <strong className="text-[#222528] tabular-nums">{filteredItems.length}</strong> of{' '}
            <span className="tabular-nums">{data?.items.length || 0}</span> allocated requirements
          </span>
          <span>
            {user.role === 'CONTRACTOR'
              ? 'Only statutory requirements allocated by your Admin appear here · Uploads require Admin approval'
              : 'Viewing requirements allocated to selected contractor · Use Administration → Allocate Requirements to adjust scope'}
          </span>
        </div>

        {filteredItems.length === 0 ? (
          <div className="p-10 text-center text-sm text-neutral-500 space-y-3">
            <div>
              {data && data.items.length === 0
                ? 'No statutory requirements have been allocated to this contractor for this project yet.'
                : 'No allocated SHE File requirements match your current filter.'}
            </div>
            {data &&
              data.items.length === 0 &&
              user.role !== 'CONTRACTOR' &&
              activeContractor && (
                <div>
                  <button
                    type="button"
                    onClick={() => setAllocModalOpen(true)}
                    className="px-4 py-2 bg-[#4CAF50] hover:bg-[#43A047] text-white text-xs font-medium rounded inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <ClipboardCheck className="w-4 h-4" />
                    <span>Allocate Requirements to {activeContractor.name}</span>
                  </button>
                </div>
              )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#F9FAFB] border-b border-neutral-200 text-[11px] font-semibold text-neutral-600">
                  <th className="py-2.5 px-3 whitespace-nowrap">Code</th>
                  <th className="py-2.5 px-3">Requirement &amp; Regulation Ref</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Section</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Req.</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Expiry Date</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Status</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100 text-xs">
                {filteredItems.map((item) => (
                  <tr key={item.id} className="hover:bg-neutral-50/80 transition-colors">
                    <td className="py-3 px-3 font-mono font-medium text-[#222528] whitespace-nowrap align-top">
                      <div>{item.code}</div>
                      {item.critical && (
                        <div className="text-[10px] font-sans font-semibold text-[#DC2626] mt-0.5">
                          CRITICAL
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3 align-top max-w-md">
                      <div className="font-medium text-[#222528]">{item.name}</div>
                      <div className="text-[11px] text-neutral-500 mt-0.5">
                        {item.regulationRef}
                      </div>
                      {item.fileName && (
                        <div className="mt-1 flex items-center gap-2 text-[11px] text-blue-700">
                          <button
                            type="button"
                            onClick={() =>
                              void downloadWithAuth(
                                item.storedFileId
                                  ? `/api/she/file/${encodeURIComponent(item.storedFileId)}`
                                  : `/api/she/record-file/${encodeURIComponent(item.recordId)}`,
                                item.fileName || `${item.code}_Submitted_Document.txt`
                              )
                            }
                            className="inline-flex items-center gap-1 hover:underline cursor-pointer"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>{item.fileName}</span>
                          </button>
                          {item.uploadedByName && (
                            <span className="text-neutral-400">· by {item.uploadedByName}</span>
                          )}
                        </div>
                      )}
                      {item.rejectionReason && (
                        <div className="mt-1.5 px-2 py-1 rounded bg-red-50 border border-red-200 text-[11px] text-red-700">
                          Rejected: {item.rejectionReason}
                        </div>
                      )}
                      {item.reviewComments && item.reviewComments.length > 0 && (
                        <div className="mt-1.5 px-2 py-1 rounded bg-neutral-50 border border-neutral-200 text-[11px] text-neutral-700">
                          <span className="font-semibold text-[#222528]">
                            {item.reviewComments[item.reviewComments.length - 1].authorName}:
                          </span>{' '}
                          {item.reviewComments[item.reviewComments.length - 1].message}
                          {item.reviewComments.length > 1 && (
                            <span className="text-neutral-400 ml-1">
                              (+{item.reviewComments.length - 1} more)
                            </span>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3 text-neutral-600 whitespace-nowrap align-top">
                      {item.section}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap align-top">
                      {item.required ? 'Yes' : 'No'}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap tabular-nums align-top">
                      <span
                        className={
                          item.effectiveStatus === 'EXPIRED'
                            ? 'text-orange-700 font-semibold'
                            : 'text-neutral-700'
                        }
                      >
                        {item.expiryDate || 'N/A'}
                      </span>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap align-top">
                      <StatusBadge status={item.effectiveStatus} />
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap text-right align-top">
                      <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            void downloadWithAuth(
                              `/api/she/template/${item.id}`,
                              `${item.code}_Template.txt`
                            )
                          }
                          title="Download Statutory Template"
                          className="px-2 py-1.5 rounded border border-neutral-300 bg-white hover:bg-neutral-100 text-[11px] font-medium text-neutral-700 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Download className="w-3 h-3" />
                          <span>Template</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => openUploadModal(item)}
                          className="px-2.5 py-1.5 rounded bg-[#2B72B8] hover:bg-[#1E5B99] text-white text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Upload className="w-3 h-3" />
                          <span>Upload</span>
                        </button>

                        {(item.fileName || item.storedFileId) && (
                          <button
                            type="button"
                            onClick={() =>
                              void downloadWithAuth(
                                item.storedFileId
                                  ? `/api/she/file/${encodeURIComponent(item.storedFileId)}`
                                  : `/api/she/record-file/${encodeURIComponent(item.recordId)}`,
                                item.fileName || `${item.code}_Submitted_Document.txt`
                              )
                            }
                            title="Download Submitted Document"
                            className="px-2 py-1.5 rounded border border-neutral-300 bg-white hover:bg-neutral-100 text-[11px] font-medium text-[#222528] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Download className="w-3 h-3 text-[#2B72B8]" />
                            <span>Download</span>
                          </button>
                        )}

                        {/* Admin / Master Document Review, Comment & Approval Controls */}
                        {user.role !== 'CONTRACTOR' ? (
                          <>
                            {(item.fileName ||
                              item.storedFileId ||
                              item.effectiveStatus === 'PENDING_APPROVAL' ||
                              (item.reviewComments && item.reviewComments.length > 0)) && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setReviewModalState({ item, focus: 'review' })}
                                  className="px-2 py-1.5 rounded border border-blue-200 bg-blue-50 hover:bg-blue-100 text-[#1E5B99] text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Eye className="w-3 h-3" />
                                  <span>Review</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setReviewModalState({ item, focus: 'comment' })}
                                  className="px-2 py-1.5 rounded border border-neutral-300 bg-white hover:bg-neutral-100 text-[#222528] text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <MessageSquare className="w-3 h-3 text-[#4CAF50]" />
                                  <span>Comment</span>
                                </button>
                              </>
                            )}
                            {item.effectiveStatus === 'PENDING_APPROVAL' && (
                              <>
                                <button
                                  type="button"
                                  disabled={reviewingId === item.id}
                                  onClick={() => void handleApprove(item)}
                                  className="px-2.5 py-1.5 rounded bg-[#4CAF50] hover:bg-[#43A047] text-white text-[11px] font-medium cursor-pointer disabled:opacity-60"
                                >
                                  Approve
                                </button>
                                <button
                                  type="button"
                                  disabled={reviewingId === item.id}
                                  onClick={() => {
                                    setRejectTarget(item);
                                    setRejectReason('');
                                  }}
                                  className="px-2.5 py-1.5 rounded bg-[#DC2626] hover:bg-[#B91C1C] text-white text-[11px] font-medium cursor-pointer disabled:opacity-60"
                                >
                                  Reject
                                </button>
                              </>
                            )}
                          </>
                        ) : (
                          (item.fileName ||
                            item.storedFileId ||
                            (item.reviewComments && item.reviewComments.length > 0)) && (
                            <button
                              type="button"
                              onClick={() => setReviewModalState({ item, focus: 'review' })}
                              className="px-2 py-1.5 rounded border border-neutral-300 bg-white hover:bg-neutral-100 text-[#222528] text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                            >
                              <MessageSquare className="w-3 h-3 text-[#4CAF50]" />
                              <span>
                                Feedback
                                {item.reviewComments && item.reviewComments.length > 0
                                  ? ` (${item.reviewComments.length})`
                                  : ''}
                              </span>
                            </button>
                          )
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Upload Document Modal */}
      {uploadTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-md shadow-xl border border-neutral-200 w-full max-w-md overflow-hidden">
            <div className="px-4 py-3 bg-[#4CAF50] text-white flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                Upload Evidence — {uploadTarget.code}
              </h3>
              <button
                type="button"
                onClick={() => setUploadTarget(null)}
                className="text-white/90 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleUploadSubmit} className="p-4 space-y-3.5 text-sm">
              <div>
                <div className="text-xs font-semibold text-[#222528]">{uploadTarget.name}</div>
                <div className="text-[11px] text-neutral-500 mt-0.5">
                  {uploadTarget.regulationRef}
                </div>
              </div>

              {uploadError && (
                <div className="px-3 py-2 rounded bg-red-50 border border-red-200 text-xs text-red-700">
                  {uploadError}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-neutral-700 mb-1">
                  Select File (PDF, JPG, PNG, DOCX, XLSX)
                </label>
                <input
                  type="file"
                  required
                  accept=".pdf,.jpg,.jpeg,.png,.docx,.xlsx,.txt,.csv"
                  onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
                  className="w-full text-xs border border-neutral-300 rounded p-2 file:mr-3 file:py-1 file:px-3 file:rounded file:border-0 file:bg-neutral-100 file:text-xs file:font-medium hover:file:bg-neutral-200"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-700 mb-1">
                  Document Expiry Date
                </label>
                <input
                  type="date"
                  value={uploadExpiry}
                  onChange={(e) => setUploadExpiry(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-neutral-300 rounded focus:outline-none focus:ring-1 focus:ring-[#4CAF50]"
                />
                <p className="text-[11px] text-neutral-400 mt-1">
                  Documents past their expiry date automatically flip to EXPIRED.
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-700 mb-1">
                  Notes / Certificate Reference (optional)
                </label>
                <input
                  type="text"
                  value={uploadNotes}
                  onChange={(e) => setUploadNotes(e.target.value)}
                  placeholder="e.g. COID Ref #9901234"
                  className="w-full px-3 py-2 text-xs border border-neutral-300 rounded focus:outline-none focus:ring-1 focus:ring-[#4CAF50]"
                />
              </div>

              <div className="bg-neutral-50 border border-neutral-200 rounded p-2.5 text-[11px] text-neutral-600">
                {user.role === 'CONTRACTOR'
                  ? 'Status upon upload: PENDING APPROVAL. Your Company SHE Admin must review and approve.'
                  : 'Status upon upload: COMPLETE (Admin/Master direct verification).'}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setUploadTarget(null)}
                  className="px-3.5 py-2 text-xs font-medium text-neutral-700 bg-neutral-100 hover:bg-neutral-200 rounded cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={uploading}
                  className="px-4 py-2 text-xs font-medium text-white bg-[#4CAF50] hover:bg-[#43A047] rounded cursor-pointer disabled:opacity-60"
                >
                  {uploading ? 'Uploading...' : 'Submit Document'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reject Reason Modal (Admin / Master) */}
      {rejectTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-md shadow-xl border border-neutral-200 w-full max-w-md overflow-hidden">
            <div className="px-4 py-3 bg-[#DC2626] text-white flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                Reject Document — {rejectTarget.code}
              </h3>
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="text-white/90 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleRejectSubmit} className="p-4 space-y-3">
              <p className="text-xs text-neutral-600">
                Provide a clear reason so the Contractor knows what to correct before re-uploading{' '}
                <strong>{rejectTarget.name}</strong>.
              </p>
              <textarea
                required
                rows={3}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="e.g. Missing Section 16(1) CEO signature or expired COID certificate."
                className="w-full p-2.5 text-xs border border-neutral-300 rounded focus:outline-none focus:ring-1 focus:ring-red-500"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRejectTarget(null)}
                  className="px-3.5 py-2 text-xs font-medium text-neutral-700 bg-neutral-100 rounded cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={reviewingId === rejectTarget.id}
                  className="px-4 py-2 text-xs font-medium text-white bg-[#DC2626] hover:bg-[#B91C1C] rounded cursor-pointer"
                >
                  Confirm Rejection
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Allocate Requirements Modal (Admin / Master) */}
      {allocModalOpen && user.role !== 'CONTRACTOR' && (
        <AllocateRequirementsModal
          project={data?.project || projects.find((p) => p.id === activeProjectId) || null}
          contractor={activeContractor}
          onClose={() => setAllocModalOpen(false)}
          onSaved={() => {
            void loadItems(activeProjectId, selectedContractorId || activeContractor?.id || '');
            onDataChanged();
          }}
        />
      )}

      {/* Document Review, Preview & Comment Modal */}
      {reviewModalState && (
        <DocumentReviewModal
          item={{
            ...reviewModalState.item,
            projectName: data?.project?.name,
            contractorName: activeContractor?.name,
            contractorCompany: activeContractor?.companyName,
          }}
          user={user}
          initialFocus={reviewModalState.focus}
          onClose={() => setReviewModalState(null)}
          onUpdated={async () => {
            await loadItems(activeProjectId, selectedContractorId || activeContractor?.id || '');
            onDataChanged();
          }}
        />
      )}
    </div>
  );
};

function StatusBadge({ status }: { status: SheItemStatus }) {
  if (status === 'COMPLETE') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-green-100 text-green-800 text-[11px] font-semibold">
        <CheckCircle2 className="w-3 h-3" />
        <span>COMPLETE</span>
      </span>
    );
  }
  if (status === 'EXPIRED') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-orange-100 text-orange-800 text-[11px] font-semibold">
        <AlertCircle className="w-3 h-3" />
        <span>EXPIRED</span>
      </span>
    );
  }
  if (status === 'PENDING_APPROVAL') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 text-amber-800 text-[11px] font-semibold">
        <Clock className="w-3 h-3" />
        <span>PENDING APPROVAL</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-100 text-red-800 text-[11px] font-semibold">
      <XCircle className="w-3 h-3" />
      <span>MISSING</span>
    </span>
  );
}

function FilterTab({
  label,
  active,
  tone = 'neutral',
  onClick,
}: {
  label: string;
  active: boolean;
  tone?: 'neutral' | 'red' | 'green' | 'orange' | 'yellow';
  onClick: () => void;
}) {
  const activeStyle =
    tone === 'red'
      ? 'bg-red-600 text-white border-red-600'
      : tone === 'green'
      ? 'bg-[#4CAF50] text-white border-[#4CAF50]'
      : tone === 'orange'
      ? 'bg-orange-600 text-white border-orange-600'
      : tone === 'yellow'
      ? 'bg-amber-600 text-white border-amber-600'
      : 'bg-[#222528] text-white border-[#222528]';

  return (
    <button
      type="button"
      onClick={onClick}
      className={`px-3 py-1.5 rounded text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
        active
          ? activeStyle
          : 'bg-white text-neutral-700 border-neutral-300 hover:bg-neutral-50'
      }`}
    >
      {label}
    </button>
  );
}
