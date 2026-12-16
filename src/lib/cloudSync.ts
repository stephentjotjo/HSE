import type { User as FirebaseUser } from 'firebase/auth';
import {
  collection,
  collectionGroup,
  doc,
  documentId,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  updateDoc,
  where,
  type CollectionReference,
  type DocumentData,
  type Query,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
} from 'firebase/firestore';
import { apiFetch } from './api';
import { db, handleFirestoreError, OperationType } from './firebase';
import type {
  AnnouncementAlert,
  CapaRecord,
  Company,
  IncidentRecord,
  Project,
  SafetyActivityLog,
  SheComplianceRecord,
  TaskItem,
  UserAccount,
  WorkHoursLog,
} from '../types/she';

export interface CloudWorkspaceSnapshot {
  companies: Company[];
  projects: Project[];
  users: UserAccount[];
  sheAllocations: Record<string, string[]>;
  sheRecords: SheComplianceRecord[];
  incidents: IncidentRecord[];
  capas: CapaRecord[];
  workHoursLogs: WorkHoursLog[];
  activities: SafetyActivityLog[];
  tasks: TaskItem[];
  announcements: AnnouncementAlert[];
}

export interface CloudSyncResult {
  syncedAt: string;
  pushedCount: number;
  restoredCount: number;
  cloudRecordCount: number;
}

const SYNC_HASH_STORAGE_KEY = 'thor_iso_cloud_hashes_v1';
const LAST_CLOUD_EMAIL_KEY = 'thor_iso_cloud_email_v1';
const CLOUD_PAGE_SIZE = 200;
const CLOUD_MAX_DOCS_PER_COLLECTION = 2500;

async function fetchCollectionDocsPaged(
  colRef: CollectionReference<DocumentData>,
  maxDocs = CLOUD_MAX_DOCS_PER_COLLECTION
): Promise<QueryDocumentSnapshot<DocumentData>[]> {
  const collected: QueryDocumentSnapshot<DocumentData>[] = [];
  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;

  while (collected.length < maxDocs) {
    const batchLimit = Math.min(CLOUD_PAGE_SIZE, maxDocs - collected.length);
    const q: Query<DocumentData> = cursor
      ? query(colRef, orderBy(documentId()), startAfter(cursor), limit(batchLimit))
      : query(colRef, orderBy(documentId()), limit(batchLimit));
    const snap: QuerySnapshot<DocumentData> = await getDocs(q);
    if (snap.empty) break;
    collected.push(...snap.docs);
    if (snap.docs.length < batchLimit) break;
    cursor = snap.docs[snap.docs.length - 1];
  }

  return collected;
}

function sanitizeId(raw: string, fallback = 'item'): string {
  const cleaned = String(raw || '')
    .replace(/[^a-zA-Z0-9_\-]/g, '_')
    .slice(0, 128);
  return cleaned.length > 0 ? cleaned : fallback;
}

function clampStr(raw: string | null | undefined, max: number, fallback = ''): string {
  const s = String(raw ?? fallback).trim();
  return s.slice(0, max);
}

function normalizeDate(raw: string | null | undefined, fallback = '2026-12-07'): string {
  const val = String(raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(val)) return val;
  const prefix = val.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(prefix)) return prefix;
  return fallback;
}

function normalizeTime(raw: string | null | undefined, fallback = '00:00'): string {
  const val = String(raw || '').trim();
  if (/^\d{2}:\d{2}$/.test(val)) return val;
  return fallback;
}

