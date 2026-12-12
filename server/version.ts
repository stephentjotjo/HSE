export const APP_VERSION = '1.1.0';
export const SCHEMA_VERSION = 2;
export const MIN_COMPATIBLE_SCHEMA = 1;

export interface VersionReleaseNote {
  version: string;
  schemaVersion: number;
  releasedAt: string;
  highlights: string[];
}

export const VERSION_HISTORY: VersionReleaseNote[] = [
  {
    version: '1.1.0',
    schemaVersion: 2,
    releasedAt: '2026-12-11',
    highlights: [
      'Atomic write-ahead database persistence with fsync & rolling SHA-256 verified backups',
      'Automatic corruption quarantine and startup recovery from verified backup snapshots',
      'SHA-256 upload file deduplication and strict path confinement',
      'Versioned schema migration engine (v1 -> v2) with portable export & one-click restore',
      'Paginated cloud sync and Vite chunk splitting for high-volume multi-site deployments',
    ],
  },
  {
    version: '1.0.0',
    schemaVersion: 1,
    releasedAt: '2026-12-07',
    highlights: [
      '122 SA Construction Regulations 2014 SHE File workflow & admin review/comment ledger',
      'South African automated debit order billing, POPIA terms, and Owner payout settlement',
      'Cross-platform PWA installability for Windows 11, macOS, Android, and Linux',
    ],
  },
];

export interface BackupSnapshotMeta {
  fileName: string;
  createdAt: string;
  reason: string;
  appVersion: string;
  schemaVersion: number;
  sizeBytes: number;
  checksumSha256: string;
  checksumValid: boolean;
}

export interface PortableBackupEnvelope {
  format: 'thor-iso-backup-v1';
  appVersion: string;
  schemaVersion: number;
  exportedAt: string;
  reason: string;
  checksumSha256: string;
  database: Record<string, unknown>;
}
