import React, { useEffect, useState } from 'react';
import { ClipboardCheck, Save, Search, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { SHE_SECTIONS } from '../data/sheRequirements';
import type { Project, SheRequirementTemplate, UserAccount } from '../types/she';

interface AllocateRequirementsModalProps {
  project: Project | null;
  contractor: UserAccount | null;
  onClose: () => void;
  onSaved: () => void;
}

export const AllocateRequirementsModal: React.FC<AllocateRequirementsModalProps> = ({
  project,
  contractor,
  onClose,
  onSaved,
}) => {
  const [templates, setTemplates] = useState<SheRequirementTemplate[]>([]);
  const [allocatedIds, setAllocatedIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [section, setSection] = useState('ALL');

  useEffect(() => {
    if (!project || !contractor) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    apiFetch<{
      allocatedTemplateIds: string[];
      templates: SheRequirementTemplate[];
    }>(
      `/api/admin/allocations?projectId=${encodeURIComponent(project.id)}&contractorId=${encodeURIComponent(contractor.id)}`
    )
      .then((res) => {
        if (!cancelled) {
          setTemplates(res.templates || []);
          setAllocatedIds(res.allocatedTemplateIds || []);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load allocations');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [project?.id, contractor?.id]);

  if (!project || !contractor) return null;

  const allocatedSet = new Set(allocatedIds);
  const q = search.trim().toLowerCase();
  const filtered = templates.filter((t) => {
    if (section !== 'ALL' && t.section !== section) return false;
    if (
      q &&
      !t.code.toLowerCase().includes(q) &&
      !t.name.toLowerCase().includes(q) &&
      !t.regulationRef.toLowerCase().includes(q)
    ) {
      return false;
    }
    return true;
  });

  function toggle(id: string) {
    setAllocatedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  function allocateVisible() {
    const next = new Set(allocatedIds);
    filtered.forEach((t) => next.add(t.id));
    setAllocatedIds(Array.from(next));
  }

  function clearVisible() {
    const visibleIds = new Set(filtered.map((t) => t.id));
    setAllocatedIds((prev) => prev.filter((id) => !visibleIds.has(id)));
  }

  async function handleSave() {
    if (!project || !contractor) return;
    setSaving(true);
    setError('');
    try {
      await apiFetch('/api/admin/allocations', {
        method: 'PUT',
        body: JSON.stringify({
          projectId: project.id,
          contractorId: contractor.id,
          templateIds: allocatedIds,
        }),
      });
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save allocations');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
      <div className="bg-white rounded-md shadow-xl border border-neutral-200 w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
        <div className="px-4 py-3 bg-[#4CAF50] text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <ClipboardCheck className="w-4 h-4 shrink-0" />
            <div className="min-w-0">
              <h3 className="text-sm font-semibold truncate">
                Allocate Statutory Requirements — {contractor.companyName} ({contractor.name})
              </h3>
              <p className="text-[11px] text-white/90 truncate">
                Project: {project.code} — {project.name} · Only checked items appear in this contractor&apos;s SHE File
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-white/90 hover:text-white cursor-pointer ml-2"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-3.5 border-b border-neutral-200 bg-[#F9FAFB] space-y-2.5 shrink-0">
          {error && (
            <div className="px-3 py-2 rounded bg-red-50 border border-red-200 text-xs text-red-700">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search code, requirement, or regulation ref..."
                className="w-full pl-8 pr-3 py-2 border border-neutral-300 rounded bg-white"
              />
            </div>
            <select
              value={section}
              onChange={(e) => setSection(e.target.value)}
              className="w-full px-3 py-2 border border-neutral-300 rounded bg-white text-[#222528]"
            >
              <option value="ALL">All 12 SHE File Sections ({templates.length})</option>
              {SHE_SECTIONS.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setAllocatedIds(templates.filter((t) => t.critical).map((t) => t.id))}
                className="px-2.5 py-1 rounded border border-neutral-300 bg-white hover:bg-neutral-100 font-medium cursor-pointer"
              >
                Core Critical Only
              </button>
              <button
                type="button"
                onClick={allocateVisible}
                className="px-2.5 py-1 rounded border border-neutral-300 bg-white hover:bg-neutral-100 font-medium cursor-pointer"
              >
                Allocate Visible ({filtered.length})
              </button>
              <button
                type="button"
                onClick={clearVisible}
                className="px-2.5 py-1 rounded border border-neutral-300 bg-white hover:bg-neutral-100 font-medium cursor-pointer"
              >
                Unallocate Visible
              </button>
              <button
                type="button"
                onClick={() => setAllocatedIds(templates.map((t) => t.id))}
                className="px-2.5 py-1 rounded border border-neutral-300 bg-white hover:bg-neutral-100 font-medium cursor-pointer"
              >
                Allocate All
              </button>
              <button
                type="button"
                onClick={() => setAllocatedIds([])}
                className="px-2.5 py-1 rounded border border-red-200 text-red-700 bg-white hover:bg-red-50 font-medium cursor-pointer"
              >
                Clear All
              </button>
            </div>
            <div className="text-neutral-600 tabular-nums">
              Selected: <strong className="text-[#222528]">{allocatedIds.length}</strong> /{' '}
              {templates.length}
            </div>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-neutral-100 text-xs">
          {loading ? (
            <div className="p-8 text-center text-neutral-500">Loading statutory requirements...</div>
          ) : (
            filtered.map((tpl) => {
              const checked = allocatedSet.has(tpl.id);
              return (
                <label
                  key={tpl.id}
                  className={`px-4 py-2.5 flex items-start gap-3 cursor-pointer hover:bg-neutral-50 ${
                    checked ? 'bg-green-50/35' : ''
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggle(tpl.id)}
                    className="mt-0.5 rounded border-neutral-300 text-[#4CAF50] focus:ring-[#4CAF50]"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-semibold text-[#222528]">{tpl.code}</span>
                      <span className="font-medium text-[#222528]">{tpl.name}</span>
                      {tpl.critical && (
                        <span className="text-[10px] font-semibold text-[#DC2626]">CRITICAL</span>
                      )}
                    </div>
                    <div className="text-[11px] text-neutral-500 mt-0.5">
                      {tpl.section} · {tpl.regulationRef}
                    </div>
                  </div>
                  <span
                    className={`text-[11px] font-semibold shrink-0 ${
                      checked ? 'text-[#2E7D32]' : 'text-neutral-400'
                    }`}
                  >
                    {checked ? 'ALLOCATED' : 'NOT ALLOCATED'}
                  </span>
                </label>
              );
            })
          )}
        </div>

        <div className="px-4 py-3 border-t border-neutral-200 bg-white flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 text-xs font-medium text-neutral-700 bg-neutral-100 hover:bg-neutral-200 rounded cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving || loading}
            onClick={() => void handleSave()}
            className="px-4 py-2 text-xs font-medium text-white bg-[#4CAF50] hover:bg-[#43A047] rounded inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'Saving...' : `Save Allocation (${allocatedIds.length})`}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
