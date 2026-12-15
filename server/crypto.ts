import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface EncryptedBlob {
  iv: string;
  authTag: string;
  ciphertext: string;
  [key: string]: string;
}

export function resolvePersistentSessionSecret(dataDir: string): string {
  const fromEnv = (process.env.SESSION_SECRET || '').trim();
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

export function deriveEncryptionKey(sessionSecretFallback = ''): Buffer {
  const rawSecret =
    (process.env.BANK_ENCRYPTION_KEY || '').trim() ||
    (process.env.SESSION_SECRET || '').trim() ||
    sessionSecretFallback ||
    'thor-ephemeral-dev-fallback';
  return crypto.createHash('sha256').update(`thor-bank:${rawSecret}`).digest();
}

export function encryptStringCompact(plainText: string, sessionSecretFallback = ''): string {
  const iv = crypto.randomBytes(12);
  const key = deriveEncryptionKey(sessionSecretFallback);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${authTag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptStringCompact(
  cipherText: string | null | undefined,
  sessionSecretFallback = ''
): string {
  if (!cipherText) return '';
  try {
    const parts = cipherText.split('.');
    if (parts.length !== 3) return '';
    const iv = Buffer.from(parts[0], 'base64url');
    const authTag = Buffer.from(parts[1], 'base64url');
    const encrypted = Buffer.from(parts[2], 'base64url');
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      deriveEncryptionKey(sessionSecretFallback),
      iv
    );
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

export function encryptJsonBlob(plainText: string, sessionSecretFallback = ''): EncryptedBlob {
  const iv = crypto.randomBytes(12);
  const key = deriveEncryptionKey(sessionSecretFallback);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64url'),
    authTag: authTag.toString('base64url'),
    ciphertext: encrypted.toString('base64url'),
  };
}

export function decryptJsonBlob(
  blob: EncryptedBlob | Record<string, string> | null | undefined,
  sessionSecretFallback = ''
): string {
  if (!blob || !blob.iv || !blob.authTag || !blob.ciphertext) return '';
  try {
    const iv = Buffer.from(blob.iv, 'base64url');
    const authTag = Buffer.from(blob.authTag, 'base64url');
    const encrypted = Buffer.from(blob.ciphertext, 'base64url');
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      deriveEncryptionKey(sessionSecretFallback),
      iv
    );
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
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
