import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  APP_VERSION,
  MIN_COMPATIBLE_SCHEMA,
  SCHEMA_VERSION,
  type BackupSnapshotMeta,
  type PortableBackupEnvelope,
} from './version.ts';

export interface StorageRecoveryResult<T> {
  data: T;
  recoveredFromBackup: string | null;
  corruptQuarantinedFile: string | null;
  initializedFresh: boolean;
  migrationsExecuted: string[];
}

export interface StoredUploadEntry {
  id: string;
  originalName: string;
  mimeType: string;
  size: number;
  diskName: string;
  sha256?: string;
  deduplicatedFromId?: string | null;
  uploadedAt: string;
}

export interface DiskStorageMetrics {
  dbFileBytes: number;
  uploadsCount: number;
  uniqueDiskFilesCount: number;
  uploadsDiskBytes: number;
  uploadsLogicalBytes: number;
  deduplicatedBytesSaved: number;
  backupsCount: number;
  backupsTotalBytes: number;
  diskTotalBytes: number | null;
  diskFreeBytes: number | null;
}

const MAX_ROLLING_BACKUPS = 12;

export function computeSha256(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function timingSafeHexEquals(a: string, b: string): boolean {
  const cleanA = String(a || '').trim().toLowerCase();
  const cleanB = String(b || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(cleanA) || !/^[a-f0-9]{64}$/.test(cleanB)) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(cleanA, 'hex'), Buffer.from(cleanB, 'hex'));
}

/**
 * Atomic crash-safe write:
 * 1. Writes complete buffer to a sibling temporary file
 * 2. Calls fsyncSync to flush kernel buffers to disk
 * 3. Atomically renames temp file over target path
 */
export function atomicWriteBufferSync(targetPath: string, buffer: Buffer): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, 'w', 0o600);
    let offset = 0;
    while (offset < buffer.length) {
      offset += fs.writeSync(fd, buffer, offset, buffer.length - offset);
    }
    try {
      fs.fsyncSync(fd);
    } catch {
      // Some virtual/container filesystems may not support fsync on regular files
    }
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
    }
    throw err;
  }
}

export function atomicWriteTextSync(targetPath: string, content: string): void {
  atomicWriteBufferSync(targetPath, Buffer.from(content, 'utf8'));
}

function isValidDatabaseShape(candidate: unknown): candidate is Record<string, unknown> {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return false;
  }
  const obj = candidate as Record<string, unknown>;
  return (
    Array.isArray(obj.companies) &&
    Array.isArray(obj.projects) &&
    Array.isArray(obj.users) &&
    Array.isArray(obj.templates)
  );
}

export function buildPortableBackupEnvelope<T extends object>(
  database: T,
  reason = 'manual'
): PortableBackupEnvelope {
  const plain = database as unknown as Record<string, unknown>;
  const serializedDb = JSON.stringify(plain);
  const checksumSha256 = computeSha256(serializedDb);
  return {
    format: 'thor-iso-backup-v1',
    appVersion: APP_VERSION,
    schemaVersion: Number(plain.schemaVersion || SCHEMA_VERSION),
    exportedAt: new Date().toISOString(),
    reason,
    checksumSha256,
    database: JSON.parse(serializedDb) as Record<string, unknown>,
  };
}