function loadHashCache(): Record<string, string> {
  try {
    const raw = localStorage.getItem(SYNC_HASH_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function saveHashCache(cache: Record<string, string>) {
  try {
    localStorage.setItem(SYNC_HASH_STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // ignore storage quota
  }
}

function computeDigest(obj: unknown): string {
  return JSON.stringify(obj);
}

async function upsertDocIfChanged(
  pathParts: [string, ...string[]],
  payload: Record<string, unknown>,
  updatableFields: string[],
  hashCache: Record<string, string>,
  isAdminMode: boolean
): Promise<boolean> {
  const docPath = pathParts.join('/');
  const digest = computeDigest(payload);
  if (hashCache[docPath] === digest) {
    return false;
  }

  const ref = doc(db, ...pathParts);
  let snap;
  try {
    snap = await getDoc(ref);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, docPath);
  }

  if (!snap.exists()) {
    try {
      await setDoc(ref, {
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      hashCache[docPath] = digest;
      return true;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, docPath);
    }
  } else {
    const existing = snap.data();
    const updateBody: Record<string, unknown> = {};
    let hasDiff = false;
    for (const key of updatableFields) {
      if (JSON.stringify(existing[key]) !== JSON.stringify(payload[key])) {
        updateBody[key] = payload[key];
        hasDiff = true;
      }
    }
    if (!hasDiff) {
      hashCache[docPath] = digest;
      return false;
    }
    // Preserve server-checked immutability by passing full entity keys plus serverTimestamp()
    const fullUpdate: Record<string, unknown> = {
      ...payload,
      createdAt: existing.createdAt || serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (!isAdminMode && existing.ownerId) {
      fullUpdate.ownerId = existing.ownerId;
    }
    if (!isAdminMode && existing.authorId) {
      fullUpdate.authorId = existing.authorId;
    }
    try {
      await updateDoc(ref, fullUpdate);
      hashCache[docPath] = digest;
      return true;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, docPath);
    }
  }
}

export async function ensureFirebaseUserDocs(
  firebaseUser: FirebaseUser,
  appUser: UserAccount
): Promise<void> {
  if (!firebaseUser.emailVerified) return;
  const uid = sanitizeId(firebaseUser.uid);
  const email = clampStr(firebaseUser.email || appUser.email, 160, 'unknown@example.com');
  const isBootstrappedAdmin = email.toLowerCase() === 'stephentjotjo@gmail.com';
  const companyId = sanitizeId(appUser.companyId, 'comp-subscriber');
  const displayName = clampStr(appUser.name || firebaseUser.displayName || 'Site User', 120, 'User');
  const safeRole: 'MASTER' | 'ADMIN' | 'CONTRACTOR' =
    isBootstrappedAdmin && appUser.role === 'MASTER'
      ? 'MASTER'
      : isBootstrappedAdmin
      ? 'ADMIN'
      : 'CONTRACTOR';

  const profileRef = doc(db, 'users', uid);
  try {
    const snap = await getDoc(profileRef);
    if (!snap.exists()) {
      await setDoc(profileRef, {
        uid,
        displayName,
        role: safeRole,
        companyId,
        status: 'ACTIVE',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else if (snap.data().displayName !== displayName) {
      await updateDoc(profileRef, {
        uid,
        displayName,
        role: snap.data().role,
        companyId: snap.data().companyId,
        status: snap.data().status,
        createdAt: snap.data().createdAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
  }

  const privateRef = doc(db, 'users', uid, 'private', 'info');
  try {
    await setDoc(privateRef, {
      uid,
      email,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}/private/info`);
  }

  if (isBootstrappedAdmin) {
    const adminRef = doc(db, 'admins', uid);
    try {
      const adminSnap = await getDoc(adminRef);
      if (!adminSnap.exists()) {
        await setDoc(adminRef, {
          uid,
          email,
          grantedAt: serverTimestamp(),
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `admins/${uid}`);
    }
  }

  try {
    localStorage.setItem(LAST_CLOUD_EMAIL_KEY, email);
  } catch {
    // ignore
  }
}

async function hasFirestoreAdminPrivilege(firebaseUser: FirebaseUser): Promise<boolean> {
  if (firebaseUser.email?.toLowerCase() === 'stephentjotjo@gmail.com') return true;
  try {
    const uid = sanitizeId(firebaseUser.uid);
    const snap = await getDoc(doc(db, 'admins', uid));
    return snap.exists();
  } catch {
    return false;
  }
}

export async function backupSnapshotToFirestore(
  snapshot: CloudWorkspaceSnapshot,
  firebaseUser: FirebaseUser,
  appUser: UserAccount
): Promise<number> {
  if (!firebaseUser.emailVerified) return 0;
  await ensureFirebaseUserDocs(firebaseUser, appUser);

  const uid = sanitizeId(firebaseUser.uid);
  const isPlatformAdmin =
    firebaseUser.email?.toLowerCase() === 'stephentjotjo@gmail.com';
  const isAdminUser = await hasFirestoreAdminPrivilege(firebaseUser);
  const hashCache = loadHashCache();
  let pushed = 0;

  // 1. Companies & Managed Accounts & Announcements (Admin / Master)
  if (isAdminUser) {
    for (const c of snapshot.companies) {
      const id = sanitizeId(c.id);
      const changed = await upsertDocIfChanged(
        ['companies', id],
        {
          id,
          name: clampStr(c.name, 160, 'Unnamed Company'),
          registrationNumber: clampStr(c.registrationNumber, 80, ''),
          coidNumber: clampStr(c.industry, 80, ''),
          status: c.status === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE',
          ownerId: uid,
        },
        ['name', 'registrationNumber', 'coidNumber', 'status'],
        hashCache,
        true
      );
      if (changed) pushed++;
    }

    for (const u of snapshot.users) {
      const id = sanitizeId(u.id);
      const assigned = (u.assignedProjectIds || [])
        .map((pid) => sanitizeId(pid))
        .filter(Boolean)
        .slice(0, 50);
      const changed = await upsertDocIfChanged(
        ['managedAccounts', id],
        {
          id,
          name: clampStr(u.name, 120, 'User'),
          role: u.role,
          companyId: sanitizeId(u.companyId, 'comp-subscriber'),
          assignedProjectIds: assigned,
          status: u.status === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE',
          ownerId: uid,
        },
        ['name', 'role', 'companyId', 'assignedProjectIds', 'status'],
        hashCache,
        true
      );
      if (changed) pushed++;

      const privPath = `managedAccounts/${id}/private/contact`;
      const privDigest = computeDigest({ id, email: u.email });
      if (hashCache[privPath] !== privDigest) {
        try {
          await setDoc(doc(db, 'managedAccounts', id, 'private', 'contact'), {
            accountId: id,
            email: clampStr(u.email, 160, 'unknown@example.com'),
            ownerId: uid,
            updatedAt: serverTimestamp(),
          });
          hashCache[privPath] = privDigest;
        } catch (err) {
          handleFirestoreError(err, OperationType.WRITE, privPath);
        }
      }
    }

    if (isPlatformAdmin) {
      for (const ann of snapshot.announcements) {
        const id = sanitizeId(ann.id);
        const changed = await upsertDocIfChanged(
          ['announcements', id],
          {
            id,
            title: clampStr(ann.title, 180, 'Alert'),
            message: clampStr(ann.message, 1000, 'Notice'),
            level: ann.severity === 'WARNING' ? 'WARNING' : 'INFO',
            postedAt: clampStr(ann.timestampLabel, 48, 'Just now'),
            authorId: uid,
          },
          ['title', 'message', 'level', 'postedAt'],
          hashCache,
          true
        );
        if (changed) pushed++;
      }
    }
  }

  // 2. Projects & Membership Gate
  const validProjectIds = new Set<string>();
  for (const p of snapshot.projects) {
    const pid = sanitizeId(p.id);
    validProjectIds.add(pid);
    if (isAdminUser) {
      const changed = await upsertDocIfChanged(
        ['projects', pid],
        {
          id: pid,
          companyId: sanitizeId(p.companyId, 'comp-subscriber'),
          name: clampStr(p.name, 180, 'Project'),
          code: clampStr(p.code, 48, pid),
          location: clampStr(p.location, 180, ''),
          clientName: clampStr(p.clientName, 180, ''),
          startDate: normalizeDate(p.startDate),
          endDate: normalizeDate(p.endDate, '2027-12-31'),
          status: p.status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE',
          ownerId: uid,
        },
        ['companyId', 'name', 'code', 'location', 'clientName', 'startDate', 'endDate', 'status'],
        hashCache,
        true
      );
      if (changed) pushed++;

      await upsertDocIfChanged(
        ['projects', pid, 'members', uid],
        {
          uid,
          projectId: pid,
          memberRole: 'ADMIN',
          assignedBy: uid,
        },
        ['memberRole', 'assignedBy'],
        hashCache,
        true
      );
    }
  }

  // 3. Project Allocations
  if (isAdminUser) {
    for (const [key, templateIds] of Object.entries(snapshot.sheAllocations || {})) {
      const parts = key.split('::');
      if (parts.length !== 2) continue;
      const pid = sanitizeId(parts[0]);
      const cid = sanitizeId(parts[1]);
      if (!validProjectIds.has(pid)) continue;
      const allocId = sanitizeId(`${pid}__${cid}`);
      const cleanIds = (templateIds || [])
        .map((t) => sanitizeId(t))
        .filter(Boolean)
        .slice(0, 300);

      const changed = await upsertDocIfChanged(
        ['projects', pid, 'allocations', allocId],
        {
          id: allocId,
          projectId: pid,
          contractorId: cid,
          templateIds: cleanIds,
          authorId: uid,
        },
        ['templateIds'],
        hashCache,
        true
      );
      if (changed) pushed++;
    }
  }

  // 4. Leading Indicators — Activities (with Date & Time)
  for (const act of snapshot.activities.slice(0, 1000)) {
    const pid = sanitizeId(act.projectId);
    if (!validProjectIds.has(pid)) continue;
    const id = sanitizeId(act.id);
    const changed = await upsertDocIfChanged(
      ['projects', pid, 'activities', id],
      {
        id,
        companyId: sanitizeId(act.companyId, 'comp-subscriber'),
        projectId: pid,
        type: act.type,
        title: clampStr(act.title, 240, 'Safety Activity'),
        details: clampStr(act.details, 2000, ''),
        recordedBy: clampStr(act.recordedBy, 120, appUser.name),
        recordedAt: normalizeDate(act.recordedAt),
        recordedTime: normalizeTime(act.recordedTime),
        scoreOrOutcome: clampStr(act.scoreOrOutcome, 120, 'Recorded'),
        authorId: uid,
      },
      ['title', 'details', 'recordedAt', 'recordedTime', 'scoreOrOutcome'],
      hashCache,
      isAdminUser
    );
    if (changed) pushed++;
  }

  // 5. Leading Indicators — Work Hours (with Date & Time)
  for (const wh of snapshot.workHoursLogs.slice(0, 1000)) {
    const pid = sanitizeId(wh.projectId);
    if (!validProjectIds.has(pid)) continue;
    const id = sanitizeId(wh.id);
    const changed = await upsertDocIfChanged(
      ['projects', pid, 'workHours', id],
      {
        id,
        companyId: sanitizeId(wh.companyId, 'comp-subscriber'),
        projectId: pid,
        periodLabel: clampStr(wh.periodLabel, 64, 'Dec 2026'),
        hoursWorked: Math.max(1, Number(wh.hoursWorked) || 1),
        headcount: Math.max(1, Number(wh.headcount) || 1),
        submittedBy: clampStr(wh.submittedBy, 120, appUser.name),
        submittedAt: normalizeDate(wh.submittedAt),
        submittedTime: normalizeTime(wh.submittedTime),
        authorId: uid,
      },
      ['periodLabel', 'hoursWorked', 'headcount', 'submittedAt', 'submittedTime'],
      hashCache,
      isAdminUser
    );
    if (changed) pushed++;
  }

  // 6. Lagging Indicators — Incidents
  for (const inc of snapshot.incidents.slice(0, 1000)) {
    const pid = sanitizeId(inc.projectId);
    if (!validProjectIds.has(pid)) continue;
    const id = sanitizeId(inc.id);
    const changed = await upsertDocIfChanged(
      ['projects', pid, 'incidents', id],
      {
        id,
        companyId: sanitizeId(inc.companyId, 'comp-subscriber'),
        projectId: pid,
        category: inc.category,
        title: clampStr(inc.title, 240, 'Incident'),
        location: clampStr(inc.location, 180, ''),
        severity: inc.severity,
        description: clampStr(inc.description, 2000, ''),
        reportedBy: clampStr(inc.reportedBy, 120, appUser.name),
        reportedAt: normalizeDate(inc.dateOccurred),
        status: inc.status,
        authorId: uid,
      },
      ['category', 'title', 'location', 'severity', 'description', 'status'],
      hashCache,
      isAdminUser
    );
    if (changed) pushed++;
  }

  // 7. CAPAs
  for (const c of snapshot.capas.slice(0, 1000)) {
    const pid = sanitizeId(c.projectId);
    if (!validProjectIds.has(pid)) continue;
    const id = sanitizeId(c.id);
    const mappedStatus = c.status === 'COMPLETE' ? 'CLOSED' : c.status;
    const changed = await upsertDocIfChanged(
      ['projects', pid, 'capas', id],
      {
        id,
        companyId: sanitizeId(c.companyId, 'comp-subscriber'),
        projectId: pid,
        title: clampStr(c.title, 240, 'CAPA'),
        source: clampStr(c.source, 120, 'Inspection'),
        ownerName: clampStr(c.assignedTo, 120, appUser.name),
        dueDate: normalizeDate(c.dueDate),
        priority: c.priority,
        status: mappedStatus,
        authorId: uid,
      },
      ['title', 'source', 'ownerName', 'dueDate', 'priority', 'status'],
      hashCache,
      isAdminUser
    );
    if (changed) pushed++;
  }

  // 8. SHE Records
  for (const r of snapshot.sheRecords.slice(0, 2500)) {
    const pid = sanitizeId(r.projectId);
    if (!validProjectIds.has(pid)) continue;
    if (!isAdminUser && r.status === 'COMPLETE') continue;
    const id = sanitizeId(r.id);
    const changed = await upsertDocIfChanged(
      ['projects', pid, 'sheRecords', id],
      {
        id,
        projectId: pid,
        contractorId: sanitizeId(r.contractorId, uid),
        templateId: sanitizeId(r.templateId),
        status: r.status,
        expiryDate: clampStr(r.expiryDate, 10, ''),
        fileName: clampStr(r.fileName, 240, ''),
        fileMime: clampStr(r.fileMime, 120, ''),
        fileSize: Math.max(0, Number(r.fileSize) || 0),
        storedFileId: clampStr(r.storedFileId, 128, ''),
        uploadedByName: clampStr(r.uploadedByName, 120, ''),
        uploadedAt: clampStr(r.uploadedAt, 32, ''),
        approvedBy: clampStr(r.approvedBy, 120, ''),
        approvedAt: clampStr(r.approvedAt, 32, ''),
        rejectionReason: clampStr(r.rejectionReason, 500, ''),
        authorId: uid,
      },
      [
        'status',
        'expiryDate',
        'fileName',
        'fileMime',
        'fileSize',
        'storedFileId',
        'uploadedByName',
        'uploadedAt',
        'approvedBy',
        'approvedAt',
        'rejectionReason',
      ],
      hashCache,
      isAdminUser
    );
    if (changed) pushed++;
  }

  // 9. Workflow Tasks
  for (const t of snapshot.tasks.slice(0, 1000)) {
    const pid = sanitizeId(t.projectId);
    if (!validProjectIds.has(pid)) continue;
    const id = sanitizeId(t.id);
    const changed = await upsertDocIfChanged(
      ['projects', pid, 'tasks', id],
      {
        id,
        companyId: sanitizeId(t.companyId, 'comp-subscriber'),
        projectId: pid,
        title: clampStr(t.title, 240, 'Task'),
        type: t.type,
        status: t.status === 'COMPLETED' ? 'COMPLETED' : 'OPEN',
        dueDate: normalizeDate(t.dueDate),
        assignedTo: clampStr(t.assignedTo, 120, appUser.name),
        authorId: uid,
      },
      ['status'],
      hashCache,
      isAdminUser
    );
    if (changed) pushed++;
  }

  saveHashCache(hashCache);
  return pushed;
}

export async function fetchCloudSnapshotFromFirestore(
  firebaseUser: FirebaseUser,
  _appUser: UserAccount
): Promise<CloudWorkspaceSnapshot> {
  const isPlatformAdmin =
    firebaseUser.email?.toLowerCase() === 'stephentjotjo@gmail.com';
  const isAdminUser = await hasFirestoreAdminPrivilege(firebaseUser);
  const uid = sanitizeId(firebaseUser.uid);

  const result: CloudWorkspaceSnapshot = {
    companies: [],
    projects: [],
    users: [],
    sheAllocations: {},
    sheRecords: [],
    incidents: [],
    capas: [],
    workHoursLogs: [],
    activities: [],
    tasks: [],
    announcements: [],
  };

  // Companies & Managed Accounts (Admin only — paginated cleanly)
  if (isAdminUser) {
    try {
      const compDocs = isPlatformAdmin
        ? await fetchCollectionDocsPaged(collection(db, 'companies'))
        : (
            await getDocs(
              query(collection(db, 'companies'), where('ownerId', '==', uid), limit(CLOUD_PAGE_SIZE))
            )
          ).docs;
      compDocs.forEach((d) => {
        const data = d.data();
        result.companies.push({
          id: String(data.id || d.id),
          name: String(data.name || ''),
          registrationNumber: String(data.registrationNumber || ''),
          industry: String(data.coidNumber || 'Construction & Engineering'),
          status: data.status === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE',
          createdAt: '2026-01-01',
        });
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'companies');
    }

    try {
      const acctDocs = isPlatformAdmin
        ? await fetchCollectionDocsPaged(collection(db, 'managedAccounts'))
        : (
            await getDocs(
              query(
                collection(db, 'managedAccounts'),
                where('ownerId', '==', uid),
                limit(CLOUD_PAGE_SIZE)
              )
            )
          ).docs;
      for (const d of acctDocs) {
        const data = d.data();
        let email = `${d.id}@she-lto.local`;
        try {
          const privSnap = await getDoc(doc(db, 'managedAccounts', d.id, 'private', 'contact'));
          if (privSnap.exists() && privSnap.data().email) {
            email = String(privSnap.data().email);
          }
        } catch {
          // ignore if missing
        }
        result.users.push({
          id: String(data.id || d.id),
          name: String(data.name || 'User'),
          email,
          role: data.role as UserAccount['role'],
          companyId: String(data.companyId || 'comp-subscriber'),
          companyName: '',
          jobTitle: data.role === 'CONTRACTOR' ? 'Site Contractor' : 'EHS Administrator',
          status: data.status === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE',
          assignedProjectIds: Array.isArray(data.assignedProjectIds)
            ? data.assignedProjectIds.map(String)
            : [],
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'managedAccounts');
    }

    try {
      const projDocs = isPlatformAdmin
        ? await fetchCollectionDocsPaged(collection(db, 'projects'))
        : (
            await getDocs(
              query(collection(db, 'projects'), where('ownerId', '==', uid), limit(CLOUD_PAGE_SIZE))
            )
          ).docs;
      projDocs.forEach((d) => {
        result.projects.push(mapFirestoreProject(d.id, d.data()));
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'projects');
    }
  } else {
    // Contractor: discover projects via collectionGroup('members')
    try {
      const memberSnap = await getDocs(
        query(collectionGroup(db, 'members'), where('uid', '==', uid), limit(250))
      );
      for (const m of memberSnap.docs) {
        const projectId = String(m.data().projectId || '');
        if (!projectId) continue;
        try {
          const pSnap = await getDoc(doc(db, 'projects', projectId));
          if (pSnap.exists()) {
            result.projects.push(mapFirestoreProject(pSnap.id, pSnap.data()));
          }
        } catch (err) {
          handleFirestoreError(err, OperationType.GET, `projects/${projectId}`);
        }
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'members');
    }
  }

  // Announcements (query filters by allowed levels so Firestore rules validate cleanly for all verified roles)
  try {
    const annSnap = await getDocs(
      query(
        collection(db, 'announcements'),
        where('level', 'in', ['WARNING', 'INFO', 'MODULE']),
        limit(200)
      )
    );
    annSnap.docs.forEach((d) => {
      const data = d.data();
      result.announcements.push({
        id: String(data.id || d.id),
        severity: data.level === 'WARNING' ? 'WARNING' : 'INFO',
        title: String(data.title || ''),
        message: String(data.message || ''),
        category: data.level === 'WARNING' ? 'Site Alert' : 'System Update',
        timestampLabel: String(data.postedAt || 'Cloud Synced'),
      });
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'announcements');
  }

  // Subcollections for each accessible project (paginated)
  for (const proj of result.projects) {
    const pid = proj.id;

    try {
      const actDocs = await fetchCollectionDocsPaged(collection(db, 'projects', pid, 'activities'));
      actDocs.forEach((d) => {
        const data = d.data();
        result.activities.push({
          id: String(data.id || d.id),
          companyId: String(data.companyId || proj.companyId),
          projectId: pid,
          type: data.type as SafetyActivityLog['type'],
          title: String(data.title || ''),
          details: String(data.details || ''),
          recordedBy: String(data.recordedBy || ''),
          recordedAt: String(data.recordedAt || ''),
          recordedTime: String(data.recordedTime || ''),
          scoreOrOutcome: String(data.scoreOrOutcome || 'Recorded'),
        });
      });
    } catch {
      // Subcollection may not exist or lack membership
    }

    try {
      const whDocs = await fetchCollectionDocsPaged(collection(db, 'projects', pid, 'workHours'));
      whDocs.forEach((d) => {
        const data = d.data();
        result.workHoursLogs.push({
          id: String(data.id || d.id),
          companyId: String(data.companyId || proj.companyId),
          projectId: pid,
          periodLabel: String(data.periodLabel || ''),
          hoursWorked: Number(data.hoursWorked || 0),
          headcount: Number(data.headcount || 1),
          submittedBy: String(data.submittedBy || ''),
          submittedAt: String(data.submittedAt || ''),
          submittedTime: String(data.submittedTime || ''),
        });
      });
    } catch {
      // skip if unavailable
    }

    try {
      const incDocs = await fetchCollectionDocsPaged(collection(db, 'projects', pid, 'incidents'));
      incDocs.forEach((d) => {
        const data = d.data();
        result.incidents.push({
          id: String(data.id || d.id),
          companyId: String(data.companyId || proj.companyId),
          projectId: pid,
          category: data.category as IncidentRecord['category'],
          title: String(data.title || ''),
          description: String(data.description || ''),
          location: String(data.location || ''),
          dateOccurred: String(data.reportedAt || ''),
          reportedBy: String(data.reportedBy || ''),
          severity: data.severity as IncidentRecord['severity'],
          status: data.status as IncidentRecord['status'],
        });
      });
    } catch {
      // skip if unavailable
    }

    try {
      const capaDocs = await fetchCollectionDocsPaged(collection(db, 'projects', pid, 'capas'));
      capaDocs.forEach((d) => {
        const data = d.data();
        result.capas.push({
          id: String(data.id || d.id),
          companyId: String(data.companyId || proj.companyId),
          projectId: pid,
          title: String(data.title || ''),
          source: String(data.source || ''),
          assignedTo: String(data.ownerName || ''),
          dueDate: String(data.dueDate || ''),
          status: data.status === 'CLOSED' ? 'COMPLETE' : (data.status as CapaRecord['status']),
          priority: data.priority as CapaRecord['priority'],
          createdAt: String(data.dueDate || '2026-12-07'),
        });
      });
    } catch {
      // skip if unavailable
    }

    try {
      const sheDocs = await fetchCollectionDocsPaged(collection(db, 'projects', pid, 'sheRecords'));
      sheDocs.forEach((d) => {
        const data = d.data();
        result.sheRecords.push({
          id: String(data.id || d.id),
          projectId: pid,
          contractorId: String(data.contractorId || ''),
          templateId: String(data.templateId || ''),
          status: data.status as SheComplianceRecord['status'],
          expiryDate: data.expiryDate ? String(data.expiryDate) : null,
          fileName: data.fileName ? String(data.fileName) : null,
          fileMime: data.fileMime ? String(data.fileMime) : null,
          fileSize: Number(data.fileSize || 0) || null,
          storedFileId: data.storedFileId ? String(data.storedFileId) : null,
          uploadedBy: null,
          uploadedByName: data.uploadedByName ? String(data.uploadedByName) : null,
          uploadedAt: data.uploadedAt ? String(data.uploadedAt) : null,
          approvedBy: data.approvedBy ? String(data.approvedBy) : null,
          approvedAt: data.approvedAt ? String(data.approvedAt) : null,
          rejectionReason: data.rejectionReason ? String(data.rejectionReason) : null,
          notes: null,
        });
      });
    } catch {
      // skip if unavailable
    }

    try {
      const allocDocs = await fetchCollectionDocsPaged(collection(db, 'projects', pid, 'allocations'));
      allocDocs.forEach((d) => {
        const data = d.data();
        const cid = String(data.contractorId || '');
        if (cid && Array.isArray(data.templateIds)) {
          result.sheAllocations[`${pid}::${cid}`] = data.templateIds.map(String);
        }
      });
    } catch {
      // skip if unavailable
    }

    try {
      const taskDocs = await fetchCollectionDocsPaged(collection(db, 'projects', pid, 'tasks'));
      taskDocs.forEach((d) => {
        const data = d.data();
        result.tasks.push({
          id: String(data.id || d.id),
          companyId: String(data.companyId || proj.companyId),
          projectId: pid,
          type: data.type as TaskItem['type'],
          title: String(data.title || ''),
          assignedTo: String(data.assignedTo || ''),
          dueDate: String(data.dueDate || ''),
          status: data.status === 'COMPLETED' ? 'COMPLETED' : 'PENDING',
        });
      });
    } catch {
      // skip if unavailable
    }
  }

  return result;
}

function mapFirestoreProject(docId: string, data: DocumentData): Project {
  return {
    id: String(data.id || docId),
    companyId: String(data.companyId || 'comp-subscriber'),
    name: String(data.name || ''),
    code: String(data.code || docId),
    location: String(data.location || ''),
    clientName: String(data.clientName || ''),
    startDate: String(data.startDate || '2026-01-01'),
    endDate: String(data.endDate || '2027-12-31'),
    assignedContractorIds: [],
    status: data.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE',
  };
}

export async function syncAndRecoverWithCloud(
  firebaseUser: FirebaseUser,
  appUser: UserAccount
): Promise<CloudSyncResult> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('Device is currently offline. Cloud sync will resume automatically when online.');
  }
  const [serverSnapshot, cloudSnapshot] = await Promise.all([
    apiFetch<CloudWorkspaceSnapshot>('/api/cloud/snapshot'),
    fetchCloudSnapshotFromFirestore(firebaseUser, appUser),
  ]);

  // 1. Check if cloud has records missing on the server (crash recovery!)
  let restoredCount = 0;
  const serverProjIds = new Set(serverSnapshot.projects.map((p) => p.id));
  const serverActIds = new Set(serverSnapshot.activities.map((a) => a.id));
  const serverWhIds = new Set(serverSnapshot.workHoursLogs.map((w) => w.id));
  const serverIncIds = new Set(serverSnapshot.incidents.map((i) => i.id));
  const serverCapaIds = new Set(serverSnapshot.capas.map((c) => c.id));
  const serverSheIds = new Set(serverSnapshot.sheRecords.map((r) => r.id));
  const serverCompIds = new Set(serverSnapshot.companies.map((c) => c.id));
  const serverUserIds = new Set(serverSnapshot.users.map((u) => u.id));
  const serverTaskIds = new Set(serverSnapshot.tasks.map((t) => t.id));

  const missingProjects = cloudSnapshot.projects.filter((p) => !serverProjIds.has(p.id));
  const missingActivities = cloudSnapshot.activities.filter((a) => !serverActIds.has(a.id));
  const missingWorkHours = cloudSnapshot.workHoursLogs.filter((w) => !serverWhIds.has(w.id));
  const missingIncidents = cloudSnapshot.incidents.filter((i) => !serverIncIds.has(i.id));
  const missingCapas = cloudSnapshot.capas.filter((c) => !serverCapaIds.has(c.id));
  const missingSheRecords = cloudSnapshot.sheRecords.filter((r) => !serverSheIds.has(r.id));
  const missingCompanies = cloudSnapshot.companies.filter((c) => !serverCompIds.has(c.id));
  const missingUsers = cloudSnapshot.users.filter((u) => !serverUserIds.has(u.id));
  const missingTasks = cloudSnapshot.tasks.filter((t) => !serverTaskIds.has(t.id));

  const missingAllocations: Record<string, string[]> = {};
  for (const [key, list] of Object.entries(cloudSnapshot.sheAllocations)) {
    if (!serverSnapshot.sheAllocations[key]) {
      missingAllocations[key] = list;
    }
  }

  const totalToRestore =
    missingCompanies.length +
    missingUsers.length +
    missingProjects.length +
    missingActivities.length +
    missingWorkHours.length +
    missingIncidents.length +
    missingCapas.length +
    missingSheRecords.length +
    missingTasks.length +
    Object.keys(missingAllocations).length;

  if (totalToRestore > 0) {
    const restoreRes = await apiFetch<{ restoredCount: number }>('/api/cloud/restore', {
      method: 'POST',
      body: JSON.stringify({
        companies: missingCompanies,
        users: missingUsers,
        projects: missingProjects,
        sheAllocations: missingAllocations,
        sheRecords: missingSheRecords,
        incidents: missingIncidents,
        capas: missingCapas,
        workHoursLogs: missingWorkHours,
        activities: missingActivities,
        tasks: missingTasks,
      }),
    });
    restoredCount = Number(restoreRes.restoredCount || 0);
  }

  // 2. Push current server snapshot up to Cloud Firestore (diffs via hash cache)
  const pushedCount = await backupSnapshotToFirestore(serverSnapshot, firebaseUser, appUser);

  const cloudRecordCount =
    cloudSnapshot.projects.length +
    cloudSnapshot.activities.length +
    cloudSnapshot.workHoursLogs.length +
    cloudSnapshot.incidents.length +
    cloudSnapshot.capas.length +
    cloudSnapshot.sheRecords.length;

  return {
    syncedAt: new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
    pushedCount,
    restoredCount,
    cloudRecordCount: Math.max(cloudRecordCount, pushedCount),
  };
}
