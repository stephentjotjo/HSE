import React, { useEffect, useState } from 'react';
import {
  ShieldAlert,
  Building2,
  FolderPlus,
  UserPlus,
  CheckCircle2,
  XCircle,
  Settings,
  FilePlus2,
  Ban,
  Power,
  Trash2,
  ClipboardCheck,
  Search,
  Save,
  Download,
  Eye,
  MessageSquare,
  FolderKanban,
} from 'lucide-react';
import { apiFetch, downloadWithAuth } from '../lib/api';
import { SHE_SECTIONS } from '../data/sheRequirements';
import { DocumentReviewModal, type ReviewableSheDocument } from './DocumentReviewModal';
import type {
  Company,
  MergedSheItem,
  Project,
  SheRequirementTemplate,
  SubscriptionPlanId,
  SubscriptionPlanInfo,
  SystemSettings,
  UserAccount,
  UserRole,
} from '../types/she';

export type AdminConsoleTab =
  | 'approvals'
  | 'allocations'
  | 'projects'
  | 'users'
  | 'companies'
  | 'templates'
  | 'settings';

interface AdminConsoleViewProps {
  user: UserAccount;
  initialTab?: AdminConsoleTab;
  onDataChanged: () => void;
  liveRevision?: number;
}

interface AdminOverviewResponse {
  companies: Company[];
  projects: (Project & {
    compliancePercent: number;
    licenseToOperate: 'APPROVED' | 'DENIED';
    pendingApprovalCount: number;
    expiredCount: number;
  })[];
  users: UserAccount[];
  pendingApprovals: ReviewableSheDocument[];
  submittedDocuments?: ReviewableSheDocument[];
  templates: SheRequirementTemplate[];
  settings: SystemSettings;
  plans?: SubscriptionPlanInfo[];
}

