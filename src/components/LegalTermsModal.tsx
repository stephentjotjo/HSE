import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileText,
  Landmark,
  Lock,
  Scale,
  ShieldCheck,
  X,
} from 'lucide-react';
import { IP_RIGHTS_METADATA } from '../data/intellectualPropertyNotice';
import {
  formatLegalTermsAsText,
  SA_LEGAL_CLAUSES,
  SA_LEGAL_EFFECTIVE_DATE,
  SA_LEGAL_TERMS_VERSION,
} from '../data/southAfricaLegalTerms';

interface LegalTermsModalProps {
  open: boolean;
  onClose: () => void;
  companyName?: string;
  onAcceptAll?: () => void;
  alreadyAcceptedAt?: string | null;
}

export const LegalTermsModal: React.FC<LegalTermsModalProps> = ({
  open,
  onClose,
  companyName,
  onAcceptAll,
  alreadyAcceptedAt,
}) => {
  const [selectedSectionId, setSelectedSectionId] = useState<string>('ALL');

  const visibleClauses = useMemo(() => {
    if (selectedSectionId === 'ALL') return SA_LEGAL_CLAUSES;
    return SA_LEGAL_CLAUSES.filter((c) => c.id === selectedSectionId);
  }, [selectedSectionId]);

  if (!open) return null;

  function handleDownloadTxt() {
    const content = formatLegalTermsAsText(companyName);
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `THOR_ISO_SA_Terms_POPIA_${SA_LEGAL_TERMS_VERSION}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sa-legal-terms-title"
    >
      <div className="bg-white rounded-lg border border-[#E5E7EB] shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="bg-[#222528] text-white px-5 py-4 flex items-start justify-between gap-3 shrink-0">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-md bg-[#4CAF50]/20 border border-[#4CAF50]/40 flex items-center justify-center shrink-0">
              <Scale className="w-4 h-4 text-[#4CAF50]" />
            </div>
            <div>
              <h2 id="sa-legal-terms-title" className="text-sm sm:text-base font-bold leading-snug">
                South African Subscriber Terms &amp; Conditions, Automated Debit Mandate &amp; POPIA Notice
              </h2>
              <div className="text-[11px] text-neutral-300 mt-1 flex flex-wrap items-center gap-2">
                <span>Version: {SA_LEGAL_TERMS_VERSION}</span>
                <span>·</span>
                <span>Effective: {SA_LEGAL_EFFECTIVE_DATE}</span>
                <span>·</span>
                <span>Governing Law: Republic of South Africa (ZAR)</span>
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded text-neutral-300 hover:text-white hover:bg-white/10 cursor-pointer"
            aria-label="Close legal terms modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Statute Highlight Strip + Filter */}
        <div className="px-5 py-2.5 bg-neutral-50 border-b border-neutral-200 flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedSectionId('ALL')}
              className={`px-2.5 py-1 rounded font-semibold cursor-pointer ${
                selectedSectionId === 'ALL'
                  ? 'bg-[#222528] text-white'
                  : 'bg-white border border-neutral-300 text-neutral-700 hover:border-[#4CAF50]'
              }`}
            >
              All Clauses ({SA_LEGAL_CLAUSES.length})
            </button>
            <button
              type="button"
              onClick={() => setSelectedSectionId('popia-data-protection')}
              className={`px-2.5 py-1 rounded font-semibold cursor-pointer inline-flex items-center gap-1 ${
                selectedSectionId === 'popia-data-protection'
                  ? 'bg-[#4CAF50] text-white'
                  : 'bg-white border border-neutral-300 text-neutral-700 hover:border-[#4CAF50]'
              }`}
            >
              <ShieldCheck className="w-3 h-3" />
              <span>POPIA Act 4 of 2013</span>
            </button>
            <button
              type="button"
              onClick={() => setSelectedSectionId('debit-mandate')}
              className={`px-2.5 py-1 rounded font-semibold cursor-pointer inline-flex items-center gap-1 ${
                selectedSectionId === 'debit-mandate'
                  ? 'bg-[#4CAF50] text-white'
                  : 'bg-white border border-neutral-300 text-neutral-700 hover:border-[#4CAF50]'
              }`}
            >
              <Landmark className="w-3 h-3" />
              <span>Debit Order Mandate (NPSA)</span>
            </button>
            <button
              type="button"
              onClick={() => setSelectedSectionId('ip-international-copyright')}
              className={`px-2.5 py-1 rounded font-semibold cursor-pointer inline-flex items-center gap-1 ${
                selectedSectionId === 'ip-international-copyright'
                  ? 'bg-[#4CAF50] text-white'
                  : 'bg-white border border-neutral-300 text-neutral-700 hover:border-[#4CAF50]'
              }`}
            >
              <Lock className="w-3 h-3" />
              <span>Copyright &amp; IP Rights</span>
            </button>
          </div>
          <button
            type="button"
            onClick={handleDownloadTxt}
            className="px-2.5 py-1 rounded border border-neutral-300 bg-white hover:border-[#4CAF50] text-neutral-800 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-[#4CAF50]" />
            <span>Download (.txt)</span>
          </button>
        </div>

        {/* Scrollable Legal Clauses */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 bg-white">
          {alreadyAcceptedAt && (
            <div className="px-3.5 py-2.5 rounded-md bg-green-50 border border-green-200 text-xs text-green-900 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#2E7D32] shrink-0" />
              <span>
                Accepted electronically for <strong>{companyName || 'this subscriber'}</strong> on{' '}
                {new Date(alreadyAcceptedAt).toLocaleString()} ({SA_LEGAL_TERMS_VERSION}).
              </span>
            </div>
          )}

          {visibleClauses.map((clause) => (
            <section
              key={clause.id}
              className="rounded-md border border-neutral-200 p-4 space-y-2 bg-neutral-50/40"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-[#222528] flex items-center gap-2">
                  <FileText className="w-4 h-4 text-[#4CAF50] shrink-0" />
                  <span>
                    {clause.number}. {clause.title}
                  </span>
                </h3>
                <span className="px-2 py-0.5 rounded bg-neutral-100 border border-neutral-200 text-[10px] font-semibold text-neutral-700">
                  {clause.statuteRef}
                </span>
              </div>
              <p className="text-xs font-medium text-[#2E7D32]">{clause.summary}</p>
              <div className="space-y-2 text-xs text-neutral-700 leading-relaxed pt-1">
                {clause.paragraphs.map((para, idx) => (
                  <p key={idx}>{para}</p>
                ))}
              </div>
            </section>
          ))}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 bg-neutral-50 border-t border-neutral-200 flex flex-wrap items-center justify-between gap-3 shrink-0 text-xs">
          <div className="text-[11px] text-neutral-500">
            {IP_RIGHTS_METADATA.copyrightNotice} Compliant with POPIA, ECTA, CPA, NPSA, OHSA, SA Copyright Act 98/1978, Cybercrimes Act 19/2020, Berne Convention, WIPO WCT &amp; TRIPS.
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded border border-neutral-300 bg-white text-neutral-700 font-semibold hover:bg-neutral-100 cursor-pointer"
            >
              Close
            </button>
            {onAcceptAll && (
              <button
                type="button"
                onClick={() => {
                  onAcceptAll();
                  onClose();
                }}
                className="px-4 py-2 rounded bg-[#4CAF50] hover:bg-[#43A047] text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Accept Terms, POPIA &amp; Debit Mandate</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
