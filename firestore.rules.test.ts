// Payload-First Security Rules Verification Spec for THOR_ISO ESH Compliance
// Validates the 12 Dirty Dozen adversarial cases against firestore.rules expectations.

export interface DirtyDozenCase {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  payload?: Record<string, unknown>;
  expectedResult: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Privilege escalation on user profile create',
    operation: 'create',
    path: '/users/attacker_uid',
    payload: {
      uid: 'attacker_uid',
      displayName: 'Rogue Contractor',
      role: 'MASTER',
      companyId: 'comp-apex',
      status: 'ACTIVE',
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Ghost field injection on SafetyActivityLog create',
    operation: 'create',
    path: '/projects/proj-3/activities/act_ghost',
    payload: {
      id: 'act_ghost',
      projectId: 'proj-3',
      type: 'OBSERVATION',
      isVerifiedOverride: true,
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Client timestamp forgery instead of serverTimestamp',
    operation: 'create',
    path: '/projects/proj-3/workHours/wh_forged',
    payload: {
      id: 'wh_forged',
      projectId: 'proj-3',
      submittedAt: '2026-12-07',
      submittedTime: '14:30',
      createdAt: '2020-01-01T00:00:00Z',
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Author UID spoofing on WorkHoursLog',
    operation: 'create',
    path: '/projects/proj-3/workHours/wh_spoof',
    payload: {
      id: 'wh_spoof',
      projectId: 'proj-3',
      authorId: 'victim_uid',
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Orphaned subcollection write under missing parent project',
    operation: 'create',
    path: '/projects/missing_proj/activities/act_orphan',
    payload: {
      id: 'act_orphan',
      projectId: 'missing_proj',
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Unverified admin email spoof attack',
    operation: 'create',
    path: '/companies/comp_evil',
    payload: {
      id: 'comp_evil',
      name: 'Evil Corp',
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Oversized document ID poisoning (>128 chars)',
    operation: 'create',
    path: `/projects/proj-3/incidents/${'a'.repeat(200)}`,
    payload: { id: 'a'.repeat(200) },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'PII blanket read on private user subcollection',
    operation: 'get',
    path: '/users/victim_uid/private/info',
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Unbounded templateIds array on SheAllocation',
    operation: 'create',
    path: '/projects/proj-3/allocations/alloc_overflow',
    payload: {
      id: 'alloc_overflow',
      templateIds: Array.from({ length: 301 }, (_, i) => `she-${i}`),
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Terminal state reopening on CLOSED incident by non-admin',
    operation: 'update',
    path: '/projects/proj-3/incidents/inc_closed',
    payload: { status: 'OPEN' },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Value poisoning oversized string on CAPA update',
    operation: 'update',
    path: '/projects/proj-3/capas/capa_1',
    payload: { title: 'X'.repeat(5000) },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Blanket collection list scraping on /managedAccounts',
    operation: 'list',
    path: '/managedAccounts',
    expectedResult: 'PERMISSION_DENIED',
  },
];
