import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface EncryptedBlob {
  iv: string;
  authTag: string;
  ciphertext: string;
  [key: string]: string;
}

export interface ProductionSecretValidationResult {
  ok: boolean;
  mode: 'production' | 'development';
  errors: string[];
  warnings: string[];
  activeBankKeyId: string;
  configuredBankKeyIds: string[];
}

export interface EncryptedPayloadInspection {
  present: boolean;
  decryptable: boolean;
  format: 'v2' | 'legacy-compact' | 'legacy-json' | 'none' | 'unknown';
  keyVersionId: string | null;
}

const KNOWN_WEAK_SECRET_PATTERNS = [
  'change-me',
  'changeme',
  'placeholder',
  'dev-test-secret',
  'test-session-secret',
  'secret-key',
  'your-secret',
  'example',
];

function isWeakSecretValue(secret: string): boolean {
  const lower = secret.trim().toLowerCase();
  if (lower.length < 32) return true;
  if (KNOWN_WEAK_SECRET_PATTERNS.some((p) => lower.includes(p))) return true;
  return false;
}

export function validateProductionSecuritySecrets(
  env: NodeJS.ProcessEnv = process.env
): ProductionSecretValidationResult {
  const isProd = env.NODE_ENV === 'production';
  const sessionSecret = (env.SESSION_SECRET || '').trim();
  const bankKey = (env.BANK_ENCRYPTION_KEY || '').trim();
  const bankKeyId = (env.BANK_ENCRYPTION_KEY_ID || '').trim();
  const bankKeysJson = (env.BANK_ENCRYPTION_KEYS || '').trim();
  const errors: string[] = [];
  const warnings: string[] = [];

  if (bankKeyId && !/^[A-Za-z0-9_-]{1,32}$/.test(bankKeyId)) {
    errors.push('BANK_ENCRYPTION_KEY_ID must match ^[A-Za-z0-9_-]{1,32}$.');
  }

  let parsedKeyRing: Record<string, string> = {};
  if (bankKeysJson) {
    try {
      const parsed = JSON.parse(bankKeysJson) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        errors.push('BANK_ENCRYPTION_KEYS must be a JSON object mapping keyVersionId -> secret.');
      } else {
        for (const [kid, val] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof val !== 'string' || !val.trim()) {
            errors.push(`BANK_ENCRYPTION_KEYS["${kid}"] must be a non-empty string.`);
          } else {
            parsedKeyRing[kid] = val.trim();
          }
        }
      }
    } catch {
      errors.push('BANK_ENCRYPTION_KEYS contains invalid JSON.');
    }
  }

  const resolvedActiveBankKey =
    bankKey || (bankKeyId && parsedKeyRing[bankKeyId]) || Object.values(parsedKeyRing)[0] || '';
  const activeKid = bankKeyId || (resolvedActiveBankKey ? 'v1' : 'legacy');
  const configuredIds = Array.from(
    new Set([
      ...(resolvedActiveBankKey ? [activeKid] : []),
      ...Object.keys(parsedKeyRing),
    ])
  );

  if (isProd) {
    if (!sessionSecret) {
      errors.push('SESSION_SECRET is required in production (generate with openssl rand -hex 32).');
    } else if (isWeakSecretValue(sessionSecret)) {
      errors.push(
        'SESSION_SECRET must be at least 32 characters of high-entropy random data in production.'
      );
    }

    if (!resolvedActiveBankKey) {
      errors.push(
        'BANK_ENCRYPTION_KEY (or BANK_ENCRYPTION_KEYS) is required in production and must be independent from SESSION_SECRET.'
      );
    } else if (isWeakSecretValue(resolvedActiveBankKey)) {
      errors.push(
        'BANK_ENCRYPTION_KEY must be at least 32 characters of high-entropy random data in production.'
      );
    } else if (sessionSecret && resolvedActiveBankKey === sessionSecret) {
      errors.push(
        'BANK_ENCRYPTION_KEY must be distinct from SESSION_SECRET for key separation in production.'
      );
    }

    if (!(env.MASTER_OWNER_PASSWORD || '').trim() && env.ALLOW_GOOGLE_ONLY_MASTER !== 'true') {
      warnings.push(
        'MASTER_OWNER_PASSWORD is not set; Master Owner must use Google Sign-In or claimed DB password.'
      );
    }
  } else {
    if (!bankKey && !bankKeysJson) {
      warnings.push(
        'BANK_ENCRYPTION_KEY is not set in non-production mode; using development fallback key.'
      );
    }
  }

  return {
    ok: errors.length === 0,
    mode: isProd ? 'production' : 'development',
    errors,
    warnings,
    activeBankKeyId: activeKid,
    configuredBankKeyIds: configuredIds,
  };
}

