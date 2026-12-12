import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Download,
  Eye,
  FileText,
  MessageSquare,
  Send,
  X,
  XCircle,
  AlertCircle,
} from 'lucide-react';
import { apiFetch, downloadWithAuth, fetchPreviewWithAuth } from '../lib/api';
import type { MergedSheItem, SheReviewComment, UserAccount } from '../types/she';

export interface ReviewableSheDocument extends MergedSheItem {
  projectName?: string;
  contractorName?: string;
  contractorCompany?: string;
}

interface DocumentReviewModalProps {
  item: ReviewableSheDocument;
  user: UserAccount;
  initialFocus?: 'review' | 'comment';
  onClose: () => void;
  onUpdated: () => Promise<void> | void;
}

export const DocumentReviewModal: React.FC<DocumentReviewModalProps> = ({
  item,
  user,
  initialFocus = 'review',
  onClose,
  onUpdated,
}) => {
  const isAdmin = user.role !== 'CONTRACTOR';
  const [comments, setComments] = useState<SheReviewComment[]>(item.reviewComments || []);
  const [effectiveStatus, setEffectiveStatus] = useState(item.effectiveStatus);
  const [reviewedBy, setReviewedBy] = useState(item.reviewedBy || null);
  const [reviewedAt, setReviewedAt] = useState(item.reviewedAt || null);
  const [approvedBy, setApprovedBy] = useState(item.approvedBy || null);
  const [rejectionReason, setRejectionReason] = useState(item.rejectionReason || null);

  const [commentText, setCommentText] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  const [actionNotice, setActionNotice] = useState('');

  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewMime, setPreviewMime] = useState('');
  const [previewText, setPreviewText] = useState<string | null>(null);

  const commentInputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setComments(item.reviewComments || []);
    setEffectiveStatus(item.effectiveStatus);
    setReviewedBy(item.reviewedBy || null);
    setReviewedAt(item.reviewedAt || null);
    setApprovedBy(item.approvedBy || null);
    setRejectionReason(item.rejectionReason || null);
  }, [item]);

  useEffect(() => {
    if (initialFocus === 'comment' && isAdmin) {
      setTimeout(() => {
        commentInputRef.current?.focus();
      }, 60);
    }
  }, [initialFocus, isAdmin]);

  useEffect(() => {
    let active = true;
    let createdObjectUrl: string | null = null;

    if (!item.fileName && !item.storedFileId) {
      setPreviewUrl(null);
      setPreviewText(null);
      setPreviewMime('');
      return;
    }

    setPreviewLoading(true);
    setPreviewError('');

    fetchPreviewWithAuth(`/api/she/record-file/${encodeURIComponent(item.recordId)}?inline=1`)
      .then((res) => {
        if (!active) {
          URL.revokeObjectURL(res.objectUrl);
          return;
        }
        createdObjectUrl = res.objectUrl;
        setPreviewUrl(res.objectUrl);
        setPreviewMime(res.mimeType);
        setPreviewText(res.textContent);
      })
      .catch((err) => {
        if (active) {
          setPreviewError(err instanceof Error ? err.message : 'Unable to preview file');
        }
      })
      .finally(() => {
        if (active) setPreviewLoading(false);
      });

    return () => {
      active = false;
      if (createdObjectUrl) {
        URL.revokeObjectURL(createdObjectUrl);
      }
    };
  }, [item.recordId, item.storedFileId, item.fileName]);

  async function handleDownload() {
    setActionError('');
    try {
      const downloadUrl = item.storedFileId
        ? `/api/she/file/${encodeURIComponent(item.storedFileId)}`
        : `/api/she/record-file/${encodeURIComponent(item.recordId)}`;
      await downloadWithAuth(downloadUrl, item.fileName || `${item.code}_Submitted_Document.txt`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Download failed');
    }
  }

  async function submitDecision(decision: 'COMMENT' | 'REVIEW' | 'APPROVE' | 'REJECT') {
    if (!isAdmin) return;
    const trimmed = commentText.trim();
    if (decision === 'COMMENT' && !trimmed) {
      setActionError('Please enter a comment before posting.');
      commentInputRef.current?.focus();
      return;
    }
    if (decision === 'REJECT' && !trimmed) {
      setActionError('Please enter a rejection comment / reason for the Service Provider.');
      commentInputRef.current?.focus();
      return;
    }

    setBusyAction(decision);
    setActionError('');
    setActionNotice('');
    try {
      const res = await apiFetch<{
        record: {
          status: MergedSheItem['status'];
          reviewedBy?: string | null;
          reviewedAt?: string | null;
          approvedBy?: string | null;
          rejectionReason?: string | null;
          reviewComments?: SheReviewComment[];
        };
      }>('/api/admin/she/review', {
        method: 'POST',
        body: JSON.stringify({
          projectId: item.projectId,
          contractorId: item.contractorId,
          templateId: item.id,
          decision,
          comment: trimmed,
          reason: trimmed,
        }),
      });

      if (Array.isArray(res.record.reviewComments)) {
        setComments(res.record.reviewComments);
      }
      setReviewedBy(res.record.reviewedBy || user.name);
      setReviewedAt(res.record.reviewedAt || new Date().toISOString());
      if (decision === 'APPROVE') {
        setEffectiveStatus('COMPLETE');
        setApprovedBy(res.record.approvedBy || user.name);
        setRejectionReason(null);
        setActionNotice('Document approved and review comment saved.');
      } else if (decision === 'REJECT') {
        setEffectiveStatus('MISSING');
        setApprovedBy(null);
        setRejectionReason(res.record.rejectionReason || trimmed);
        setActionNotice('Document rejected with feedback for the Service Provider.');
      } else if (decision === 'REVIEW') {
        setActionNotice('Document marked as reviewed.');
      } else {
        setActionNotice('Comment posted to compliance audit log.');
      }
      setCommentText('');
      await onUpdated();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-3 sm:p-4">
      <div className="bg-white rounded-md shadow-2xl border border-neutral-200 w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3 bg-[#222528] text-white flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Eye className="w-4 h-4 text-[#4CAF50] shrink-0" />
            <div className="min-w-0">
              <h3 className="text-sm font-semibold truncate">
                {item.code} — {item.name}
              </h3>
              <p className="text-[11px] text-neutral-300 truncate">
                {item.regulationRef} · {item.section}
                {item.projectName ? ` · ${item.projectName}` : ''}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {(item.fileName || item.storedFileId) && (
              <button
                type="button"
                onClick={() => void handleDownload()}
                className="px-2.5 py-1.5 rounded bg-[#4CAF50] hover:bg-[#43A047] text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1 text-neutral-300 hover:text-white cursor-pointer"
              aria-label="Close document review"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-neutral-200">
          {/* Left: Document Preview & Metadata */}
          <div className="lg:col-span-7 p-4 space-y-3 bg-[#F9FAFB]">
            <div className="bg-white rounded border border-neutral-200 p-3 grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
              <div>
                <div className="text-neutral-500">Status</div>
                <div className="font-semibold text-[#222528] mt-0.5">{effectiveStatus.replace('_', ' ')}</div>
              </div>
              <div>
                <div className="text-neutral-500">Submitted By</div>
                <div className="font-medium text-[#222528] mt-0.5 truncate">
                  {item.uploadedByName || item.contractorName || 'Service Provider'}
                </div>
              </div>
              <div>
                <div className="text-neutral-500">Uploaded Date</div>
                <div className="font-medium text-[#222528] mt-0.5 tabular-nums">
                  {item.uploadedAt || 'N/A'}
                </div>
              </div>
              <div>
                <div className="text-neutral-500">Expiry Date</div>
                <div className="font-medium text-[#222528] mt-0.5 tabular-nums">
                  {item.expiryDate || 'N/A'}
                </div>
              </div>
              {item.notes && (
                <div className="col-span-2 sm:col-span-4 pt-1 border-t border-neutral-100 text-neutral-600">
                  <strong className="text-[#222528]">Submission Note:</strong> {item.notes}
                </div>
              )}
              {(reviewedBy || approvedBy) && (
                <div className="col-span-2 sm:col-span-4 pt-1 border-t border-neutral-100 text-neutral-600 flex flex-wrap gap-3">
                  {reviewedBy && (
                    <span>
                      <strong className="text-[#222528]">Last Reviewed:</strong> {reviewedBy}
                      {reviewedAt ? ` (${reviewedAt.slice(0, 10)})` : ''}
                    </span>
                  )}
                  {approvedBy && (
                    <span>
                      <strong className="text-[#2E7D32]">Approved By:</strong> {approvedBy}
                    </span>
                  )}
                </div>
              )}
            </div>

            {rejectionReason && (
              <div className="px-3 py-2 rounded bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <strong>Rejection Feedback:</strong> {rejectionReason}
                </div>
              </div>
            )}

            <div className="bg-white rounded border border-neutral-200 overflow-hidden">
              <div className="px-3 py-2 border-b border-neutral-200 flex items-center justify-between text-xs bg-white">
                <span className="font-medium text-[#222528] flex items-center gap-1.5 truncate">
                  <FileText className="w-3.5 h-3.5 text-[#2B72B8] shrink-0" />
                  <span className="truncate">{item.fileName || 'No file uploaded yet'}</span>
                </span>
                {item.fileSize ? (
                  <span className="text-[11px] text-neutral-400 tabular-nums shrink-0">
                    {Math.max(1, Math.round(item.fileSize / 1024))} KB
                  </span>
                ) : null}
              </div>

              <div className="p-3 min-h-[280px] flex items-center justify-center bg-neutral-50">
                {!item.fileName && !item.storedFileId ? (
                  <div className="text-center text-xs text-neutral-500 py-8">
                    No document file has been uploaded for this requirement yet.
                  </div>
                ) : previewLoading ? (
                  <div className="text-xs text-neutral-500 py-10">Loading document preview...</div>
                ) : previewError ? (
                  <div className="text-center space-y-2 py-8">
                    <div className="text-xs text-red-700">{previewError}</div>
                    <button
                      type="button"
                      onClick={() => void handleDownload()}
                      className="px-3 py-1.5 rounded bg-[#2B72B8] text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download File Instead</span>
                    </button>
                  </div>
                ) : previewMime.startsWith('image/') && previewUrl ? (
                  <img
                    src={previewUrl}
                    alt={item.fileName || 'Submitted document preview'}
                    className="max-h-[380px] w-auto mx-auto rounded border border-neutral-200 object-contain bg-white"
                  />
                ) : previewMime.includes('pdf') && previewUrl ? (
                  <iframe
                    src={previewUrl}
                    title={item.fileName || 'PDF Document Preview'}
                    className="w-full h-[380px] rounded border border-neutral-200 bg-white"
                  />
                ) : previewText !== null ? (
                  <pre className="w-full max-h-[380px] overflow-auto text-[11px] font-mono text-[#222528] bg-white p-3 rounded border border-neutral-200 whitespace-pre-wrap break-words">
                    {previewText}
                  </pre>
                ) : (
                  <div className="text-center space-y-3 py-8">
                    <FileText className="w-10 h-10 text-[#2B72B8] mx-auto" />
                    <div className="text-xs text-neutral-600 max-w-xs">
                      Inline browser preview is unavailable for this file format ({previewMime || 'document'}). Download to inspect the full attachment.
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDownload()}
                      className="px-3.5 py-2 rounded bg-[#2B72B8] hover:bg-[#1E5B99] text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download {item.fileName || 'Document'}</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Right: Review History & Admin Comment / Decision Controls */}
          <div className="lg:col-span-5 p-4 flex flex-col justify-between gap-4 bg-white">
            <div className="space-y-3 flex-1 min-h-0 flex flex-col">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold text-[#222528] flex items-center gap-1.5">
                  <MessageSquare className="w-3.5 h-3.5 text-[#4CAF50]" />
                  <span>Review &amp; Comments ({comments.length})</span>
                </h4>
              </div>

              <div className="flex-1 max-h-[270px] overflow-y-auto space-y-2.5 pr-1">
                {comments.length === 0 ? (
                  <div className="p-4 rounded border border-dashed border-neutral-200 text-center text-xs text-neutral-500">
                    No review comments yet.
                  </div>
                ) : (
                  comments.map((cmt) => {
                    const badgeClass =
                      cmt.action === 'APPROVE'
                        ? 'bg-green-100 text-green-800'
                        : cmt.action === 'REJECT'
                        ? 'bg-red-100 text-red-800'
                        : cmt.action === 'REVIEWED'
                        ? 'bg-blue-100 text-blue-800'
                        : 'bg-neutral-100 text-neutral-700';
                    return (
                      <div
                        key={cmt.id}
                        className="p-2.5 rounded border border-neutral-200 bg-[#F9FAFB] text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="font-semibold text-[#222528] truncate">
                            {cmt.authorName}
                          </div>
                          <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0 ${badgeClass}`}>
                            {cmt.action}
                          </span>
                        </div>
                        <p className="text-neutral-700 whitespace-pre-wrap break-words leading-relaxed">
                          {cmt.message}
                        </p>
                        <div className="text-[10px] text-neutral-400 tabular-nums">
                          {cmt.createdAt.slice(0, 16).replace('T', ' ')}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {isAdmin ? (
              <div className="pt-3 border-t border-neutral-200 space-y-2.5">
                {actionError && (
                  <div className="px-3 py-2 rounded bg-red-50 border border-red-200 text-xs text-red-700">
                    {actionError}
                  </div>
                )}
                {actionNotice && (
                  <div className="px-3 py-2 rounded bg-green-50 border border-green-200 text-xs text-green-800">
                    {actionNotice}
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">
                    Admin Review Comment / Feedback
                  </label>
                  <textarea
                    ref={commentInputRef}
                    rows={3}
                    value={commentText}
                    onChange={(e) => setCommentText(e.target.value)}
                    placeholder="Add review notes, requested corrections, or approval remarks..."
                    className="w-full p-2.5 text-xs border border-neutral-300 rounded focus:outline-none focus:ring-1 focus:ring-[#4CAF50]"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void submitDecision('COMMENT')}
                    className="px-3 py-2 rounded border border-neutral-300 bg-white hover:bg-neutral-50 text-[#222528] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    <Send className="w-3.5 h-3.5 text-[#2B72B8]" />
                    <span>{busyAction === 'COMMENT' ? 'Posting...' : 'Post Comment'}</span>
                  </button>

                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void submitDecision('REVIEW')}
                    className="px-3 py-2 rounded bg-[#2B72B8] hover:bg-[#1E5B99] text-white font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    <Clock className="w-3.5 h-3.5" />
                    <span>{busyAction === 'REVIEW' ? 'Saving...' : 'Mark Reviewed'}</span>
                  </button>

                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void submitDecision('APPROVE')}
                    className="px-3 py-2 rounded bg-[#4CAF50] hover:bg-[#43A047] text-white font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{busyAction === 'APPROVE' ? 'Approving...' : 'Approve'}</span>
                  </button>

                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void submitDecision('REJECT')}
                    className="px-3 py-2 rounded bg-[#DC2626] hover:bg-[#B91C1C] text-white font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    <span>{busyAction === 'REJECT' ? 'Rejecting...' : 'Reject'}</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="pt-3 border-t border-neutral-200 text-[11px] text-neutral-500">
                Only your Company Admin can review, comment, approve, or reject submitted compliance evidence.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