export function validatePortableBackupEnvelope(raw: unknown): {
  ok: true;
  database: Record<string, unknown>;
  appVersion: string;
  schemaVersion: number;
  checksumSha256: string;
} | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Backup payload must be a JSON object.' };
  }
  const obj = raw as Record<string, unknown>;

  // Support both signed backup envelope and direct raw db.json object
  if (obj.format === 'thor-iso-backup-v1') {
    const schemaVer = Number(obj.schemaVersion ?? 1);
    if (!Number.isFinite(schemaVer) || schemaVer < MIN_COMPATIBLE_SCHEMA || schemaVer > SCHEMA_VERSION + 5) {
      return {
        ok: false,
        error: `Unsupported backup schema version (${String(obj.schemaVersion)}).`,
      };
    }
    if (!isValidDatabaseShape(obj.database)) {
      return {
        ok: false,
        error: 'Backup envelope database is missing core tables (companies, projects, users, templates).',
      };
    }
    const expectedChecksum = String(obj.checksumSha256 || '').trim().toLowerCase();
    const actualChecksum = computeSha256(JSON.stringify(obj.database));
    if (expectedChecksum && !timingSafeHexEquals(expectedChecksum, actualChecksum)) {
      return {
        ok: false,
        error: 'Backup integrity check failed: SHA-256 checksum mismatch (file may have been altered or corrupted).',
      };
    }
    return {
      ok: true,
      database: obj.database,
      appVersion: String(obj.appVersion || '1.0.0'),
      schemaVersion: schemaVer,
      checksumSha256: actualChecksum,
    };
  }

  if (isValidDatabaseShape(obj)) {
    const actualChecksum = computeSha256(JSON.stringify(obj));
    return {
      ok: true,
      database: obj,
      appVersion: '1.0.0',
      schemaVersion: Number(obj.schemaVersion ?? 1),
      checksumSha256: actualChecksum,
    };
  }

  return {
    ok: false,
    error: 'Unrecognized backup format. Expected a THOR_ISO backup archive JSON file.',
  };
}