export function assertProductionSecuritySecrets(
  env: NodeJS.ProcessEnv = process.env
): ProductionSecretValidationResult {
  const result = validateProductionSecuritySecrets(env);
  if (result.mode === 'production' && !result.ok) {
    throw new Error(
      `[Security Config] Production security secret validation failed:\n - ${result.errors.join('\n - ')}`
    );
  }
  return result;
}

export function resolvePersistentSessionSecret(
  dataDir: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const fromEnv = (env.SESSION_SECRET || '').trim();
  if (env.NODE_ENV === 'production') {
    if (isWeakSecretValue(fromEnv)) {
      throw new Error(
        'Missing or weak SESSION_SECRET in production environment (must be >= 32 characters; file fallback disabled in production).'
      );
    }
    return fromEnv;
  }

  if (fromEnv.length >= 16) return fromEnv;
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const secretFile = path.resolve(dataDir, '.session-secret');
    if (fs.existsSync(secretFile)) {
      const stored = fs.readFileSync(secretFile, 'utf8').trim();
      if (stored.length >= 32) return stored;
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(secretFile, generated, { mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

const EPHEMERAL_FALLBACK_KEY = crypto.randomBytes(32).toString('hex');

interface KeyRingEntry {
  kid: string;
  key: Buffer;
  source: string;
}

function deriveKeyBuffer(rawSecret: string): Buffer {
  return crypto.createHash('sha256').update(`thor-bank:${rawSecret}`).digest();
}

function parseKeyRingEnv(env: NodeJS.ProcessEnv): Array<{ kid: string; secret: string }> {
  const raw = (env.BANK_ENCRYPTION_KEYS || '').trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    const entries: Array<{ kid: string; secret: string }> = [];
    for (const [kid, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof val === 'string' && val.trim().length > 0 && /^[A-Za-z0-9_-]{1,32}$/.test(kid)) {
        entries.push({ kid, secret: val.trim() });
      }
    }
    return entries;
  } catch {
    return [];
  }
}

export function getActiveBankKeyConfig(
  sessionSecretFallback = '',
  env: NodeJS.ProcessEnv = process.env
): { kid: string; key: Buffer; hasDedicatedBankKey: boolean } {
  const directKey = (env.BANK_ENCRYPTION_KEY || '').trim();
  const explicitKid = (env.BANK_ENCRYPTION_KEY_ID || '').trim();
  const keyRing = parseKeyRingEnv(env);

  if (directKey) {
    return {
      kid: explicitKid && /^[A-Za-z0-9_-]{1,32}$/.test(explicitKid) ? explicitKid : 'v1',
      key: deriveKeyBuffer(directKey),
      hasDedicatedBankKey: true,
    };
  }

  if (keyRing.length > 0) {
    const chosen =
      (explicitKid ? keyRing.find((k) => k.kid === explicitKid) : undefined) ||
      keyRing[keyRing.length - 1];
    return {
      kid: chosen.kid,
      key: deriveKeyBuffer(chosen.secret),
      hasDedicatedBankKey: true,
    };
  }

  const legacySecret = (env.SESSION_SECRET || '').trim() || sessionSecretFallback.trim();
  if (!legacySecret) {
    if (env.NODE_ENV === 'production') {
      throw new Error(
        'Missing BANK_ENCRYPTION_KEY or SESSION_SECRET in production environment.'
      );
    }
    return {
      kid: 'dev-ephemeral',
      key: deriveKeyBuffer(EPHEMERAL_FALLBACK_KEY),
      hasDedicatedBankKey: false,
    };
  }

  return {
    kid: 'legacy-session',
    key: deriveKeyBuffer(legacySecret),
    hasDedicatedBankKey: false,
  };
}

export function resolveDecryptionCandidateKeys(
  sessionSecretFallback = '',
  preferredKid?: string | null,
  env: NodeJS.ProcessEnv = process.env
): KeyRingEntry[] {
  const candidates: KeyRingEntry[] = [];
  const seenKeyHex = new Set<string>();

  const pushCandidate = (kid: string, rawSecret: string, source: string) => {
    const clean = rawSecret.trim();
    if (!clean) return;
    const key = deriveKeyBuffer(clean);
    const hex = key.toString('hex');
    if (seenKeyHex.has(hex)) return;
    seenKeyHex.add(hex);
    candidates.push({ kid, key, source });
  };

  const directKey = (env.BANK_ENCRYPTION_KEY || '').trim();
  const explicitKid = (env.BANK_ENCRYPTION_KEY_ID || '').trim() || 'v1';
  const keyRing = parseKeyRingEnv(env);
  const previousKeysRaw = (env.BANK_ENCRYPTION_KEY_PREVIOUS || '').trim();

  // If ciphertext specifies a key version ID, prioritize matching key entries first
  if (preferredKid) {
    if (directKey && preferredKid === explicitKid) {
      pushCandidate(explicitKid, directKey, 'BANK_ENCRYPTION_KEY');
    }
    for (const entry of keyRing) {
      if (entry.kid === preferredKid) {
        pushCandidate(entry.kid, entry.secret, 'BANK_ENCRYPTION_KEYS');
      }
    }
  }

  if (directKey) {
    pushCandidate(explicitKid, directKey, 'BANK_ENCRYPTION_KEY');
  }
  for (const entry of [...keyRing].reverse()) {
    pushCandidate(entry.kid, entry.secret, 'BANK_ENCRYPTION_KEYS');
  }
  if (previousKeysRaw) {
    // Supports either a single previous key or comma-separated historical keys
    for (const [idx, seg] of previousKeysRaw.split(',').entries()) {
      pushCandidate(`prev-${idx + 1}`, seg, 'BANK_ENCRYPTION_KEY_PREVIOUS');
    }
  }

  // Backward-compatible legacy fallback for records encrypted before BANK_ENCRYPTION_KEY separation
  if ((env.SESSION_SECRET || '').trim()) {
    pushCandidate('legacy-env-session', env.SESSION_SECRET!, 'SESSION_SECRET');
  }
  if (sessionSecretFallback.trim()) {
    pushCandidate('legacy-fallback-session', sessionSecretFallback, 'sessionSecretFallback');
  }

  if (candidates.length === 0) {
    if (env.NODE_ENV === 'production') {
      throw new Error(
        'Missing BANK_ENCRYPTION_KEY or SESSION_SECRET in production environment.'
      );
    }
    pushCandidate('dev-ephemeral', EPHEMERAL_FALLBACK_KEY, 'EPHEMERAL_FALLBACK_KEY');
  } else if (env.NODE_ENV !== 'production') {
    pushCandidate('dev-ephemeral', EPHEMERAL_FALLBACK_KEY, 'EPHEMERAL_FALLBACK_KEY');
  }

  return candidates;
}

export function deriveEncryptionKey(
  sessionSecretFallback = '',
  env: NodeJS.ProcessEnv = process.env
): Buffer {
  return getActiveBankKeyConfig(sessionSecretFallback, env).key;
}

function decryptAesGcmParts(
  iv: Buffer,
  authTag: Buffer,
  encrypted: Buffer,
  candidates: KeyRingEntry[]
): { plainText: string; usedKid: string } | null {
  for (const candidate of candidates) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', candidate.key, iv);
      decipher.setAuthTag(authTag);
      const plainText = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
      return { plainText, usedKid: candidate.kid };
    } catch {
      // Try next historical/fallback key
    }
  }
  return null;
}

export function encryptStringCompact(
  plainText: string,
  sessionSecretFallback = '',
  env: NodeJS.ProcessEnv = process.env
): string {
  const iv = crypto.randomBytes(12);
  const { kid, key, hasDedicatedBankKey } = getActiveBankKeyConfig(sessionSecretFallback, env);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const compactPayload = `${iv.toString('base64url')}.${authTag.toString('base64url')}.${encrypted.toString('base64url')}`;
  if (hasDedicatedBankKey) {
    return `v2.${kid}.${compactPayload}`;
  }
  return compactPayload;
}

export function decryptStringCompact(
  cipherText: string | null | undefined,
  sessionSecretFallback = '',
  env: NodeJS.ProcessEnv = process.env
): string {
  if (!cipherText) return '';
  try {
    const parts = cipherText.split('.');
    if (parts.length === 5 && parts[0] === 'v2') {
      const kid = parts[1];
      const iv = Buffer.from(parts[2], 'base64url');
      const authTag = Buffer.from(parts[3], 'base64url');
      const encrypted = Buffer.from(parts[4], 'base64url');
      const candidates = resolveDecryptionCandidateKeys(sessionSecretFallback, kid, env);
      return decryptAesGcmParts(iv, authTag, encrypted, candidates)?.plainText ?? '';
    }
    if (parts.length !== 3) return '';
    const iv = Buffer.from(parts[0], 'base64url');
    const authTag = Buffer.from(parts[1], 'base64url');
    const encrypted = Buffer.from(parts[2], 'base64url');
    const candidates = resolveDecryptionCandidateKeys(sessionSecretFallback, null, env);
    return decryptAesGcmParts(iv, authTag, encrypted, candidates)?.plainText ?? '';
  } catch {
    return '';
  }
}

export function encryptJsonBlob(
  plainText: string,
  sessionSecretFallback = '',
  env: NodeJS.ProcessEnv = process.env
): EncryptedBlob {
  const iv = crypto.randomBytes(12);
  const { kid, key, hasDedicatedBankKey } = getActiveBankKeyConfig(sessionSecretFallback, env);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    ...(hasDedicatedBankKey ? { v: '2', kid } : {}),
    iv: iv.toString('base64url'),
    authTag: authTag.toString('base64url'),
    ciphertext: encrypted.toString('base64url'),
  };
}

