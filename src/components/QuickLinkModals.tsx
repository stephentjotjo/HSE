import React, { useEffect, useState } from 'react';
import { X, Video, QrCode, CheckCircle2, ShieldAlert, ShieldCheck } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { IncidentCategory, Project, UserAccount } from '../types/she';

export type QuickModalType =
  | 'incident'
  | 'capa'
  | 'audit'
  | 'workHours'
  | 'observation'
  | 'meeting'
  | 'videos'
  | 'qr'
  | null;

interface QuickLinkModalsProps {
  modalType: QuickModalType;
  user: UserAccount;
  projects: Project[];
  defaultProjectId: string;
  onClose: () => void;
  onSaved: () => void;
}

export const QuickLinkModals: React.FC<QuickLinkModalsProps> = ({
  modalType,
  user,
  projects,
  defaultProjectId,
  onClose,
  onSaved,
}) => {
  const initialProjectId = defaultProjectId || projects[0]?.id || '';
  const [projectId, setProjectId] = useState(initialProjectId);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  // Incident fields
  const [incCategory, setIncCategory] = useState<IncidentCategory>('NEAR_MISS');
  const [incTitle, setIncTitle] = useState('');
  const [incLocation, setIncLocation] = useState('');
  const [incSeverity, setIncSeverity] = useState<'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'>('MEDIUM');
  const [incDesc, setIncDesc] = useState('');

  // CAPA fields
  const [capaTitle, setCapaTitle] = useState('');
  const [capaSource, setCapaSource] = useState('Workplace Inspection');
  const [capaDueDate, setCapaDueDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    return d.toISOString().slice(0, 10);
  });
  const [capaPriority, setCapaPriority] = useState<'LOW' | 'MEDIUM' | 'HIGH'>('HIGH');

  // Work hours fields
  const [whPeriod, setWhPeriod] = useState('Dec 2026');
  const [whHours, setWhHours] = useState('1250');
  const [whHeadcount, setWhHeadcount] = useState('25');

  // Activity fields (Audit / Observation / Safety Meeting)
  const [actTitle, setActTitle] = useState('');
  const [actOutcome, setActOutcome] = useState('100% Compliant');
  const [actDetails, setActDetails] = useState('');

  // Date & Time fields for Leading Indicators (Audit, Observation, Safety Meeting, Work Hours)
  const [logDate, setLogDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [logTime, setLogTime] = useState(() => {
    const now = new Date();
    return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  });

  useEffect(() => {
    if (!modalType) return;
    const now = new Date();
    setLogDate(now.toISOString().slice(0, 10));
    setLogTime(
      `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
    );
    if (defaultProjectId) {
      setProjectId(defaultProjectId);
    }
  }, [modalType, defaultProjectId]);

  // QR scanner lookup state
  const [qrInput, setQrInput] = useState(projects[0]?.code || 'APX-JHB-01');
  const matchedProject = projects.find(
    (p) => p.code.toLowerCase() === qrInput.trim().toLowerCase() || p.id === qrInput.trim()
  );

  if (!modalType) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      if (modalType === 'incident') {
        await apiFetch('/api/incidents', {
          method: 'POST',
          body: JSON.stringify({
            projectId: projectId || projects[0]?.id,
            category: incCategory,
            title: incTitle,
            location: incLocation,
            severity: incSeverity,
            description: incDesc,
          }),
        });
      } else if (modalType === 'capa') {
        await apiFetch('/api/capas', {
          method: 'POST',
          body: JSON.stringify({
            projectId: projectId || projects[0]?.id,
            title: capaTitle,
            source: capaSource,
            dueDate: capaDueDate,
            priority: capaPriority,
          }),
        });
      } else if (modalType === 'workHours') {
        await apiFetch('/api/work-hours', {
          method: 'POST',
          body: JSON.stringify({
            projectId: projectId || projects[0]?.id,
            periodLabel: whPeriod,
            hoursWorked: Number(whHours),
            headcount: Number(whHeadcount),
            submittedAt: logDate,
            submittedTime: logTime,
          }),
        });
      } else if (modalType === 'audit' || modalType === 'observation' || modalType === 'meeting') {
        const typeMap = {
          audit: 'AUDIT_INSPECTION',
          observation: 'OBSERVATION',
          meeting: 'SAFETY_MEETING',
        } as const;
        await apiFetch('/api/activities', {
          method: 'POST',
          body: JSON.stringify({
            projectId: projectId || projects[0]?.id,
            type: typeMap[modalType],
            title: actTitle,
            scoreOrOutcome: actOutcome,
            details: actDetails,
            recordedAt: logDate,
            recordedTime: logTime,
          }),
        });
      }
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSubmitting(false);
    }
  }

  const titleMap: Record<Exclude<QuickModalType, null>, string> = {
    incident: 'Report an Incident / Event',
    capa: 'Create a CAPA (Corrective & Preventive Action)',
    audit: 'Complete an Audit or Inspection',
    workHours: 'Submit Work Hours',
    observation: 'Record Work Observation',
    meeting: 'Record Safety Meeting (Toolbox Talk)',
    videos: 'Welcome & Site SHE Induction Videos',
    qr: 'Scan QR Code — Site & SHE File Verification',
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
      <div className="bg-white rounded-md shadow-xl border border-neutral-200 w-full max-w-lg overflow-hidden">
        <div className="px-4 py-3 bg-[#4CAF50] text-white flex items-center justify-between">
          <h3 className="text-sm font-semibold">{titleMap[modalType]}</h3>
          <button
            type="button"
            onClick={onClose}
            className="text-white/90 hover:text-white cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {modalType === 'videos' ? (
          <div className="p-5 space-y-4 text-xs">
            <div className="bg-[#222528] text-white rounded p-5 flex flex-col items-center justify-center text-center">
              <Video className="w-10 h-10 text-[#4CAF50] mb-2" />
              <div className="text-sm font-semibold">
                OHSA &amp; Construction Regulations 2014 — Mandatory Site Induction Briefing
              </div>
              <p className="text-neutral-300 mt-1 max-w-sm">
                Covers Life-Saving Rules, Working at Heights (CR 10), Electrical LOTO, Excavation Barricading, and Emergency Assembly Procedures.
              </p>
            </div>
            <div className="space-y-2">
              <div className="p-3 rounded border border-neutral-200 flex items-center justify-between">
                <div>
                  <div className="font-semibold text-[#222528]">Module 1: Principal Contractor Site Rules</div>
                  <div className="text-neutral-500">Duration: 6 min · Mandatory prior to gate access</div>
                </div>
                <span className="text-[#4CAF50] font-semibold inline-flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" /> Ready
                </span>
              </div>
              <div className="p-3 rounded border border-neutral-200 flex items-center justify-between">
                <div>
                  <div className="font-semibold text-[#222528]">Module 2: Fall Protection &amp; Rescue Awareness</div>
                  <div className="text-neutral-500">Duration: 8 min · CR 10 compliance</div>
                </div>
                <span className="text-[#4CAF50] font-semibold inline-flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" /> Ready
                </span>
              </div>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 bg-[#4CAF50] text-white rounded font-medium cursor-pointer"
              >
                Close Briefing
              </button>
            </div>
          </div>
        ) : modalType === 'qr' ? (
          <div className="p-5 space-y-4 text-xs">
            <div className="flex items-center gap-3 p-3.5 rounded bg-neutral-50 border border-neutral-200">
              <QrCode className="w-10 h-10 text-[#222528] shrink-0" />
              <div>
                <div className="font-semibold text-[#222528]">Site Gate &amp; Equipment QR Lookup</div>
                <p className="text-neutral-500">
                  Enter or scan a Project Code (e.g. <span className="font-mono">APX-JHB-01</span> or{' '}
                  <span className="font-mono">APX-PTA-02</span>) to verify real-time License To Operate status.
                </p>
              </div>
            </div>

            <div>
              <label className="block font-medium text-neutral-700 mb-1">Scanned QR / Project Code</label>
              <input
                type="text"
                value={qrInput}
                onChange={(e) => setQrInput(e.target.value)}
                className="w-full px-3 py-2 border border-neutral-300 rounded font-mono text-xs"
                placeholder="APX-JHB-01"
              />
            </div>

            {matchedProject ? (
              <div className="p-3.5 rounded border border-neutral-200 space-y-2">
                <div className="font-semibold text-sm text-[#222528]">
                  {matchedProject.name} ({matchedProject.code})
                </div>
                <div className="text-neutral-500">
                  Location: {matchedProject.location} · Client: {matchedProject.clientName}
                </div>
                {(matchedProject as Project & { licenseToOperate?: string }).licenseToOperate === 'APPROVED' ? (
                  <div className="flex items-center gap-2 text-green-700 font-semibold">
                    <ShieldCheck className="w-4 h-4" />
                    <span>LICENSE TO OPERATE: APPROVED — AUTHORISED FOR WORK</span>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 text-red-700 font-semibold">
                    <ShieldAlert className="w-4 h-4" />
                    <span>LICENSE TO OPERATE: CHECK SHE FILE COMPLIANCE</span>
                  </div>
                )}
              </div>
            ) : (
              <div className="text-neutral-500 italic">No matching project code found in your scope.</div>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 bg-[#222528] text-white rounded font-medium cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="p-4 space-y-3.5 text-xs">
            {error && (
              <div className="px-3 py-2 rounded bg-red-50 border border-red-200 text-red-700">
                {error}
              </div>
            )}

            <div>
              <label className="block font-medium text-neutral-700 mb-1">Project / Site</label>
              <select
                value={projectId || projects[0]?.id || ''}
                onChange={(e) => setProjectId(e.target.value)}
                className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} — {p.name}
                  </option>
                ))}
              </select>
            </div>

            {modalType === 'incident' && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium text-neutral-700 mb-1">Category (Updates KPI)</label>
                    <select
                      value={incCategory}
                      onChange={(e) => setIncCategory(e.target.value as IncidentCategory)}
                      className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                    >
                      <option value="NEAR_MISS">Near Miss</option>
                      <option value="ENVIRONMENTAL">Environmental Event</option>
                      <option value="QUALITY_EVENT">Quality Event</option>
                      <option value="RECORDABLE">Recordable Injury (TRIR)</option>
                      <option value="LOST_TIME">Lost Time Injury (LTIR &amp; TRIR)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-medium text-neutral-700 mb-1">Severity</label>
                    <select
                      value={incSeverity}
                      onChange={(e) => setIncSeverity(e.target.value as typeof incSeverity)}
                      className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                    >
                      <option value="LOW">Low</option>
                      <option value="MEDIUM">Medium</option>
                      <option value="HIGH">High</option>
                      <option value="CRITICAL">Critical</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block font-medium text-neutral-700 mb-1">Incident Title</label>
                  <input
                    required
                    type="text"
                    value={incTitle}
                    onChange={(e) => setIncTitle(e.target.value)}
                    placeholder="e.g. Unbarricaded floor opening on Level 2"
                    className="w-full px-3 py-2 border border-neutral-300 rounded"
                  />
                </div>
                <div>
                  <label className="block font-medium text-neutral-700 mb-1">Exact Site Location</label>
                  <input
                    type="text"
                    value={incLocation}
                    onChange={(e) => setIncLocation(e.target.value)}
                    placeholder="e.g. North Wing Shaft"
                    className="w-full px-3 py-2 border border-neutral-300 rounded"
                  />
                </div>
                <div>
                  <label className="block font-medium text-neutral-700 mb-1">Description &amp; Immediate Action</label>
                  <textarea
                    rows={3}
                    value={incDesc}
                    onChange={(e) => setIncDesc(e.target.value)}
                    placeholder="Describe what happened and immediate containment taken..."
                    className="w-full px-3 py-2 border border-neutral-300 rounded"
                  />
                </div>
              </>
            )}

            {modalType === 'capa' && (
              <>
                <div>
                  <label className="block font-medium text-neutral-700 mb-1">Corrective Action Title</label>
                  <input
                    required
                    type="text"
                    value={capaTitle}
                    onChange={(e) => setCapaTitle(e.target.value)}
                    placeholder="e.g. Replace damaged scaffold toe-board in Zone A"
                    className="w-full px-3 py-2 border border-neutral-300 rounded"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium text-neutral-700 mb-1">Source</label>
                    <input
                      type="text"
                      value={capaSource}
                      onChange={(e) => setCapaSource(e.target.value)}
                      className="w-full px-3 py-2 border border-neutral-300 rounded"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-neutral-700 mb-1">Due Date</label>
                    <input
                      required
                      type="date"
                      value={capaDueDate}
                      onChange={(e) => setCapaDueDate(e.target.value)}
                      className="w-full px-3 py-2 border border-neutral-300 rounded"
                    />
                  </div>
                </div>
                <div>
                  <label className="block font-medium text-neutral-700 mb-1">Priority</label>
                  <select
                    value={capaPriority}
                    onChange={(e) => setCapaPriority(e.target.value as typeof capaPriority)}
                    className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                  >
                    <option value="LOW">Low</option>
                    <option value="MEDIUM">Medium</option>
                    <option value="HIGH">High</option>
                  </select>
                </div>
              </>
            )}

            {modalType === 'workHours' && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium text-neutral-700 mb-1">Date</label>
                    <input
                      required
                      type="date"
                      value={logDate}
                      onChange={(e) => setLogDate(e.target.value)}
                      className="w-full px-3 py-2 border border-neutral-300 rounded tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-neutral-700 mb-1">Time</label>
                    <input
                      required
                      type="time"
                      value={logTime}
                      onChange={(e) => setLogTime(e.target.value)}
                      className="w-full px-3 py-2 border border-neutral-300 rounded tabular-nums"
                    />
                  </div>
                </div>
                <div>
                  <label className="block font-medium text-neutral-700 mb-1">Reporting Period</label>
                  <input
                    required
                    type="text"
                    value={whPeriod}
                    onChange={(e) => setWhPeriod(e.target.value)}
                    className="w-full px-3 py-2 border border-neutral-300 rounded"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium text-neutral-700 mb-1">Total Hours Worked</label>
                    <input
                      required
                      min={1}
                      type="number"
                      value={whHours}
                      onChange={(e) => setWhHours(e.target.value)}
                      className="w-full px-3 py-2 border border-neutral-300 rounded tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-neutral-700 mb-1">Average Headcount</label>
                    <input
                      required
                      min={1}
                      type="number"
                      value={whHeadcount}
                      onChange={(e) => setWhHeadcount(e.target.value)}
                      className="w-full px-3 py-2 border border-neutral-300 rounded tabular-nums"
                    />
                  </div>
                </div>
                <p className="text-[11px] text-neutral-500">
                  Submitting work hours updates the Dashboard Work Hours KPI and recalculates TRIR / LTIR automatically.
                </p>
              </>
            )}

            {(modalType === 'audit' || modalType === 'observation' || modalType === 'meeting') && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium text-neutral-700 mb-1">Date</label>
                    <input
                      required
                      type="date"
                      value={logDate}
                      onChange={(e) => setLogDate(e.target.value)}
                      className="w-full px-3 py-2 border border-neutral-300 rounded tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-neutral-700 mb-1">Time</label>
                    <input
                      required
                      type="time"
                      value={logTime}
                      onChange={(e) => setLogTime(e.target.value)}
                      className="w-full px-3 py-2 border border-neutral-300 rounded tabular-nums"
                    />
                  </div>
                </div>
                <div>
                  <label className="block font-medium text-neutral-700 mb-1">
                    {modalType === 'audit'
                      ? 'Audit / Inspection Title'
                      : modalType === 'observation'
                      ? 'Observation Subject'
                      : 'Safety Meeting / Toolbox Talk Topic'}
                  </label>
                  <input
                    required
                    type="text"
                    value={actTitle}
                    onChange={(e) => setActTitle(e.target.value)}
                    placeholder={
                      modalType === 'audit'
                        ? 'e.g. Monthly CR 7(1)(c) SHE File & Site Audit'
                        : modalType === 'observation'
                        ? 'e.g. Correct 3-point contact on extension ladder'
                        : 'e.g. Daily DSTI: Excavation Shoring & PPE'
                    }
                    className="w-full px-3 py-2 border border-neutral-300 rounded"
                  />
                </div>
                <div>
                  <label className="block font-medium text-neutral-700 mb-1">
                    {modalType === 'meeting' ? 'Attendees Count / Sign-Off' : 'Outcome / Score'}
                  </label>
                  <input
                    type="text"
                    value={actOutcome}
                    onChange={(e) => setActOutcome(e.target.value)}
                    className="w-full px-3 py-2 border border-neutral-300 rounded"
                  />
                </div>
                <div>
                  <label className="block font-medium text-neutral-700 mb-1">Notes / Findings</label>
                  <textarea
                    rows={3}
                    value={actDetails}
                    onChange={(e) => setActDetails(e.target.value)}
                    placeholder={`Recorded by ${user.name}...`}
                    className="w-full px-3 py-2 border border-neutral-300 rounded"
                  />
                </div>
              </>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 bg-neutral-100 hover:bg-neutral-200 text-neutral-700 rounded font-medium cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-2 bg-[#4CAF50] hover:bg-[#43A047] text-white rounded font-medium cursor-pointer disabled:opacity-60"
              >
                {submitting ? 'Saving...' : 'Submit Record'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