export const AdminConsoleView: React.FC<AdminConsoleViewProps> = ({
  user,
  initialTab = 'approvals',
  onDataChanged,
  liveRevision = 0,
}) => {
  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeTab, setActiveTab] = useState<AdminConsoleTab>(initialTab);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  // Forms
  const [newProjName, setNewProjName] = useState('');
  const [newProjCode, setNewProjCode] = useState('');
  const [newProjLoc, setNewProjLoc] = useState('');
  const [newProjCompanyId, setNewProjCompanyId] = useState(user.companyId);

  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('Contractor@2026!');
  const [newUserContractorCompany, setNewUserContractorCompany] = useState('');
  const [newUserRole, setNewUserRole] = useState<UserRole>('CONTRACTOR');
  const [newUserCompanyId, setNewUserCompanyId] = useState(user.companyId);
  const [newUserProjectIds, setNewUserProjectIds] = useState<string[]>([]);
  const [userNotice, setUserNotice] = useState('');
  const [editingProjectsUserId, setEditingProjectsUserId] = useState<string | null>(null);
  const [editingProjectIds, setEditingProjectIds] = useState<string[]>([]);
  const [savingUserProjects, setSavingUserProjects] = useState(false);

  const [newCompName, setNewCompName] = useState('');
  const [newCompReg, setNewCompReg] = useState('');
  const [newCompInd, setNewCompInd] = useState('Construction & Civil Engineering');
  const [newCompAdminName, setNewCompAdminName] = useState('');
  const [newCompAdminEmail, setNewCompAdminEmail] = useState('');
  const [newCompAdminPassword, setNewCompAdminPassword] = useState('Admin@2026!');
  const [newCompPlanId, setNewCompPlanId] = useState<SubscriptionPlanId>('BASIC');
  const [newCompFreeTrial, setNewCompFreeTrial] = useState(true);
  const [compNotice, setCompNotice] = useState('');

  const [tplCode, setTplCode] = useState('');
  const [tplName, setTplName] = useState('');
  const [tplRef, setTplRef] = useState('');
  const [tplSection, setTplSection] = useState(SHE_SECTIONS[0]);
  const [tplCritical, setTplCritical] = useState(false);

  const [rejectReasonMap, setRejectReasonMap] = useState<Record<string, string>>({});
  const [docQueueFilter, setDocQueueFilter] = useState<'PENDING' | 'ALL'>('PENDING');
  const [reviewModalState, setReviewModalState] = useState<{
    item: ReviewableSheDocument;
    focus: 'review' | 'comment';
  } | null>(null);
  const [confirmDeleteProjectId, setConfirmDeleteProjectId] = useState<string | null>(null);
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState<string | null>(null);

  // Requirement Allocation state
  const [allocProjectId, setAllocProjectId] = useState('');
  const [allocContractorId, setAllocContractorId] = useState('');
  const [allocatedIds, setAllocatedIds] = useState<string[]>([]);
  const [allocLoading, setAllocLoading] = useState(false);
  const [allocSaving, setAllocSaving] = useState(false);
  const [allocNotice, setAllocNotice] = useState('');
  const [allocSearch, setAllocSearch] = useState('');
  const [allocSection, setAllocSection] = useState('ALL');

  async function loadOverview(silent = false) {
    if (user.role === 'CONTRACTOR') {
      setLoading(false);
      return;
    }
    if (!silent) {
      setLoading(true);
      setError('');
    }
    try {
      const res = await apiFetch<AdminOverviewResponse>('/api/admin/overview');
      setOverview(res);
      if (res.projects[0] && !overview && newUserProjectIds.length === 0) {
        setNewUserProjectIds([res.projects[0].id]);
      }
      if (res.projects[0] && !allocProjectId) {
        const firstProj = res.projects[0];
        setAllocProjectId(firstProj.id);
        const matchingContractor =
          res.users.find(
            (u) =>
              u.role === 'CONTRACTOR' &&
              u.companyId === firstProj.companyId &&
              firstProj.assignedContractorIds.includes(u.id)
          ) ||
          res.users.find((u) => u.role === 'CONTRACTOR' && u.companyId === firstProj.companyId) ||
          res.users.find((u) => u.role === 'CONTRACTOR');
        if (matchingContractor) {
          setAllocContractorId(matchingContractor.id);
        }
      }
    } catch (err) {
      if (!silent) {
        setError(err instanceof Error ? err.message : 'Failed to load Administration');
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    void loadOverview(Boolean(overview));
  }, [user.id, user.role, liveRevision]);

  useEffect(() => {
    if (!allocProjectId || !allocContractorId || user.role === 'CONTRACTOR') return;
    let cancelled = false;
    setAllocLoading(true);
    setAllocNotice('');
    apiFetch<{ allocatedTemplateIds: string[] }>(
      `/api/admin/allocations?projectId=${encodeURIComponent(allocProjectId)}&contractorId=${encodeURIComponent(allocContractorId)}`
    )
      .then((res) => {
        if (!cancelled) {
          setAllocatedIds(res.allocatedTemplateIds || []);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load contractor allocations');
        }
      })
      .finally(() => {
        if (!cancelled) setAllocLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [allocProjectId, allocContractorId, user.role]);

  // STRICT ACCESS DENIED SCREEN FOR CONTRACTORS
  if (user.role === 'CONTRACTOR') {
    return (
      <div className="p-6 sm:p-10 max-w-2xl mx-auto">
        <div className="bg-white rounded-md border border-red-200 shadow-xs p-8 text-center">
          <div className="w-14 h-14 rounded-full bg-red-100 text-red-600 flex items-center justify-center mx-auto mb-4">
            <ShieldAlert className="w-8 h-8" />
          </div>
          <h1 className="font-display text-xl font-bold text-[#991B1B] mb-2">Access Denied</h1>
          <p className="text-sm text-neutral-600 mb-4">
            Your account role is <strong>CONTRACTOR</strong> ({user.companyName}). Contractors cannot access Company Administration, view other contractors, or approve their own SHE File documents.
          </p>
          <div className="text-xs text-neutral-400">
            HTTP 403 · Role-Based Access Control Enforced
          </div>
        </div>
      </div>
    );
  }

  async function handleReview(
    projectId: string,
    contractorId: string,
    templateId: string,
    decision: 'APPROVE' | 'REJECT'
  ) {
    const key = `${projectId}-${contractorId}-${templateId}`;
    const entered = (rejectReasonMap[key] || '').trim();
    const reason =
      decision === 'REJECT' ? entered || 'Document incomplete or signature missing' : entered;
    setError('');
    try {
      await apiFetch('/api/admin/she/review', {
        method: 'POST',
        body: JSON.stringify({
          projectId,
          contractorId,
          templateId,
          decision,
          reason,
          comment: reason,
        }),
      });
      if (entered) {
        setRejectReasonMap((prev) => ({ ...prev, [key]: '' }));
      }
      await loadOverview();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Review failed');
    }
  }

  async function handleSaveAllocation() {
    if (!allocProjectId || !allocContractorId) return;
    setAllocSaving(true);
    setError('');
    setAllocNotice('');
    try {
      const res = await apiFetch<{
        allocatedTemplateIds: string[];
        summary: { compliancePercent: number; licenseToOperate: 'APPROVED' | 'DENIED' };
      }>('/api/admin/allocations', {
        method: 'PUT',
        body: JSON.stringify({
          projectId: allocProjectId,
          contractorId: allocContractorId,
          templateIds: allocatedIds,
        }),
      });
      setAllocatedIds(res.allocatedTemplateIds);
      setAllocNotice(
        `Saved ${res.allocatedTemplateIds.length} allocated statutory requirement(s). Contractor compliance: ${res.summary.compliancePercent.toFixed(1)}% · LTO: ${res.summary.licenseToOperate}.`
      );
      await loadOverview();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save allocations');
    } finally {
      setAllocSaving(false);
    }
  }

  async function handleCreateProject(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/api/admin/projects', {
        method: 'POST',
        body: JSON.stringify({
          companyId: user.role === 'MASTER' ? newProjCompanyId : user.companyId,
          name: newProjName,
          code: newProjCode,
          location: newProjLoc,
        }),
      });
      setNewProjName('');
      setNewProjCode('');
      setNewProjLoc('');
      await loadOverview();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create project');
    }
  }

  async function handleToggleProjectStatus(project: Project) {
    setError('');
    try {
      const nextStatus = project.status === 'INACTIVE' ? 'ACTIVE' : 'INACTIVE';
      await apiFetch(`/api/admin/projects/${project.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      await loadOverview();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update project status');
    }
  }

  async function handleDeleteProject(projectId: string) {
    setError('');
    try {
      await apiFetch(`/api/admin/projects/${projectId}`, {
        method: 'DELETE',
      });
      setConfirmDeleteProjectId(null);
      await loadOverview();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete project');
    }
  }

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setUserNotice('');
    try {
      if (user.role === 'MASTER' && newUserRole !== 'CONTRACTOR') {
        await apiFetch('/api/master/users', {
          method: 'POST',
          body: JSON.stringify({
            name: newUserName,
            email: newUserEmail,
            password: newUserPassword,
            role: newUserRole,
            companyId: newUserCompanyId,
          }),
        });
        setUserNotice(`Registered ${newUserRole} account for ${newUserEmail}.`);
      } else {
        const res = await apiFetch<{
          user: UserAccount;
          grantedExistingUser?: boolean;
          grantedProjectIds?: string[];
        }>('/api/admin/contractors', {
          method: 'POST',
          body: JSON.stringify({
            name: newUserName,
            email: newUserEmail,
            password: newUserPassword,
            contractorCompany: newUserContractorCompany.trim() || `${newUserName || 'Subcontractor'} Contracting`,
            projectIds: newUserProjectIds,
            companyId: user.role === 'MASTER' ? newUserCompanyId : user.companyId,
          }),
        });
        const count = res.grantedProjectIds?.length ?? newUserProjectIds.length;
        if (res.grantedExistingUser) {
          setUserNotice(
            `Granted existing contractor ${res.user.email} access to ${count} selected project(s)/site(s). Their existing login password remains unchanged.`
          );
        } else {
          setUserNotice(
            `Contractor access granted for ${res.user.email} across ${count} project(s)/site(s) (Password: ${newUserPassword}). Share these credentials with your contractor to sign in.`
          );
        }
      }
      setNewUserName('');
      setNewUserEmail('');
      setNewUserContractorCompany('');
      await loadOverview();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to register email');
    }
  }

  function handleOpenEditProjects(targetUser: UserAccount) {
    if (editingProjectsUserId === targetUser.id) {
      setEditingProjectsUserId(null);
      return;
    }
    const visibleProjIds = (overview?.projects || [])
      .filter(
        (p) =>
          targetUser.assignedProjectIds.includes(p.id) ||
          p.assignedContractorIds.includes(targetUser.id)
      )
      .map((p) => p.id);
    setEditingProjectIds(visibleProjIds);
    setEditingProjectsUserId(targetUser.id);
    setError('');
  }

  async function handleSaveUserProjects(targetUser: UserAccount) {
    setError('');
    setUserNotice('');
    setSavingUserProjects(true);
    try {
      await apiFetch(`/api/admin/contractors/${targetUser.id}/projects`, {
        method: 'PUT',
        body: JSON.stringify({ projectIds: editingProjectIds }),
      });
      setEditingProjectsUserId(null);
      setUserNotice(
        `Updated project/site access for ${targetUser.email} (${editingProjectIds.length} assigned site(s)).`
      );
      await loadOverview();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update contractor project access');
    } finally {
      setSavingUserProjects(false);
    }
  }

  async function handleToggleUserStatus(target: UserAccount) {
    setError('');
    try {
      const nextStatus = target.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
      const endpoint =
        user.role === 'MASTER'
          ? `/api/master/users/${target.id}`
          : `/api/admin/users/${target.id}/status`;
      await apiFetch(endpoint, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      await loadOverview();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update user status');
    }
  }

  async function handleDeleteUser(targetId: string) {
    setError('');
    try {
      await apiFetch(`/api/master/users/${targetId}`, {
        method: 'DELETE',
      });
      setConfirmDeleteUserId(null);
      await loadOverview();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete registered account');
    }
  }

  async function handleCreateCompany(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setCompNotice('');
    try {
      const res = await apiFetch<{
        company: Company;
        adminUser: UserAccount | null;
        plan: SubscriptionPlanInfo;
      }>('/api/admin/companies', {
        method: 'POST',
        body: JSON.stringify({
          name: newCompName,
          registrationNumber: newCompReg,
          industry: newCompInd,
          planId: newCompPlanId,
          startFreeTrial: newCompFreeTrial,
          adminName: newCompAdminName,
          adminEmail: newCompAdminEmail,
          adminPassword: newCompAdminPassword,
        }),
      });
      const trialInfo =
        res.company.billingStatus === 'TRIAL' && res.company.trialEndsAt
          ? `Free 14-Day Trial active until ${res.company.trialEndsAt}`
          : `Active monthly billing (R${res.plan.monthlyPrice}/month)`;
      const adminInfo = res.adminUser
        ? ` Admin login: ${res.adminUser.email} / ${newCompAdminPassword}.`
        : '';
      setCompNotice(
        `Registered "${res.company.name}" on ${res.plan.name} (${res.plan.siteRangeLabel}) — ${trialInfo}.${adminInfo}`
      );
      setNewCompName('');
      setNewCompReg('');
      setNewCompAdminName('');
      setNewCompAdminEmail('');
      await loadOverview();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to register company');
    }
  }

  async function handleToggleCompany(company: Company) {
    try {
      await apiFetch(`/api/master/companies/${company.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: company.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE',
        }),
      });
      await loadOverview();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update company');
    }
  }

  async function handleDeleteCompany(id: string) {
    try {
      await apiFetch(`/api/master/companies/${id}`, { method: 'DELETE' });
      await loadOverview();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete company');
    }
  }

  async function handleAddTemplate(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/api/master/templates', {
        method: 'POST',
        body: JSON.stringify({
          code: tplCode,
          name: tplName,
          regulationRef: tplRef,
          section: tplSection,
          required: true,
          critical: tplCritical,
        }),
      });
      setTplCode('');
      setTplName('');
      setTplRef('');
      await loadOverview();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add template requirement');
    }
  }

  async function handleSaveSettings(updated: SystemSettings) {
    try {
      await apiFetch('/api/master/settings', {
        method: 'PUT',
        body: JSON.stringify(updated),
      });
      await loadOverview();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update settings');
    }
  }

  if (loading && !overview) {
    return <div className="p-6 text-sm text-neutral-500">Loading administration console...</div>;
  }

  return (
    <div className="p-4 sm:p-5 space-y-4 max-w-[1440px]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-lg font-semibold text-[#222528]">
            {`Admin — ${user.companyName}`}
          </h1>
          <p className="text-xs text-neutral-500">
            Manage projects, allocate requirements, register service providers &amp; companies, and download, review, comment, approve, or reject submitted documents.
          </p>
        </div>
      </div>

      {error && (
        <div className="px-4 py-2.5 rounded bg-red-50 border border-red-200 text-xs text-red-700">
          {error}
        </div>
      )}

      {/* Admin Tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-neutral-200 pb-3">
        <TabBtn
          label={`Document Review & Approvals (${overview?.pendingApprovals.length || 0})`}
          active={activeTab === 'approvals'}
          onClick={() => setActiveTab('approvals')}
        />
        <TabBtn
          label="Allocate Requirements"
          active={activeTab === 'allocations'}
          onClick={() => setActiveTab('allocations')}
        />
        <TabBtn
          label={`Projects (${overview?.projects.length || 0})`}
          active={activeTab === 'projects'}
          onClick={() => setActiveTab('projects')}
        />
        <TabBtn
          label={`Users & Contractors (${overview?.users.length || 0})`}
          active={activeTab === 'users'}
          onClick={() => setActiveTab('users')}
        />
        <TabBtn
          label={
            user.role === 'MASTER'
              ? `Companies (${overview?.companies.length || 0})`
              : `Register Company (${overview?.companies.length || 0})`
          }
          active={activeTab === 'companies'}
          onClick={() => setActiveTab('companies')}
        />
        {user.role === 'MASTER' && (
          <>
            <TabBtn
              label={`SHE Template (${overview?.templates.length || 0})`}
              active={activeTab === 'templates'}
              onClick={() => setActiveTab('templates')}
            />
            <TabBtn
              label="System Settings"
              active={activeTab === 'settings'}
              onClick={() => setActiveTab('settings')}
            />
          </>
        )}
      </div>

      {/* TAB 1: SERVICE PROVIDER DOCUMENT REVIEW, COMMENTS & APPROVALS */}
      {activeTab === 'approvals' && (() => {
        const pendingDocs = overview?.pendingApprovals || [];
        const allSubmittedDocs = overview?.submittedDocuments || pendingDocs;
        const displayedDocs = docQueueFilter === 'PENDING' ? pendingDocs : allSubmittedDocs;

        return (
          <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs overflow-hidden">
            <div className="px-4 py-3 border-b border-neutral-200 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[#222528]">
                  Service Provider Submitted Documents — Review, Comment &amp; Approval
                </h2>
                <p className="text-[11px] text-neutral-500 mt-0.5">
                  Download, inspect, and post compliance review comments before approving or rejecting submitted evidence.
                </p>
              </div>
              <div className="inline-flex items-center gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => setDocQueueFilter('PENDING')}
                  className={`px-2.5 py-1.5 rounded font-medium cursor-pointer ${
                    docQueueFilter === 'PENDING'
                      ? 'bg-[#222528] text-white'
                      : 'bg-neutral-100 text-neutral-700 hover:bg-neutral-200'
                  }`}
                >
                  Pending Approval ({pendingDocs.length})
                </button>
                <button
                  type="button"
                  onClick={() => setDocQueueFilter('ALL')}
                  className={`px-2.5 py-1.5 rounded font-medium cursor-pointer ${
                    docQueueFilter === 'ALL'
                      ? 'bg-[#222528] text-white'
                      : 'bg-neutral-100 text-neutral-700 hover:bg-neutral-200'
                  }`}
                >
                  All Submitted ({allSubmittedDocs.length})
                </button>
              </div>
            </div>

            {!displayedDocs.length ? (
              <div className="p-8 text-center text-xs text-neutral-500">
                {docQueueFilter === 'PENDING'
                  ? 'All pending SHE File submissions have been reviewed. Switch to "All Submitted" to review or comment on completed/earlier documents.'
                  : 'No Service Provider documents have been submitted yet.'}
              </div>
            ) : (
              <div className="divide-y divide-neutral-100">
                {displayedDocs.map((item) => {
                  const key = `${item.projectId}-${item.contractorId}-${item.id}`;
                  const comments = item.reviewComments || [];
                  const latestComment = comments[comments.length - 1];
                  const downloadUrl = item.storedFileId
                    ? `/api/she/file/${encodeURIComponent(item.storedFileId)}`
                    : `/api/she/record-file/${encodeURIComponent(item.recordId)}`;

                  return (
                    <div
                      key={key}
                      className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 text-xs"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-[#222528]">
                            {item.code} — {item.name}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                              item.effectiveStatus === 'COMPLETE'
                                ? 'bg-green-100 text-green-800'
                                : item.effectiveStatus === 'PENDING_APPROVAL'
                                ? 'bg-amber-100 text-amber-800'
                                : item.effectiveStatus === 'EXPIRED'
                                ? 'bg-orange-100 text-orange-800'
                                : 'bg-red-100 text-red-800'
                            }`}
                          >
                            {item.effectiveStatus.replace('_', ' ')}
                          </span>
                          {comments.length > 0 && (
                            <span className="px-2 py-0.5 rounded bg-blue-50 text-blue-700 text-[10px] font-medium inline-flex items-center gap-1">
                              <MessageSquare className="w-3 h-3" />
                              <span>{comments.length} comment{comments.length > 1 ? 's' : ''}</span>
                            </span>
                          )}
                        </div>
                        <div className="text-neutral-500">
                          Project: {item.projectName} · Uploaded by {item.uploadedByName || 'Service Provider'}
                          {item.uploadedAt ? ` on ${item.uploadedAt}` : ''} · File:{' '}
                          <span className="font-medium text-blue-700">
                            {item.fileName || 'No file attached'}
                          </span>
                        </div>
                        {latestComment && (
                          <div className="text-[11px] bg-neutral-50 border border-neutral-200 rounded px-2.5 py-1.5 text-neutral-700">
                            <strong className="text-[#222528]">
                              {latestComment.authorName} ({latestComment.action}):
                            </strong>{' '}
                            {latestComment.message}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        {(item.fileName || item.storedFileId) && (
                          <button
                            type="button"
                            onClick={() =>
                              void downloadWithAuth(
                                downloadUrl,
                                item.fileName || `${item.code}_Submitted_Document.txt`
                              ).catch((err) =>
                                setError(err instanceof Error ? err.message : 'Download failed')
                              )
                            }
                            className="px-2.5 py-1.5 border border-neutral-300 bg-white hover:bg-neutral-50 text-[#222528] rounded font-medium inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5 text-[#2B72B8]" />
                            <span>Download</span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => setReviewModalState({ item, focus: 'review' })}
                          className="px-2.5 py-1.5 bg-[#2B72B8] hover:bg-[#1E5B99] text-white rounded font-medium inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Review</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setReviewModalState({ item, focus: 'comment' })}
                          className="px-2.5 py-1.5 border border-neutral-300 bg-white hover:bg-neutral-50 text-[#222528] rounded font-medium inline-flex items-center gap-1 cursor-pointer"
                        >
                          <MessageSquare className="w-3.5 h-3.5 text-[#4CAF50]" />
                          <span>Comment</span>
                        </button>

                        {item.effectiveStatus === 'PENDING_APPROVAL' && (
                          <>
                            <input
                              type="text"
                              placeholder="Rejection reason (if rejecting)"
                              value={rejectReasonMap[key] || ''}
                              onChange={(e) =>
                                setRejectReasonMap((prev) => ({ ...prev, [key]: e.target.value }))
                              }
                              className="px-2.5 py-1.5 border border-neutral-300 rounded text-xs w-44"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                void handleReview(item.projectId, item.contractorId, item.id, 'APPROVE')
                              }
                              className="px-2.5 py-1.5 bg-[#4CAF50] hover:bg-[#43A047] text-white rounded font-medium inline-flex items-center gap-1 cursor-pointer"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Approve</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void handleReview(item.projectId, item.contractorId, item.id, 'REJECT')
                              }
                              className="px-2.5 py-1.5 bg-[#DC2626] hover:bg-[#B91C1C] text-white rounded font-medium inline-flex items-center gap-1 cursor-pointer"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              <span>Reject</span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })()}

      {/* TAB 1B: ALLOCATE STATUTORY REQUIREMENTS TO CONTRACTOR */}
      {activeTab === 'allocations' && overview && (() => {
        const selectedProj = overview.projects.find((p) => p.id === allocProjectId) || overview.projects[0];
        const availableContractors = overview.users.filter(
          (u) =>
            u.role === 'CONTRACTOR' &&
            (!selectedProj ||
              u.companyId === selectedProj.companyId ||
              selectedProj.assignedContractorIds.includes(u.id) ||
              u.assignedProjectIds.includes(selectedProj.id))
        );
        const allocatedSet = new Set(allocatedIds);
        const q = allocSearch.trim().toLowerCase();
        const filteredTemplates = overview.templates.filter((t) => {
          if (allocSection !== 'ALL' && t.section !== allocSection) return false;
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

        const toggleTemplate = (tplId: string) => {
          setAllocNotice('');
          setAllocatedIds((prev) =>
            prev.includes(tplId) ? prev.filter((id) => id !== tplId) : [...prev, tplId]
          );
        };

        const selectVisible = () => {
          setAllocNotice('');
          const next = new Set(allocatedIds);
          filteredTemplates.forEach((t) => next.add(t.id));
          setAllocatedIds(Array.from(next));
        };

        const clearVisible = () => {
          setAllocNotice('');
          const visibleSet = new Set(filteredTemplates.map((t) => t.id));
          setAllocatedIds((prev) => prev.filter((id) => !visibleSet.has(id)));
        };

        const selectCoreCritical = () => {
          setAllocNotice('');
          setAllocatedIds(overview.templates.filter((t) => t.critical).map((t) => t.id));
        };

        return (
          <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs overflow-hidden">
            <div className="px-4 py-3 border-b border-neutral-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-[#222528] flex items-center gap-2">
                  <ClipboardCheck className="w-4 h-4 text-[#4CAF50]" />
                  <span>Allocate Required Statutory Requirements to Contractor</span>
                </h2>
                <p className="text-[11px] text-neutral-500 mt-0.5">
                  Select only the statutory requirements applicable to the contractor&apos;s scope on this project. Unallocated items will not appear in their SHE File or affect compliance.
                </p>
              </div>
              <button
                type="button"
                disabled={allocSaving || !allocProjectId || !allocContractorId}
                onClick={() => void handleSaveAllocation()}
                className="px-4 py-2 bg-[#4CAF50] hover:bg-[#43A047] text-white rounded text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{allocSaving ? 'Saving...' : `Save Allocation (${allocatedIds.length})`}</span>
              </button>
            </div>

            <div className="p-4 border-b border-neutral-200 bg-[#F9FAFB] space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block font-medium text-neutral-700 mb-1">Project</label>
                  <select
                    value={allocProjectId}
                    onChange={(e) => {
                      const nextPid = e.target.value;
                      setAllocProjectId(nextPid);
                      const proj = overview.projects.find((p) => p.id === nextPid);
                      const nextContractor =
                        overview.users.find(
                          (u) =>
                            u.role === 'CONTRACTOR' &&
                            proj &&
                            u.companyId === proj.companyId &&
                            proj.assignedContractorIds.includes(u.id)
                        ) ||
                        overview.users.find(
                          (u) => u.role === 'CONTRACTOR' && (!proj || u.companyId === proj.companyId)
                        );
                      setAllocContractorId(nextContractor?.id || '');
                    }}
                    className="w-full px-3 py-2 border border-neutral-300 rounded bg-white text-[#222528]"
                  >
                    {overview.projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.code} — {p.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-medium text-neutral-700 mb-1">Contractor</label>
                  <select
                    value={allocContractorId}
                    onChange={(e) => setAllocContractorId(e.target.value)}
                    className="w-full px-3 py-2 border border-neutral-300 rounded bg-white text-[#222528]"
                  >
                    {availableContractors.length === 0 ? (
                      <option value="">No contractors in this company</option>
                    ) : (
                      availableContractors.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.companyName} — {c.name} ({c.email})
                        </option>
                      ))
                    )}
                  </select>
                </div>
              </div>

              {allocNotice && (
                <div className="px-3 py-2 rounded bg-[#E8F5E9] border border-[#A5D6A7] text-xs text-[#1B5E20]">
                  {allocNotice}
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={allocSearch}
                    onChange={(e) => setAllocSearch(e.target.value)}
                    placeholder="Filter statutory items by code, name, or regulation..."
                    className="w-full pl-8 pr-3 py-2 border border-neutral-300 rounded bg-white"
                  />
                </div>
                <select
                  value={allocSection}
                  onChange={(e) => setAllocSection(e.target.value)}
                  className="w-full px-3 py-2 border border-neutral-300 rounded bg-white text-[#222528]"
                >
                  <option value="ALL">All 12 SHE File Sections ({overview.templates.length})</option>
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
                    onClick={selectCoreCritical}
                    className="px-2.5 py-1 rounded border border-neutral-300 bg-white hover:bg-neutral-100 font-medium cursor-pointer"
                  >
                    Core Critical Only
                  </button>
                  <button
                    type="button"
                    onClick={selectVisible}
                    className="px-2.5 py-1 rounded border border-neutral-300 bg-white hover:bg-neutral-100 font-medium cursor-pointer"
                  >
                    Allocate Visible ({filteredTemplates.length})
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
                    onClick={() => {
                      setAllocNotice('');
                      setAllocatedIds(overview.templates.map((t) => t.id));
                    }}
                    className="px-2.5 py-1 rounded border border-neutral-300 bg-white hover:bg-neutral-100 font-medium cursor-pointer"
                  >
                    Allocate All
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAllocNotice('');
                      setAllocatedIds([]);
                    }}
                    className="px-2.5 py-1 rounded border border-red-200 text-red-700 bg-white hover:bg-red-50 font-medium cursor-pointer"
                  >
                    Clear All
                  </button>
                </div>

                <div className="text-neutral-600 tabular-nums">
                  Allocated: <strong className="text-[#222528]">{allocatedIds.length}</strong> /{' '}
                  {overview.templates.length} statutory items
                </div>
              </div>
            </div>

            {allocLoading ? (
              <div className="p-8 text-center text-xs text-neutral-500">
                Loading contractor allocation...
              </div>
            ) : !allocContractorId ? (
              <div className="p-8 text-center text-xs text-neutral-500">
                Create or select a Contractor account for this company first.
              </div>
            ) : (
              <div className="max-h-[480px] overflow-y-auto divide-y divide-neutral-100 text-xs">
                {filteredTemplates.map((tpl) => {
                  const checked = allocatedSet.has(tpl.id);
                  return (
                    <label
                      key={tpl.id}
                      className={`px-4 py-2.5 flex items-start gap-3 cursor-pointer hover:bg-neutral-50 transition-colors ${
                        checked ? 'bg-green-50/35' : ''
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleTemplate(tpl.id)}
                        className="mt-0.5 rounded border-neutral-300 text-[#4CAF50] focus:ring-[#4CAF50]"
                      />
                      <div className="flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-semibold text-[#222528]">{tpl.code}</span>
                          <span className="font-medium text-[#222528]">{tpl.name}</span>
                          {tpl.critical && (
                            <span className="text-[10px] font-semibold text-[#DC2626]">
                              CRITICAL
                            </span>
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
                })}
              </div>
            )}
          </div>
        );
      })()}

      {/* TAB 2: PROJECTS */}
      {activeTab === 'projects' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-4 bg-white rounded-md border border-[#E5E7EB] shadow-xs p-4">
            <h2 className="text-sm font-semibold text-[#222528] mb-3 flex items-center gap-2">
              <FolderPlus className="w-4 h-4 text-[#4CAF50]" />
              <span>Create New Project</span>
            </h2>
            <form onSubmit={handleCreateProject} className="space-y-3 text-xs">
              {user.role === 'MASTER' && (
                <div>
                  <label className="block font-medium text-neutral-700 mb-1">Company</label>
                  <select
                    value={newProjCompanyId}
                    onChange={(e) => setNewProjCompanyId(e.target.value)}
                    className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                  >
                    {overview?.companies.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="block font-medium text-neutral-700 mb-1">Project Name</label>
                <input
                  required
                  type="text"
                  value={newProjName}
                  onChange={(e) => setNewProjName(e.target.value)}
                  placeholder="e.g. Pretoria Logistics Hub"
                  className="w-full px-3 py-2 border border-neutral-300 rounded"
                />
              </div>
              <div>
                <label className="block font-medium text-neutral-700 mb-1">Project Code</label>
                <input
                  required
                  type="text"
                  value={newProjCode}
                  onChange={(e) => setNewProjCode(e.target.value)}
                  placeholder="e.g. APX-PTA-03"
                  className="w-full px-3 py-2 border border-neutral-300 rounded font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-neutral-700 mb-1">Site Location</label>
                <input
                  type="text"
                  value={newProjLoc}
                  onChange={(e) => setNewProjLoc(e.target.value)}
                  placeholder="e.g. Tshwane, Gauteng"
                  className="w-full px-3 py-2 border border-neutral-300 rounded"
                />
              </div>
              <button
                type="submit"
                className="w-full py-2 bg-[#4CAF50] hover:bg-[#43A047] text-white rounded font-medium cursor-pointer"
              >
                Create Project
              </button>
            </form>
          </div>

          <div className="lg:col-span-8 bg-white rounded-md border border-[#E5E7EB] shadow-xs overflow-hidden">
            <div className="px-4 py-3 border-b border-neutral-200 text-sm font-semibold text-[#222528]">
              Projects &amp; License To Operate Status
            </div>
            {!overview?.projects.length ? (
              <div className="p-8 text-center text-xs text-neutral-500">
                No projects found. Create a project on the left.
              </div>
            ) : (
              <div className="divide-y divide-neutral-100 text-xs">
                {overview.projects.map((p) => {
                  const isInactive = p.status === 'INACTIVE';
                  const isConfirmingDelete = confirmDeleteProjectId === p.id;
                  return (
                    <div
                      key={p.id}
                      className={`p-4 flex flex-wrap items-center justify-between gap-3 ${
                        isInactive ? 'bg-neutral-50/80 opacity-80' : ''
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-[#222528]">
                            {p.code} — {p.name}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                              isInactive
                                ? 'bg-neutral-200 text-neutral-700'
                                : 'bg-green-100 text-green-800'
                            }`}
                          >
                            {isInactive ? 'DEACTIVATED' : p.status}
                          </span>
                        </div>
                        <div className="text-neutral-500 mt-0.5">
                          {p.location} · Client: {p.clientName}
                        </div>
                        <div className="text-[11px] text-neutral-500 mt-1 tabular-nums">
                          <span
                            className={`font-semibold ${
                              p.licenseToOperate === 'APPROVED' ? 'text-green-700' : 'text-red-700'
                            }`}
                          >
                            LTO: {p.licenseToOperate}
                          </span>
                          {' · '}
                          Compliance: {p.compliancePercent.toFixed(1)}% · Pending: {p.pendingApprovalCount} · Contractors:{' '}
                          {p.assignedContractorIds.length}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setAllocProjectId(p.id);
                            const matching =
                              overview.users.find(
                                (u) =>
                                  u.role === 'CONTRACTOR' &&
                                  u.companyId === p.companyId &&
                                  p.assignedContractorIds.includes(u.id)
                              ) ||
                              overview.users.find(
                                (u) => u.role === 'CONTRACTOR' && u.companyId === p.companyId
                              );
                            setAllocContractorId(matching?.id || '');
                            setActiveTab('allocations');
                          }}
                          className="px-2.5 py-1.5 rounded bg-[#2B72B8] hover:bg-[#1E5B99] text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                        >
                          <ClipboardCheck className="w-3.5 h-3.5" />
                          <span>Allocate Requirements</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleToggleProjectStatus(p)}
                          className={`px-2.5 py-1.5 rounded border text-xs font-medium inline-flex items-center gap-1 cursor-pointer transition-colors ${
                            isInactive
                              ? 'border-green-300 text-green-700 bg-green-50 hover:bg-green-100'
                              : 'border-amber-300 text-amber-800 bg-amber-50 hover:bg-amber-100'
                          }`}
                        >
                          {isInactive ? (
                            <>
                              <Power className="w-3.5 h-3.5" />
                              <span>Activate</span>
                            </>
                          ) : (
                            <>
                              <Ban className="w-3.5 h-3.5" />
                              <span>Deactivate</span>
                            </>
                          )}
                        </button>

                        {isConfirmingDelete ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleDeleteProject(p.id)}
                              className="px-2.5 py-1.5 rounded bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-medium cursor-pointer"
                            >
                              Confirm Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteProjectId(null)}
                              className="px-2 py-1.5 rounded border border-neutral-300 bg-white hover:bg-neutral-100 text-neutral-700 text-xs cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteProjectId(p.id)}
                            className="px-2.5 py-1.5 rounded border border-red-200 text-red-600 hover:bg-red-50 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                            title="Delete unwanted project"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Delete</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: USERS & CONTRACTORS */}
      {activeTab === 'users' && (() => {
        const normalizedTypedEmail = newUserEmail.trim().toLowerCase();
        const matchedExistingContractor = normalizedTypedEmail
          ? overview?.users.find(
              (u) => u.role === 'CONTRACTOR' && u.email.toLowerCase() === normalizedTypedEmail
            )
          : undefined;
        const formAssignableProjects = (overview?.projects || []).filter(
          (p) => user.role !== 'MASTER' || p.companyId === newUserCompanyId
        );
        const toggleFormProject = (pid: string) => {
          setNewUserProjectIds((prev) =>
            prev.includes(pid) ? prev.filter((id) => id !== pid) : [...prev, pid]
          );
        };

        return (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-4 bg-white rounded-md border border-[#E5E7EB] shadow-xs p-4">
              <h2 className="text-sm font-semibold text-[#222528] mb-1 flex items-center gap-2">
                <UserPlus className="w-4 h-4 text-[#4CAF50]" />
                <span>
                  {user.role === 'MASTER'
                    ? 'Register Admin / Grant Contractor Access'
                    : 'Register / Grant Contractor Email Access'}
                </span>
              </h2>
              <p className="text-[11px] text-neutral-500 mb-3">
                Enter a new contractor email or an already-registered contractor email to grant access to one or more projects/sites.
              </p>
              {userNotice && (
                <div className="mb-3 px-3 py-2 rounded bg-[#E8F5E9] border border-[#A5D6A7] text-[11px] text-[#1B5E20] break-words">
                  {userNotice}
                </div>
              )}
              <form onSubmit={handleCreateUser} className="space-y-3 text-xs">
                <div>
                  <label className="block font-medium text-neutral-700 mb-1">
                    Contractor Login Email
                  </label>
                  <input
                    required
                    type="email"
                    value={newUserEmail}
                    onChange={(e) => setNewUserEmail(e.target.value)}
                    placeholder="contractor@subcontractor.co.za"
                    className="w-full px-3 py-2 border border-neutral-300 rounded"
                  />
                  {matchedExistingContractor && (
                    <div className="mt-1.5 px-2.5 py-1.5 rounded bg-blue-50 border border-blue-200 text-[11px] text-blue-900">
                      Existing contractor found (<strong>{matchedExistingContractor.name}</strong>). Check the projects/sites below to grant them additional access without changing their password.
                    </div>
                  )}
                </div>

                {!matchedExistingContractor && (
                  <div>
                    <label className="block font-medium text-neutral-700 mb-1">
                      Full Name <span className="text-neutral-400 font-normal">(for new emails)</span>
                    </label>
                    <input
                      required={!matchedExistingContractor}
                      type="text"
                      value={newUserName}
                      onChange={(e) => setNewUserName(e.target.value)}
                      placeholder="e.g. Sipho Ndlovu"
                      className="w-full px-3 py-2 border border-neutral-300 rounded"
                    />
                  </div>
                )}

                {!matchedExistingContractor && (user.role !== 'MASTER' || newUserRole === 'CONTRACTOR') && (
                  <div>
                    <label className="block font-medium text-neutral-700 mb-1">
                      Contractor Company / Subcontractor
                    </label>
                    <input
                      type="text"
                      value={newUserContractorCompany}
                      onChange={(e) => setNewUserContractorCompany(e.target.value)}
                      placeholder="e.g. Spark Electrical (Pty) Ltd"
                      className="w-full px-3 py-2 border border-neutral-300 rounded"
                    />
                  </div>
                )}

                {!matchedExistingContractor && (
                  <div>
                    <label className="block font-medium text-neutral-700 mb-1">
                      Strong Password (new accounts only: 8+ chars, A-Z, a-z, 0-9, symbol)
                    </label>
                    <input
                      required={!matchedExistingContractor}
                      minLength={8}
                      type="text"
                      value={newUserPassword}
                      onChange={(e) => setNewUserPassword(e.target.value)}
                      className="w-full px-3 py-2 border border-neutral-300 rounded font-mono"
                    />
                  </div>
                )}

                {user.role === 'MASTER' && (
                  <>
                    <div>
                      <label className="block font-medium text-neutral-700 mb-1">Role</label>
                      <select
                        value={newUserRole}
                        onChange={(e) => setNewUserRole(e.target.value as UserRole)}
                        className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                      >
                        <option value="CONTRACTOR">CONTRACTOR (Site User)</option>
                        <option value="ADMIN">ADMIN (Company SHE Manager)</option>
                        <option value="MASTER">MASTER (System Owner)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block font-medium text-neutral-700 mb-1">Company</label>
                      <select
                        value={newUserCompanyId}
                        onChange={(e) => {
                          const cid = e.target.value;
                          setNewUserCompanyId(cid);
                          setNewUserProjectIds([]);
                        }}
                        className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                      >
                        {overview?.companies.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </>
                )}

                {(user.role !== 'MASTER' || newUserRole === 'CONTRACTOR') && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="block font-medium text-neutral-700">
                        Grant Access to Projects / Sites ({newUserProjectIds.length} selected)
                      </label>
                      {formAssignableProjects.length > 0 && (
                        <div className="flex items-center gap-2 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setNewUserProjectIds(formAssignableProjects.map((p) => p.id))}
                            className="text-[#2E7D32] hover:underline font-medium cursor-pointer"
                          >
                            Select All
                          </button>
                          <button
                            type="button"
                            onClick={() => setNewUserProjectIds([])}
                            className="text-neutral-500 hover:underline cursor-pointer"
                          >
                            Clear
                          </button>
                        </div>
                      )}
                    </div>
                    <div className="max-h-44 overflow-y-auto border border-neutral-300 rounded bg-neutral-50/70 divide-y divide-neutral-200">
                      {formAssignableProjects.length === 0 ? (
                        <div className="p-2.5 text-[11px] text-neutral-500">
                          No projects created yet.
                        </div>
                      ) : (
                        formAssignableProjects.map((p) => {
                          const checked = newUserProjectIds.includes(p.id);
                          return (
                            <label
                              key={p.id}
                              className={`flex items-start gap-2 px-2.5 py-2 cursor-pointer hover:bg-white ${
                                checked ? 'bg-green-50/70' : ''
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleFormProject(p.id)}
                                className="mt-0.5 rounded border-neutral-300 text-[#4CAF50] focus:ring-[#4CAF50]"
                              />
                              <span className="min-w-0">
                                <span className="font-semibold text-[#222528] block truncate">
                                  {p.code} — {p.name}
                                </span>
                                <span className="text-[10px] text-neutral-500 block truncate">
                                  {p.location}
                                </span>
                              </span>
                            </label>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  className="w-full py-2 bg-[#4CAF50] hover:bg-[#43A047] text-white rounded font-medium cursor-pointer"
                >
                  {matchedExistingContractor
                    ? `Grant Access to Selected Sites (${newUserProjectIds.length})`
                    : 'Register Email & Grant Site Access'}
                </button>
              </form>
            </div>

            <div className="lg:col-span-8 bg-white rounded-md border border-[#E5E7EB] shadow-xs overflow-hidden">
              <div className="px-4 py-3 border-b border-neutral-200 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold text-[#222528]">Registered Accounts</div>
                  <p className="text-[11px] text-neutral-500">
                    Paid registered accounts remain permanently on the system until deleted by the Master Owner. One contractor email can be granted access to multiple projects/sites.
                  </p>
                </div>
              </div>
              <div className="divide-y divide-neutral-100 text-xs">
                {overview?.users.map((u) => {
                  const canManageAccount =
                    u.id !== user.id &&
                    (user.role === 'MASTER' ||
                      (user.role === 'ADMIN' && u.role === 'CONTRACTOR' && u.companyId === user.companyId));
                  const canDeleteAccount = user.role === 'MASTER' && u.id !== user.id;
                  const isConfirming = confirmDeleteUserId === u.id;
                  const isEditingProjects = editingProjectsUserId === u.id;
                  const visibleAssignedProjects = overview.projects.filter(
                    (p) =>
                      u.assignedProjectIds.includes(p.id) ||
                      p.assignedContractorIds.includes(u.id)
                  );
                  const hiddenExternalSitesCount = Math.max(
                    0,
                    u.assignedProjectIds.length - visibleAssignedProjects.length
                  );
                  const editableProjectsList =
                    user.role === 'MASTER'
                      ? overview.projects
                      : overview.projects.filter((p) => p.companyId === user.companyId);

                  return (
                    <div key={u.id} className="p-3.5 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="font-semibold text-[#222528] flex flex-wrap items-center gap-1.5">
                            <span>
                              {u.name} · <span className="text-[#4CAF50]">{u.role}</span>
                            </span>
                            {u.permanentResidence && (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-semibold">
                                Permanent Residence
                              </span>
                            )}
                            {u.autoSuspendedForNonPayment && (
                              <span className="px-1.5 py-0.5 rounded bg-red-50 border border-red-200 text-red-700 text-[10px] font-semibold">
                                Auto-Suspended (Non-Payment)
                              </span>
                            )}
                          </div>
                          <div className="text-neutral-500">
                            {u.email} · {u.companyName}
                          </div>
                          {u.role === 'CONTRACTOR' && (
                            <div className="mt-1 text-[11px] text-neutral-600">
                              <span className="font-semibold text-[#222528]">
                                Assigned Sites ({visibleAssignedProjects.length}):
                              </span>{' '}
                              {visibleAssignedProjects.length > 0 ? (
                                <span>
                                  {visibleAssignedProjects
                                    .map((p) => `${p.code} — ${p.name}`)
                                    .join(', ')}
                                  {hiddenExternalSitesCount > 0
                                    ? ` (+${hiddenExternalSitesCount} external company site${hiddenExternalSitesCount > 1 ? 's' : ''})`
                                    : ''}
                                </span>
                              ) : (
                                <span className="text-amber-700">No projects assigned yet</span>
                              )}
                            </div>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {u.role === 'CONTRACTOR' && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleOpenEditProjects(u)}
                                className="px-2.5 py-1 rounded border border-[#4CAF50] text-[#2E7D32] hover:bg-green-50 font-medium inline-flex items-center gap-1 cursor-pointer"
                              >
                                <FolderKanban className="w-3 h-3" />
                                <span>
                                  {isEditingProjects
                                    ? 'Close Sites'
                                    : `Manage Sites (${visibleAssignedProjects.length})`}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  const proj =
                                    overview.projects.find(
                                      (p) =>
                                        u.assignedProjectIds.includes(p.id) ||
                                        p.assignedContractorIds.includes(u.id)
                                    ) ||
                                    overview.projects.find((p) => p.companyId === u.companyId) ||
                                    overview.projects[0];
                                  if (proj) setAllocProjectId(proj.id);
                                  setAllocContractorId(u.id);
                                  setActiveTab('allocations');
                                }}
                                className="px-2.5 py-1 rounded bg-[#2B72B8] hover:bg-[#1E5B99] text-white font-medium inline-flex items-center gap-1 cursor-pointer"
                              >
                                <ClipboardCheck className="w-3 h-3" />
                                <span>Allocate Requirements</span>
                              </button>
                            </>
                          )}
                          <span
                            className={`px-2 py-0.5 rounded font-semibold ${
                              u.status === 'ACTIVE'
                                ? 'bg-green-100 text-green-800'
                                : 'bg-red-100 text-red-800'
                            }`}
                          >
                            {u.status}
                          </span>
                          {canManageAccount && (
                            <button
                              type="button"
                              onClick={() => void handleToggleUserStatus(u)}
                              className="px-2.5 py-1 rounded border border-neutral-300 hover:bg-neutral-100 cursor-pointer inline-flex items-center gap-1"
                            >
                              {u.status === 'ACTIVE' ? (
                                <>
                                  <Ban className="w-3 h-3 text-red-600" />
                                  <span>Suspend</span>
                                </>
                              ) : (
                                <>
                                  <Power className="w-3 h-3 text-green-600" />
                                  <span>Activate</span>
                                </>
                              )}
                            </button>
                          )}
                          {canDeleteAccount &&
                            (isConfirming ? (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteUser(u.id)}
                                  className="px-2.5 py-1 rounded bg-[#DC2626] hover:bg-[#B91C1C] text-white font-medium cursor-pointer"
                                >
                                  Confirm Delete
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteUserId(null)}
                                  className="px-2 py-1 rounded border border-neutral-300 bg-white hover:bg-neutral-100 text-neutral-700 cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteUserId(u.id)}
                                className="px-2.5 py-1 rounded border border-red-200 text-red-600 hover:bg-red-50 font-medium inline-flex items-center gap-1 cursor-pointer"
                                title="Master Owner only: permanently delete registered account"
                              >
                                <Trash2 className="w-3 h-3" />
                                <span>Delete</span>
                              </button>
                            ))}
                        </div>
                      </div>

                      {isEditingProjects && (
                        <div className="p-3 rounded-md bg-neutral-50 border border-neutral-200 space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="font-semibold text-[#222528]">
                              Projects / Sites Accessible by {u.email}
                            </div>
                            <div className="flex items-center gap-2 text-[11px]">
                              <button
                                type="button"
                                onClick={() =>
                                  setEditingProjectIds(editableProjectsList.map((p) => p.id))
                                }
                                className="text-[#2E7D32] hover:underline font-medium cursor-pointer"
                              >
                                Select All
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingProjectIds([])}
                                className="text-neutral-500 hover:underline cursor-pointer"
                              >
                                Clear All
                              </button>
                            </div>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto">
                            {editableProjectsList.map((p) => {
                              const checked = editingProjectIds.includes(p.id);
                              return (
                                <label
                                  key={p.id}
                                  className={`flex items-start gap-2 p-2 rounded border cursor-pointer ${
                                    checked
                                      ? 'border-[#4CAF50] bg-green-50/70'
                                      : 'border-neutral-200 bg-white hover:border-neutral-300'
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() =>
                                      setEditingProjectIds((prev) =>
                                        prev.includes(p.id)
                                          ? prev.filter((id) => id !== p.id)
                                          : [...prev, p.id]
                                      )
                                    }
                                    className="mt-0.5 rounded border-neutral-300 text-[#4CAF50] focus:ring-[#4CAF50]"
                                  />
                                  <span className="min-w-0">
                                    <span className="font-semibold text-[#222528] block truncate">
                                      {p.code} — {p.name}
                                    </span>
                                    <span className="text-[10px] text-neutral-500 block truncate">
                                      {p.location}
                                    </span>
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                          <div className="flex items-center justify-end gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => setEditingProjectsUserId(null)}
                              className="px-3 py-1.5 rounded border border-neutral-300 bg-white text-neutral-700 cursor-pointer"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={savingUserProjects}
                              onClick={() => void handleSaveUserProjects(u)}
                              className="px-3.5 py-1.5 rounded bg-[#4CAF50] hover:bg-[#43A047] text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                            >
                              <Save className="w-3.5 h-3.5" />
                              <span>
                                {savingUserProjects
                                  ? 'Saving...'
                                  : `Save Site Access (${editingProjectIds.length})`}
                              </span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        );
      })()}

      {/* TAB 4: INSIDE PORTAL COMPANY REGISTRATION (MASTER & ADMIN) */}
      {activeTab === 'companies' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 bg-white rounded-md border border-[#E5E7EB] shadow-xs p-4">
            <h2 className="text-sm font-semibold text-[#222528] mb-1 flex items-center gap-2">
              <Building2 className="w-4 h-4 text-[#4CAF50]" />
              <span>Register New Company (Inside Portal)</span>
            </h2>
            <p className="text-[11px] text-neutral-500 mb-3">
              Onboard a company inside the app with its Admin email, monthly site package, and optional 14-day free trial.
            </p>
            {compNotice && (
              <div className="mb-3 px-3 py-2 rounded bg-[#E8F5E9] border border-[#A5D6A7] text-[11px] text-[#1B5E20] break-words">
                {compNotice}
              </div>
            )}
            <form onSubmit={handleCreateCompany} className="space-y-2.5 text-xs">
              <div>
                <label className="block font-medium text-neutral-700 mb-1">Company Legal Name</label>
                <input
                  required
                  type="text"
                  value={newCompName}
                  onChange={(e) => setNewCompName(e.target.value)}
                  placeholder="e.g. BuildSafe Civil (Pty) Ltd"
                  className="w-full px-3 py-2 border border-neutral-300 rounded"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-medium text-neutral-700 mb-1">CIPC Reg Number</label>
                  <input
                    type="text"
                    value={newCompReg}
                    onChange={(e) => setNewCompReg(e.target.value)}
                    placeholder="2026/123456/07"
                    className="w-full px-3 py-2 border border-neutral-300 rounded"
                  />
                </div>
                <div>
                  <label className="block font-medium text-neutral-700 mb-1">Industry</label>
                  <input
                    type="text"
                    value={newCompInd}
                    onChange={(e) => setNewCompInd(e.target.value)}
                    className="w-full px-3 py-2 border border-neutral-300 rounded"
                  />
                </div>
              </div>

              <div className="pt-2 border-t border-neutral-100 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-medium text-neutral-700 mb-1">
                    Company Admin Name
                  </label>
                  <input
                    required
                    type="text"
                    value={newCompAdminName}
                    onChange={(e) => setNewCompAdminName(e.target.value)}
                    placeholder="e.g. John Nkosi"
                    className="w-full px-3 py-2 border border-neutral-300 rounded"
                  />
                </div>
                <div>
                  <label className="block font-medium text-neutral-700 mb-1">
                    Company Admin Email
                  </label>
                  <input
                    required
                    type="email"
                    value={newCompAdminEmail}
                    onChange={(e) => setNewCompAdminEmail(e.target.value)}
                    placeholder="admin@company.co.za"
                    className="w-full px-3 py-2 border border-neutral-300 rounded"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-medium text-neutral-700 mb-1">
                    Strong Password (8+ chars, A-Z, a-z, 0-9, symbol)
                  </label>
                  <input
                    required
                    minLength={8}
                    type="text"
                    value={newCompAdminPassword}
                    onChange={(e) => setNewCompAdminPassword(e.target.value)}
                    className="w-full px-3 py-2 border border-neutral-300 rounded font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-neutral-700 mb-1">
                    Monthly Package
                  </label>
                  <select
                    value={newCompPlanId}
                    onChange={(e) => setNewCompPlanId(e.target.value as SubscriptionPlanId)}
                    className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                  >
                    {(overview?.plans || []).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} · {p.siteRangeLabel} ({p.currency}
                        {p.monthlyPrice.toLocaleString()}/mo)
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <label className="flex items-start gap-2.5 p-2.5 rounded border border-green-200 bg-green-50/70 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newCompFreeTrial}
                  onChange={(e) => setNewCompFreeTrial(e.target.checked)}
                  className="mt-0.5 rounded border-neutral-300 text-[#4CAF50] focus:ring-[#4CAF50]"
                />
                <span>
                  <strong className="text-[#1B5E20] block">
                    Start with Free 14-Day Trial
                  </strong>
                  <span className="text-[11px] text-neutral-600">
                    Full access for 14 days at R0 before monthly billing begins.
                  </span>
                </span>
              </label>

              <button
                type="submit"
                className="w-full py-2.5 bg-[#4CAF50] hover:bg-[#43A047] text-white rounded font-semibold cursor-pointer"
              >
                {newCompFreeTrial
                  ? 'Register Company & Start 14-Day Free Trial'
                  : 'Register Company & Activate Package'}
              </button>
            </form>
          </div>

          <div className="lg:col-span-7 bg-white rounded-md border border-[#E5E7EB] shadow-xs overflow-hidden">
            <div className="px-4 py-3 border-b border-neutral-200 text-sm font-semibold text-[#222528]">
              Registered Companies &amp; Package Status
            </div>
            <div className="divide-y divide-neutral-100 text-xs">
              {overview?.companies.map((c) => {
                const isTrial = c.billingStatus === 'TRIAL';
                const livePlan = overview?.plans?.find((p) => p.id === (c.subscriptionPlan || 'BASIC'));
                const planLabel = livePlan
                  ? `${livePlan.name} (${livePlan.siteRangeLabel} · ${livePlan.currency}${livePlan.monthlyPrice.toLocaleString()}/mo)`
                  : `Subscription (${c.subscriptionPlan || 'BASIC'})`;
                return (
                  <div key={c.id} className="p-3.5 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="font-semibold text-[#222528] flex flex-wrap items-center gap-2">
                        <span>{c.name}</span>
                        {isTrial && (
                          <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-800 text-[10px] font-bold">
                            FREE 14-DAY TRIAL{c.trialEndsAt ? ` · Ends ${c.trialEndsAt}` : ''}
                          </span>
                        )}
                      </div>
                      <div className="text-neutral-500 mt-0.5">
                        Reg: {c.registrationNumber} · {c.industry}
                      </div>
                      <div className="text-[11px] text-[#2E7D32] font-medium mt-0.5 tabular-nums">
                        {planLabel}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-2 py-0.5 rounded font-semibold ${
                          c.status === 'ACTIVE'
                            ? 'bg-green-100 text-green-800'
                            : 'bg-red-100 text-red-800'
                        }`}
                      >
                        {c.status}
                      </span>
                      {user.role === 'MASTER' && c.id !== 'comp-master' && (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleToggleCompany(c)}
                            className="px-2.5 py-1 rounded border border-neutral-300 hover:bg-neutral-100 cursor-pointer"
                          >
                            {c.status === 'ACTIVE' ? 'Suspend' : 'Activate'}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteCompany(c.id)}
                            className="p-1.5 rounded border border-red-200 text-red-600 hover:bg-red-50 cursor-pointer"
                            title="Delete Company"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: MASTER ONLY - SHE TEMPLATE MANAGER */}
      {activeTab === 'templates' && user.role === 'MASTER' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-4 bg-white rounded-md border border-[#E5E7EB] shadow-xs p-4">
            <h2 className="text-sm font-semibold text-[#222528] mb-3 flex items-center gap-2">
              <FilePlus2 className="w-4 h-4 text-[#4CAF50]" />
              <span>Add SHE File Requirement</span>
            </h2>
            <form onSubmit={handleAddTemplate} className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-neutral-700 mb-1">Code</label>
                <input
                  required
                  type="text"
                  value={tplCode}
                  onChange={(e) => setTplCode(e.target.value)}
                  placeholder="e.g. LEG-11"
                  className="w-full px-3 py-2 border border-neutral-300 rounded font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-neutral-700 mb-1">Requirement Name</label>
                <input
                  required
                  type="text"
                  value={tplName}
                  onChange={(e) => setTplName(e.target.value)}
                  className="w-full px-3 py-2 border border-neutral-300 rounded"
                />
              </div>
              <div>
                <label className="block font-medium text-neutral-700 mb-1">Regulation Reference</label>
                <input
                  required
                  type="text"
                  value={tplRef}
                  onChange={(e) => setTplRef(e.target.value)}
                  placeholder="e.g. CR 7(1)(d)"
                  className="w-full px-3 py-2 border border-neutral-300 rounded"
                />
              </div>
              <div>
                <label className="block font-medium text-neutral-700 mb-1">Section</label>
                <select
                  value={tplSection}
                  onChange={(e) => setTplSection(e.target.value)}
                  className="w-full px-3 py-2 border border-neutral-300 rounded bg-white"
                >
                  {SHE_SECTIONS.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={tplCritical}
                  onChange={(e) => setTplCritical(e.target.checked)}
                />
                <span>Critical Gate Item (blocks License To Operate)</span>
              </label>
              <button
                type="submit"
                className="w-full py-2 bg-[#4CAF50] hover:bg-[#43A047] text-white rounded font-medium cursor-pointer"
              >
                Add to Master Template
              </button>
            </form>
          </div>

          <div className="lg:col-span-8 bg-white rounded-md border border-[#E5E7EB] shadow-xs overflow-hidden">
            <div className="px-4 py-3 border-b border-neutral-200 text-sm font-semibold text-[#222528]">
              Master SHE File Requirements ({overview?.templates.length || 0} Active)
            </div>
            <div className="max-h-96 overflow-y-auto divide-y divide-neutral-100 text-xs">
              {overview?.templates.map((t) => (
                <div key={t.id} className="p-3 flex items-center justify-between gap-2">
                  <div>
                    <span className="font-mono font-semibold">{t.code}</span> — {t.name}
                    <div className="text-[11px] text-neutral-500">
                      {t.section} · {t.regulationRef}
                    </div>
                  </div>
                  {t.critical && (
                    <span className="text-[11px] font-semibold text-red-700 shrink-0">CRITICAL</span>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB 6: MASTER ONLY - SYSTEM SETTINGS */}
      {activeTab === 'settings' && user.role === 'MASTER' && overview?.settings && (
        <div className="bg-white rounded-md border border-[#E5E7EB] shadow-xs p-5 max-w-xl space-y-4 text-xs">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#222528]">
            <Settings className="w-4 h-4 text-[#4CAF50]" />
            <span>Global Compliance &amp; Auto-Expiry Settings</span>
          </div>
          <label className="flex items-center justify-between p-3 rounded border border-neutral-200 cursor-pointer">
            <span>Auto-flip expired documents to EXPIRED status</span>
            <input
              type="checkbox"
              checked={overview.settings.autoExpiryEnabled}
              onChange={(e) =>
                void handleSaveSettings({
                  ...overview.settings,
                  autoExpiryEnabled: e.target.checked,
                })
              }
            />
          </label>
          <label className="flex items-center justify-between p-3 rounded border border-neutral-200 cursor-pointer">
            <span>Require Company Admin approval for Contractor uploads</span>
            <input
              type="checkbox"
              checked={overview.settings.requireAdminApprovalForContractors}
              onChange={(e) =>
                void handleSaveSettings({
                  ...overview.settings,
                  requireAdminApprovalForContractors: e.target.checked,
                })
              }
            />
          </label>
          <div className="p-3 rounded border border-neutral-200 flex items-center justify-between">
            <span>Document expiry alert window (days before expiry)</span>
            <input
              type="number"
              min={7}
              max={90}
              value={overview.settings.expiryWarningDays}
              onChange={(e) =>
                void handleSaveSettings({
                  ...overview.settings,
                  expiryWarningDays: Number(e.target.value),
                })
              }
              className="w-20 px-2 py-1 border border-neutral-300 rounded text-right tabular-nums"
            />
          </div>
        </div>
      )}
      {reviewModalState && (
        <DocumentReviewModal
          item={reviewModalState.item}
          user={user}
          initialFocus={reviewModalState.focus}
          onClose={() => setReviewModalState(null)}
          onUpdated={async () => {
            await loadOverview();
            onDataChanged();
          }}
        />
      )}
    </div>
  );
};

function TabBtn({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`px-3.5 py-2 rounded text-xs font-medium cursor-pointer transition-colors ${
        active
          ? 'bg-[#222528] text-white'
          : 'bg-white border border-neutral-300 text-neutral-700 hover:bg-neutral-50'
      }`}
    >
      {label}
    </button>
  );
}
