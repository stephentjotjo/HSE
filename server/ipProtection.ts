import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  IP_RIGHTS_METADATA,
  IP_STATUTE_REGISTRY,
} from '../src/data/intellectualPropertyNotice.ts';
import { APP_VERSION, SCHEMA_VERSION } from './version.ts';

export interface DigitalIpAttestation {
  productName: string;
  appVersion: string;
  schemaVersion: number;
  rightsHolder: string;
  contactEmail: string;
  copyrightNotice: string;
  licenseType: string;
  primaryJurisdiction: string;
  internationalScope: string;
  codeFingerprintSha256: string;
  protectedFilesCount: number;
  protectedFileHashes: Record<string, string>;
  digitalProtectionsActive: string[];
  applicableStatutes: typeof IP_STATUTE_REGISTRY;
  attestationSignatureHmac: string;
  generatedAt: string;
}

const PROTECTED_CORE_FILES = [
  'package.json',
  'LICENSE',
  'server.ts',
  'server/version.ts',
  'server/storageEngine.ts',
  'server/ipProtection.ts',
  'src/data/southAfricaLegalTerms.ts',
  'src/data/intellectualPropertyNotice.ts',
  'src/data/sheRequirements.ts',
  'src/lib/cloudSync.ts',
  'src/lib/firebase.ts',
];

let cachedAttestation: { fingerprint: string; fileHashes: Record<string, string> } | null = null;

export function computeCodebaseProvenance(rootDir: string): {
  codeFingerprintSha256: string;
  protectedFileHashes: Record<string, string>;
} {
  if (cachedAttestation) {
    return {
      codeFingerprintSha256: cachedAttestation.fingerprint,
      protectedFileHashes: cachedAttestation.fileHashes,
    };
  }

  const fileHashes: Record<string, string> = {};
  const masterHash = crypto.createHash('sha256');
  masterHash.update(`${IP_RIGHTS_METADATA.copyrightNotice}|${APP_VERSION}|`);

  for (const rel of PROTECTED_CORE_FILES) {
    const absPath = path.resolve(rootDir, rel);
    if (!absPath.startsWith(rootDir + path.sep) || !fs.existsSync(absPath)) {
      continue;
    }
    try {
      const content = fs.readFileSync(absPath);
      const fileDigest = crypto.createHash('sha256').update(content).digest('hex');
      fileHashes[rel] = fileDigest;
      masterHash.update(`${rel}:${fileDigest};`);
    } catch {
      // skip unreadable file safely
    }
  }

  const fingerprint = masterHash.digest('hex');
  cachedAttestation = { fingerprint, fileHashes };
  return {
    codeFingerprintSha256: fingerprint,
    protectedFileHashes: fileHashes,
  };
}

export function buildDigitalIpAttestation(
  rootDir: string,
  signingSecret: string
): DigitalIpAttestation {
  const { codeFingerprintSha256, protectedFileHashes } = computeCodebaseProvenance(rootDir);
  const generatedAt = new Date().toISOString();

  const canonicalPayload = JSON.stringify({
    productName: IP_RIGHTS_METADATA.productName,
    appVersion: APP_VERSION,
    schemaVersion: SCHEMA_VERSION,
    rightsHolder: IP_RIGHTS_METADATA.rightsHolder,
    contactEmail: IP_RIGHTS_METADATA.contactEmail,
    codeFingerprintSha256,
    generatedAt,
  });

  const attestationSignatureHmac = crypto
    .createHmac('sha256', signingSecret)
    .update(`thor-ip:${canonicalPayload}`)
    .digest('hex');

  return {
    productName: IP_RIGHTS_METADATA.productName,
    appVersion: APP_VERSION,
    schemaVersion: SCHEMA_VERSION,
    rightsHolder: IP_RIGHTS_METADATA.rightsHolder,
    contactEmail: IP_RIGHTS_METADATA.contactEmail,
    copyrightNotice: IP_RIGHTS_METADATA.copyrightNotice,
    licenseType: IP_RIGHTS_METADATA.licenseType,
    primaryJurisdiction: IP_RIGHTS_METADATA.primaryJurisdiction,
    internationalScope: IP_RIGHTS_METADATA.internationalScope,
    codeFingerprintSha256,
    protectedFilesCount: Object.keys(protectedFileHashes).length,
    protectedFileHashes,
    digitalProtectionsActive: [
      'Production JS source maps disabled (no unminified TypeScript exposure in dist/)',
      'SHA-256 codebase provenance sealing across core modules & statutory datasets',
      'HMAC-SHA256 cryptographic attestation & signed Master Ownership IP certificate',
      'WIPO Art 12 / DMCA Sec 1202 HTTP Rights Management Information (RMI) response headers',
      'Strict server-side RBAC, scrypt password hashing, TOTP 2FA & AES-256-GCM banking encryption',
      'Atomic disk persistence & SHA-256 verified backup archives against tampering',
    ],
    applicableStatutes: IP_STATUTE_REGISTRY,
    attestationSignatureHmac,
    generatedAt,
  };
}

export function formatIpCertificateText(att: DigitalIpAttestation): string {
  const lines = [
    '================================================================================',
    'DIGITAL OWNERSHIP, COPYRIGHT & CODE PROVENANCE CERTIFICATE',
    '================================================================================',
    `Platform / Work  : ${att.productName} (v${att.appVersion} / Schema v${att.schemaVersion})`,
    `Rights Holder    : ${att.rightsHolder} <${att.contactEmail}>`,
    `Copyright Notice : ${att.copyrightNotice}`,
    `License Status   : ${att.licenseType}`,
    `Primary Law      : ${att.primaryJurisdiction}`,
    `Intl Scope       : ${att.internationalScope}`,
    `Issued At (UTC)  : ${att.generatedAt}`,
    '',
    'CRYPTOGRAPHIC CODEBASE FINGERPRINT (SHA-256):',
    `  ${att.codeFingerprintSha256}`,
    'HMAC-SHA256 RIGHTS ATTESTATION SIGNATURE:',
    `  ${att.attestationSignatureHmac}`,
    '',
    'ACTIVE DIGITAL TECHNOLOGICAL PROTECTION MEASURES (TPM):',
    ...att.digitalProtectionsActive.map((item) => `  [x] ${item}`),
    '',
    'APPLICABLE SOUTH AFRICAN & INTERNATIONAL STATUTES:',
    ...att.applicableStatutes.flatMap((st) => [
      `  * [${st.jurisdiction}] ${st.statute}`,
      `    Scope   : ${st.scope}`,
      `    Remedies: ${st.remedies}`,
    ]),
    '',
    'SEALED CORE MODULE SHA-256 CHECKSUMS:',
    ...Object.entries(att.protectedFileHashes).map(
      ([file, hash]) => `  - ${file.padEnd(42, ' ')} ${hash}`
    ),
    '================================================================================',
  ];
  return lines.join('\n');
}