export function listBackupSnapshots(backupsDir: string): BackupSnapshotMeta[] {
  if (!fs.existsSync(backupsDir)) return [];
  const entries = fs
    .readdirSync(backupsDir)
    .filter((name) => name.startsWith('db.bak.') && name.endsWith('.json'));

  const list: BackupSnapshotMeta[] = [];
  for (const fileName of entries) {
    const fullPath = path.resolve(backupsDir, fileName);
    if (!fullPath.startsWith(backupsDir + path.sep)) continue;
    try {
      const stat = fs.statSync(fullPath);
      const raw = fs.readFileSync(fullPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PortableBackupEnvelope>;
      if (parsed && parsed.format === 'thor-iso-backup-v1' && isValidDatabaseShape(parsed.database)) {
        const computed = computeSha256(JSON.stringify(parsed.database));
        const checksumValid = parsed.checksumSha256
          ? timingSafeHexEquals(parsed.checksumSha256, computed)
          : true;
        list.push({
          fileName,
          createdAt: String(parsed.exportedAt || stat.mtime.toISOString()),
          reason: String(parsed.reason || 'auto'),
          appVersion: String(parsed.appVersion || '1.0.0'),
          schemaVersion: Number(parsed.schemaVersion || 1),
          sizeBytes: stat.size,
          checksumSha256: parsed.checksumSha256 || computed,
          checksumValid,
        });
      }
    } catch {
      // Skip unreadable or partial backup file safely
    }
  }

  return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function createBackupSnapshot<T extends object>(
  database: T,
  backupsDir: string,
  reason = 'auto'
): BackupSnapshotMeta {
  fs.mkdirSync(backupsDir, { recursive: true });
  const envelope = buildPortableBackupEnvelope(database, reason);
  const safeReason = reason.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 24) || 'auto';
  const stamp = envelope.exportedAt.replace(/[:.]/g, '-');
  const fileName = `db.bak.${stamp}.${safeReason}.json`;
  const targetPath = path.resolve(backupsDir, fileName);
  const payload = JSON.stringify(envelope, null, 2);
  atomicWriteTextSync(targetPath, payload);

  // Prune older snapshots beyond retention cap
  const existing = listBackupSnapshots(backupsDir);
  if (existing.length > MAX_ROLLING_BACKUPS) {
    for (const obsolete of existing.slice(MAX_ROLLING_BACKUPS)) {
      const obsoletePath = path.resolve(backupsDir, obsolete.fileName);
      if (obsoletePath.startsWith(backupsDir + path.sep) && fs.existsSync(obsoletePath)) {
        try {
          fs.unlinkSync(obsoletePath);
        } catch {
          // ignore
        }
      }
    }
  }

  const stat = fs.statSync(targetPath);
  return {
    fileName,
    createdAt: envelope.exportedAt,
    reason: envelope.reason,
    appVersion: envelope.appVersion,
    schemaVersion: envelope.schemaVersion,
    sizeBytes: stat.size,
    checksumSha256: envelope.checksumSha256,
    checksumValid: true,
  };
}

export function runSchemaMigrations<T extends Record<string, unknown>>(
  rawDb: T,
  options: {
    uploadsDir: string;
    buildDefaultAllocations: (templates: unknown[]) => Record<string, string[]>;
    defaultTemplates: unknown[];
  }
): { migrated: T; changed: boolean; executed: string[] } {
  const executed: string[] = [];
  let changed = false;

  const currentSchema = Number(rawDb.schemaVersion || 1);
  const applied = Array.isArray(rawDb.migrationsApplied)
    ? new Set(rawDb.migrationsApplied.map(String))
    : new Set<string>();

  const dbRecord = rawDb as Record<string, unknown>;

  // Migration 1: Ensure core operational & billing collections exist cleanly
  if (!applied.has('v1_core_collections') || currentSchema < 1) {
    if (!Array.isArray(dbRecord.templates) || dbRecord.templates.length === 0) {
      dbRecord.templates = options.defaultTemplates;
      changed = true;
    }
    if (!dbRecord.sheAllocations || typeof dbRecord.sheAllocations !== 'object') {
      dbRecord.sheAllocations = options.buildDefaultAllocations(
        (dbRecord.templates as unknown[]) || options.defaultTemplates
      );
      changed = true;
    }
    const ensureArrays = [
      'sheRecords',
      'storedFiles',
      'incidents',
      'capas',
      'workHoursLogs',
      'tasks',
      'trainingStats',
      'activities',
      'announcements',
      'billingTransactions',
      'payoutTransfers',
      'masterDeletedCompanyIds',
      'masterDeletedUserIds',
    ];
    for (const key of ensureArrays) {
      if (!Array.isArray(rawDb[key])) {
        (rawDb as Record<string, unknown>)[key] = [];
        changed = true;
      }
    }
    if (!rawDb.subscriberBillingProfiles || typeof rawDb.subscriberBillingProfiles !== 'object') {
      (rawDb as Record<string, unknown>).subscriberBillingProfiles = {};
      changed = true;
    }
    if (rawDb.ownerBankAccount === undefined) {
      (rawDb as Record<string, unknown>).ownerBankAccount = null;
      changed = true;
    }
    applied.add('v1_core_collections');
    executed.push('v1_core_collections');
    changed = true;
  }

  // Migration 2: Backfill SHA-256 content hashes on storedFiles for deduplication & integrity checks
  if (!applied.has('v2_crash_proof_storage_and_file_sha256') || currentSchema < 2) {
    const files = Array.isArray(rawDb.storedFiles)
      ? (rawDb.storedFiles as StoredUploadEntry[])
      : [];
    for (const fileMeta of files) {
      if (!fileMeta || typeof fileMeta !== 'object') continue;
      if (!fileMeta.sha256 && fileMeta.diskName) {
        const diskPath = path.resolve(options.uploadsDir, path.basename(fileMeta.diskName));
        if (diskPath.startsWith(options.uploadsDir + path.sep) && fs.existsSync(diskPath)) {
          try {
            const buf = fs.readFileSync(diskPath);
            fileMeta.sha256 = computeSha256(buf);
            changed = true;
          } catch {
            // keep running cleanly if a historical file is unreadable
          }
        }
      }
    }
    applied.add('v2_crash_proof_storage_and_file_sha256');
    executed.push('v2_crash_proof_storage_and_file_sha256');
    changed = true;
  }

  if (Number(rawDb.schemaVersion || 0) !== SCHEMA_VERSION) {
    (rawDb as Record<string, unknown>).schemaVersion = SCHEMA_VERSION;
    changed = true;
  }

  const nextAppliedList = Array.from(applied);
  const prevAppliedList = Array.isArray(rawDb.migrationsApplied)
    ? rawDb.migrationsApplied.map(String)
    : [];
  if (
    nextAppliedList.length !== prevAppliedList.length ||
    nextAppliedList.some((m, i) => prevAppliedList[i] !== m)
  ) {
    (rawDb as Record<string, unknown>).migrationsApplied = nextAppliedList;
    changed = true;
  }

  return { migrated: rawDb, changed, executed };
}

export function loadDatabaseWithRecovery<T extends Record<string, unknown>>(options: {
  dataDir: string;
  uploadsDir: string;
  backupsDir: string;
  dbFile: string;
  createInitialDatabase: () => T;
  buildDefaultAllocations: (templates: unknown[]) => Record<string, string[]>;
  defaultTemplates: unknown[];
}): StorageRecoveryResult<T> {
  fs.mkdirSync(options.dataDir, { recursive: true });
  fs.mkdirSync(options.uploadsDir, { recursive: true });
  fs.mkdirSync(options.backupsDir, { recursive: true });

  let loadedRaw: Record<string, unknown> | null = null;
  let recoveredFromBackup: string | null = null;
  let corruptQuarantinedFile: string | null = null;
  let initializedFresh = false;

  if (fs.existsSync(options.dbFile)) {
    try {
      const text = fs.readFileSync(options.dbFile, 'utf8');
      const parsed = JSON.parse(text) as unknown;
      if (isValidDatabaseShape(parsed)) {
        loadedRaw = parsed;
      } else {
        throw new Error('Primary db.json failed structural validation');
      }
    } catch (err) {
      console.error('[StorageEngine] Primary database unreadable or corrupted:', err);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const quarantineName = `db.corrupt.${stamp}.json`;
      const quarantinePath = path.resolve(options.backupsDir, quarantineName);
      try {
        fs.renameSync(options.dbFile, quarantinePath);
        corruptQuarantinedFile = quarantineName;
      } catch {
        // ignore if unable to quarantine
      }
    }
  }

  if (!loadedRaw) {
    const candidates = listBackupSnapshots(options.backupsDir);
    for (const snap of candidates) {
      if (!snap.checksumValid) continue;
      const fullPath = path.resolve(options.backupsDir, snap.fileName);
      try {
        const text = fs.readFileSync(fullPath, 'utf8');
        const parsed = JSON.parse(text) as PortableBackupEnvelope;
        if (parsed && isValidDatabaseShape(parsed.database)) {
          loadedRaw = parsed.database;
          recoveredFromBackup = snap.fileName;
          console.warn(
            `[StorageEngine] Recovered database from verified backup snapshot: ${snap.fileName}`
          );
          break;
        }
      } catch {
        // Try next backup candidate
      }
    }
  }

  if (!loadedRaw) {
    loadedRaw = options.createInitialDatabase();
    initializedFresh = true;
  }

  const { migrated, changed, executed } = runSchemaMigrations(loadedRaw as T, {
    uploadsDir: options.uploadsDir,
    buildDefaultAllocations: options.buildDefaultAllocations,
    defaultTemplates: options.defaultTemplates,
  });

  if (changed || initializedFresh || recoveredFromBackup) {
    atomicWriteTextSync(options.dbFile, JSON.stringify(migrated, null, 2));
  }

  // Guarantee at least one verified backup exists on startup
  if (listBackupSnapshots(options.backupsDir).length === 0) {
    try {
      createBackupSnapshot(migrated, options.backupsDir, 'startup');
    } catch (err) {
      console.warn('[StorageEngine] Unable to create initial startup backup:', err);
    }
  }

  return {
    data: migrated,
    recoveredFromBackup,
    corruptQuarantinedFile,
    initializedFresh,
    migrationsExecuted: executed,
  };
}

export function storeUploadedFileSafely(params: {
  uploadsDir: string;
  existingStoredFiles: StoredUploadEntry[];
  originalName: string;
  mimeType: string;
  ext: string;
  fileBuffer: Buffer;
}): { meta: StoredUploadEntry; deduplicated: boolean } {
  fs.mkdirSync(params.uploadsDir, { recursive: true });
  const sha256 = computeSha256(params.fileBuffer);
  const cleanOriginal = path.basename(params.originalName);

  // Content deduplication: reuse existing file on disk when SHA-256 + byte size match
  const existingMatch = params.existingStoredFiles.find((f) => {
    if (f.sha256 !== sha256 || f.size !== params.fileBuffer.length) return false;
    const candidatePath = path.resolve(params.uploadsDir, path.basename(f.diskName));
    return (
      candidatePath.startsWith(params.uploadsDir + path.sep) &&
      fs.existsSync(candidatePath)
    );
  });

  const storedFileId = `file-${crypto.randomUUID()}`;
  if (existingMatch) {
    return {
      deduplicated: true,
      meta: {
        id: storedFileId,
        originalName: cleanOriginal,
        mimeType: params.mimeType,
        size: params.fileBuffer.length,
        diskName: existingMatch.diskName,
        sha256,
        deduplicatedFromId: existingMatch.id,
        uploadedAt: new Date().toISOString(),
      },
    };
  }

  const safeDiskName = `${storedFileId}${params.ext}`;
  const resolvedPath = path.resolve(params.uploadsDir, safeDiskName);
  if (!resolvedPath.startsWith(params.uploadsDir + path.sep)) {
    throw new Error('Invalid upload target path');
  }
  atomicWriteBufferSync(resolvedPath, params.fileBuffer);

  return {
    deduplicated: false,
    meta: {
      id: storedFileId,
      originalName: cleanOriginal,
      mimeType: params.mimeType,
      size: params.fileBuffer.length,
      diskName: safeDiskName,
      sha256,
      deduplicatedFromId: null,
      uploadedAt: new Date().toISOString(),
    },
  };
}

export function getDiskStorageMetrics(params: {
  dataDir: string;
  dbFile: string;
  uploadsDir: string;
  backupsDir: string;
  storedFiles: StoredUploadEntry[];
}): DiskStorageMetrics {
  let dbFileBytes = 0;
  try {
    if (fs.existsSync(params.dbFile)) {
      dbFileBytes = fs.statSync(params.dbFile).size;
    }
  } catch {
    // ignore
  }

  let uploadsDiskBytes = 0;
  let uniqueDiskFilesCount = 0;
  try {
    if (fs.existsSync(params.uploadsDir)) {
      const uploadNames = fs.readdirSync(params.uploadsDir);
      for (const name of uploadNames) {
        if (name.includes('.tmp.')) continue;
        const p = path.resolve(params.uploadsDir, name);
        if (!p.startsWith(params.uploadsDir + path.sep)) continue;
        const st = fs.statSync(p);
        if (st.isFile()) {
          uploadsDiskBytes += st.size;
          uniqueDiskFilesCount++;
        }
      }
    }
  } catch {
    // ignore
  }

  const uploadsLogicalBytes = params.storedFiles.reduce(
    (sum, item) => sum + (Number(item?.size) || 0),
    0
  );
  const deduplicatedBytesSaved = Math.max(0, uploadsLogicalBytes - uploadsDiskBytes);

  const backups = listBackupSnapshots(params.backupsDir);
  const backupsTotalBytes = backups.reduce((sum, b) => sum + b.sizeBytes, 0);

  let diskTotalBytes: number | null = null;
  let diskFreeBytes: number | null = null;
  try {
    if (typeof fs.statfsSync === 'function') {
      const fsStats = fs.statfsSync(params.dataDir);
      const bsize = Number(fsStats.bsize || 4096);
      diskTotalBytes = Number(fsStats.blocks) * bsize;
      diskFreeBytes = Number(fsStats.bavail) * bsize;
    }
  } catch {
    // ignore on platforms without statfsSync
  }

  return {
    dbFileBytes,
    uploadsCount: params.storedFiles.length,
    uniqueDiskFilesCount,
    uploadsDiskBytes,
    uploadsLogicalBytes,
    deduplicatedBytesSaved,
    backupsCount: backups.length,
    backupsTotalBytes,
    diskTotalBytes,
    diskFreeBytes,
  };
}