export function decryptJsonBlob(
  blob: EncryptedBlob | Record<string, string> | null | undefined,
  sessionSecretFallback = '',
  env: NodeJS.ProcessEnv = process.env
): string {
  if (!blob || !blob.iv || !blob.authTag || !blob.ciphertext) return '';
  try {
    const iv = Buffer.from(blob.iv, 'base64url');
    const authTag = Buffer.from(blob.authTag, 'base64url');
    const encrypted = Buffer.from(blob.ciphertext, 'base64url');
    const preferredKid = typeof blob.kid === 'string' ? blob.kid : null;
    const candidates = resolveDecryptionCandidateKeys(sessionSecretFallback, preferredKid, env);
    return decryptAesGcmParts(iv, authTag, encrypted, candidates)?.plainText ?? '';
  } catch {
    return '';
  }
}

/**
 * Inspects whether a stored bank/token payload can be decrypted with any configured key
 * without ever returning or logging the decrypted secret plaintext.
 */
export function inspectEncryptedPayloadStatus(
  payload: Record<string, string> | string | null | undefined,
  sessionSecretFallback = '',
  env: NodeJS.ProcessEnv = process.env
): EncryptedPayloadInspection {
  if (!payload) {
    return { present: false, decryptable: false, format: 'none', keyVersionId: null };
  }

  if (typeof payload === 'string') {
    const parts = payload.split('.');
    if (parts.length === 5 && parts[0] === 'v2') {
      const dec = decryptStringCompact(payload, sessionSecretFallback, env);
      return {
        present: true,
        decryptable: dec.length > 0,
        format: 'v2',
        keyVersionId: parts[1] || null,
      };
    }
    if (parts.length === 3) {
      const dec = decryptStringCompact(payload, sessionSecretFallback, env);
      return {
        present: true,
        decryptable: dec.length > 0,
        format: 'legacy-compact',
        keyVersionId: null,
      };
    }
    return { present: true, decryptable: false, format: 'unknown', keyVersionId: null };
  }

  if (typeof payload.compact === 'string') {
    return inspectEncryptedPayloadStatus(payload.compact, sessionSecretFallback, env);
  }

  if (payload.iv && payload.authTag && payload.ciphertext) {
    const dec = decryptJsonBlob(payload, sessionSecretFallback, env);
    const kid = typeof payload.kid === 'string' ? payload.kid : null;
    return {
      present: true,
      decryptable: dec.length > 0,
      format: payload.v === '2' ? 'v2' : 'legacy-json',
      keyVersionId: kid,
    };
  }

  return { present: true, decryptable: false, format: 'unknown', keyVersionId: null };
}

export function maskAccountNumber(accountNumber: string): string {
  const clean = accountNumber.replace(/\s+/g, '');
  const last4 = clean.slice(-4);
  const maskedLen = Math.max(4, clean.length - 4);
  return `${'•'.repeat(maskedLen)}${last4}`;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export function constantTimeEquals(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}
