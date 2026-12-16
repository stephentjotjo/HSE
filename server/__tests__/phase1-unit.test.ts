import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {
  assertProductionSecuritySecrets,
  decryptJsonBlob,
  decryptStringCompact,
  encryptJsonBlob,
  encryptStringCompact,
  inspectEncryptedPayloadStatus,
  resolvePersistentSessionSecret,
  validateProductionSecuritySecrets,
} from '../crypto.ts';
import { AuthStateStore, type AuthStoreSqlAdapter } from '../authStore.ts';
import { DatabaseServiceError, withTenantTransaction } from '../../src/db/index.ts';
import {
  assertIsolatedTestDatabase,
  validateIsolatedTestDatabase,
} from '../testDbGuard.ts';

function createMockSqlAdapter(): AuthStoreSqlAdapter {
  const revoked = new Map<string, Date>();
  const rateLimits = new Map<
    string,
    { failureCount: number; lastAttemptAt: Date; lockedUntil: Date | null }
  >();
  const ephemeral = new Map<
    string,
    {
      purpose: '2FA_CHALLENGE' | 'SSE_TICKET';
      userId: string;
      tokenVersion: number;
      expiresAt: Date;
      consumedAt: Date | null;
    }
  >();

  return {
    isAvailable: () => true,
    async insertRevokedToken(jti, _userId, expiresAt) {
      revoked.set(jti, expiresAt);
    },
    async hasActiveRevokedToken(jti, now) {
      const exp = revoked.get(jti);
      return Boolean(exp && exp.getTime() > now.getTime());
    },
    async getRateLimitRow(limitKey) {
      return rateLimits.get(limitKey) ?? null;
    },
    async upsertRateLimitFailure({ limitKey, maxAttempts, windowMs, lockoutMs, now }) {
      const prev = rateLimits.get(limitKey);
      const prevCount =
        prev && now.getTime() - prev.lastAttemptAt.getTime() <= windowMs
          ? prev.failureCount
          : 0;
      const nextCount = prevCount + 1;
      const locked = nextCount >= maxAttempts;
      const lockedUntil = locked ? new Date(now.getTime() + lockoutMs) : null;
      rateLimits.set(limitKey, { failureCount: nextCount, lastAttemptAt: now, lockedUntil });
      return {
        locked,
        remainingAttempts: locked ? 0 : Math.max(0, maxAttempts - nextCount),
        retryAfterSec: locked ? Math.ceil(lockoutMs / 1000) : 0,
      };
    },
    async deleteRateLimitRow(limitKey) {
      rateLimits.delete(limitKey);
    },
    async insertEphemeralToken({ tokenId, purpose, userId, tokenVersion, expiresAt }) {
      ephemeral.set(tokenId, { purpose, userId, tokenVersion, expiresAt, consumedAt: null });
    },
    async consumeSseTicketAtomic(tokenId, now) {
      const row = ephemeral.get(tokenId);
      if (
        !row ||
        row.purpose !== 'SSE_TICKET' ||
        row.consumedAt !== null ||
        row.expiresAt.getTime() <= now.getTime()
      ) {
        return null;
      }
      row.consumedAt = now;
      return { uid: row.userId, tv: row.tokenVersion };
    },
    async isChallengeConsumed(jti) {
      const row = ephemeral.get(jti);
      return Boolean(row && row.purpose === '2FA_CHALLENGE' && row.consumedAt !== null);
    },
    async consumeChallengeAtomic(jti, userId, expiresAt) {
      if (ephemeral.has(jti)) return false;
      ephemeral.set(jti, {
        purpose: '2FA_CHALLENGE',
        userId,
        tokenVersion: 1,
        expiresAt,
        consumedAt: new Date(),
      });
      return true;
    },
    async pruneExpired(now, rateLimitWindowCutoff) {
      let deletedRevoked = 0;
      let deletedRateLimits = 0;
      let deletedEphemeral = 0;
      for (const [k, exp] of revoked.entries()) {
        if (exp.getTime() < now.getTime()) {
          revoked.delete(k);
          deletedRevoked += 1;
        }
      }
      for (const [k, row] of ephemeral.entries()) {
        if (row.expiresAt.getTime() < now.getTime()) {
          ephemeral.delete(k);
          deletedEphemeral += 1;
        }
      }
      for (const [k, row] of rateLimits.entries()) {
        if (
          (row.lockedUntil && row.lockedUntil.getTime() <= now.getTime()) ||
          (!row.lockedUntil && row.lastAttemptAt.getTime() < rateLimitWindowCutoff.getTime())
        ) {
          rateLimits.delete(k);
          deletedRateLimits += 1;
        }
      }
      return { deletedRevoked, deletedRateLimits, deletedEphemeral };
    },
  };
}

describe('Phase 1 Security Hardening — Offline Unit Verification', () => {
  it('enforces strict production secret validation and key separation', () => {
    const missingProd = validateProductionSecuritySecrets({ NODE_ENV: 'production' } as NodeJS.ProcessEnv);
    assert.equal(missingProd.ok, false);
    assert.ok(missingProd.errors.some((e) => e.includes('SESSION_SECRET')));
    assert.ok(missingProd.errors.some((e) => e.includes('BANK_ENCRYPTION_KEY')));

    assert.throws(() =>
      assertProductionSecuritySecrets({
        NODE_ENV: 'production',
        SESSION_SECRET: 'change-me-in-production-placeholder-key',
        BANK_ENCRYPTION_KEY: 'a'.repeat(48),
      } as NodeJS.ProcessEnv)
    );

    const sameKeyCheck = validateProductionSecuritySecrets({
      NODE_ENV: 'production',
      SESSION_SECRET: '9c61f84d1e2b3c4d5e6f708192a3b4c5d6e7f80910213243',
      BANK_ENCRYPTION_KEY: '9c61f84d1e2b3c4d5e6f708192a3b4c5d6e7f80910213243',
    } as NodeJS.ProcessEnv);
    assert.equal(sameKeyCheck.ok, false);
    assert.ok(sameKeyCheck.errors.some((e) => e.includes('distinct from SESSION_SECRET')));

    assert.throws(() =>
      resolvePersistentSessionSecret(path.join(os.tmpdir(), 'thor-sec-test'), {
        NODE_ENV: 'production',
      } as NodeJS.ProcessEnv)
    );

    const validProd = assertProductionSecuritySecrets({
      NODE_ENV: 'production',
      SESSION_SECRET: '9c61f84d1e2b3c4d5e6f708192a3b4c5d6e7f80910213243',
      BANK_ENCRYPTION_KEY: '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f7081',
      BANK_ENCRYPTION_KEY_ID: 'v2',
    } as NodeJS.ProcessEnv);
    assert.equal(validProd.ok, true);
    assert.equal(validProd.activeBankKeyId, 'v2');

    const devFallback = validateProductionSecuritySecrets({ NODE_ENV: 'development' } as NodeJS.ProcessEnv);
    assert.equal(devFallback.ok, true);
  });

  it('encrypts with versioned keys and maintains backward compatibility with legacy & previous keys', () => {
    const legacySessionSecret = 'legacy_session_secret_value_at_least_32_chars_long';
    const v1BankKey = 'v1_bank_encryption_key_at_least_32_characters_long';
    const v2BankKey = 'v2_bank_encryption_key_at_least_32_characters_long';

    // 1. Legacy compact & JSON ciphertexts produced with SESSION_SECRET only
    const legacyCompact = encryptStringCompact('62849103752', '', {
      SESSION_SECRET: legacySessionSecret,
    } as NodeJS.ProcessEnv);
    assert.equal(legacyCompact.split('.').length, 3);

    const legacyJson = encryptJsonBlob('tok_pf_legacy_01', '', {
      SESSION_SECRET: legacySessionSecret,
    } as NodeJS.ProcessEnv);
    assert.equal(legacyJson.v, undefined);

    // 2. Versioned v1 compact & JSON ciphertexts
    const v1Compact = encryptStringCompact('4001928374', '', {
      BANK_ENCRYPTION_KEY: v1BankKey,
      BANK_ENCRYPTION_KEY_ID: 'v1',
    } as NodeJS.ProcessEnv);
    assert.ok(v1Compact.startsWith('v2.v1.'));

    // 3. After rotating to v2, previous/legacy records still decrypt cleanly
    const rotatedEnv = {
      NODE_ENV: 'production',
      SESSION_SECRET: legacySessionSecret,
      BANK_ENCRYPTION_KEY: v2BankKey,
      BANK_ENCRYPTION_KEY_ID: 'v2',
      BANK_ENCRYPTION_KEY_PREVIOUS: v1BankKey,
      BANK_ENCRYPTION_KEYS: JSON.stringify({ v1: v1BankKey, v2: v2BankKey }),
    } as unknown as NodeJS.ProcessEnv;

    const v2Compact = encryptStringCompact('1009928371', '', rotatedEnv);
    assert.ok(v2Compact.startsWith('v2.v2.'));

    assert.equal(decryptStringCompact(v2Compact, '', rotatedEnv), '1009928371');
    assert.equal(decryptStringCompact(v1Compact, '', rotatedEnv), '4001928374');
    assert.equal(decryptStringCompact(legacyCompact, '', rotatedEnv), '62849103752');
    assert.equal(decryptJsonBlob(legacyJson, '', rotatedEnv), 'tok_pf_legacy_01');

    // 4. Unrecoverable historical ciphertext is flagged safely without exposing plaintext or keys
    const unknownKeyCipher = encryptStringCompact('9988776655', '', {
      BANK_ENCRYPTION_KEY: 'completely_different_lost_key_minimum_32_chars',
    } as NodeJS.ProcessEnv);
    const inspectionLost = inspectEncryptedPayloadStatus({ compact: unknownKeyCipher }, '', rotatedEnv);
    assert.equal(inspectionLost.present, true);
    assert.equal(inspectionLost.decryptable, false);

    const inspectionOk = inspectEncryptedPayloadStatus({ compact: v2Compact }, '', rotatedEnv);
    assert.equal(inspectionOk.present, true);
    assert.equal(inspectionOk.decryptable, true);
    assert.equal(inspectionOk.format, 'v2');
    assert.equal(inspectionOk.keyVersionId, 'v2');
  });

  it('persists revoked JTIs, rate limits, and single-use 2FA/SSE tokens across instances', async () => {
    const sharedAdapter = createMockSqlAdapter();
    const instanceA = new AuthStateStore(sharedAdapter);
    const instanceB = new AuthStateStore(sharedAdapter);

    // Revocation on Instance A must reject token on Instance B
    await instanceA.revokeTokenJti('jti-shared-1', Date.now() + 60_000, 'user-1');
    assert.equal(await instanceB.isTokenRevoked('jti-shared-1'), true);
    assert.equal(await instanceB.isTokenRevoked('jti-other'), false);

    // Rate limit failures accumulate across instances A and B
    const rateKey = 'login:127.0.0.1:test@co.za';
    await instanceA.recordAuthFailure(rateKey, 3, 60_000);
    await instanceB.recordAuthFailure(rateKey, 3, 60_000);
    const third = await instanceA.recordAuthFailure(rateKey, 3, 60_000);
    assert.equal(third.locked, true);
    assert.equal((await instanceB.checkAuthRateLimit(rateKey)).blocked, true);

    await instanceB.clearAuthFailures(rateKey);
    assert.equal((await instanceA.checkAuthRateLimit(rateKey)).blocked, false);

    // Single-use SSE ticket created on A is atomically consumed once on B
    await instanceA.createSseTicket('raw-sse-secret-ticket-1234', 'user-1', 2, 30_000);
    const firstConsume = await instanceB.consumeSseTicket('raw-sse-secret-ticket-1234');
    assert.deepEqual(firstConsume, { uid: 'user-1', tv: 2 });
    const replayConsume = await instanceA.consumeSseTicket('raw-sse-secret-ticket-1234');
    assert.equal(replayConsume, null);

    // Single-use 2FA challenge JTI cannot be replayed across instances
    assert.equal(await instanceB.isTwoFactorChallengeConsumed('2fa-jti-1'), false);
    const first2fa = await instanceA.consumeTwoFactorChallenge('2fa-jti-1', 'user-1', Date.now() + 60_000);
    assert.equal(first2fa, true);
    assert.equal(await instanceB.isTwoFactorChallengeConsumed('2fa-jti-1'), true);
    const replay2fa = await instanceB.consumeTwoFactorChallenge('2fa-jti-1', 'user-1', Date.now() + 60_000);
    assert.equal(replay2fa, false);
  });

  it('gracefully falls back on PostgreSQL 42P01 pre-migration unless AUTH_STORE_STRICT=true', async () => {
    const missingTableError = Object.assign(new Error('relation "revoked_tokens" does not exist'), {
      code: '42P01',
    });
    const unmigratedAdapter = createMockSqlAdapter();
    unmigratedAdapter.insertRevokedToken = async () => {
      throw missingTableError;
    };
    unmigratedAdapter.hasActiveRevokedToken = async () => {
      throw missingTableError;
    };

    const prevStrict = process.env.AUTH_STORE_STRICT;
    delete process.env.AUTH_STORE_STRICT;
    try {
      const store = new AuthStateStore(unmigratedAdapter);
      await store.revokeTokenJti('jti-fallback-1', Date.now() + 30_000);
      assert.equal(store.getMode(), 'memory-fallback');
      assert.equal(await store.isTokenRevoked('jti-fallback-1'), true);

      process.env.AUTH_STORE_STRICT = 'true';
      const strictStore = new AuthStateStore(unmigratedAdapter);
      await assert.rejects(
        () => strictStore.revokeTokenJti('jti-strict-1', Date.now() + 30_000),
        /does not exist/
      );
    } finally {
      if (prevStrict === undefined) delete process.env.AUTH_STORE_STRICT;
      else process.env.AUTH_STORE_STRICT = prevStrict;
    }
  });

  it('fails closed in withTenantTransaction when companyId is missing or invalid', async () => {
    await assert.rejects(
      () => withTenantTransaction('', 'unitEmptyTenant', async () => 'bad'),
      (err: unknown) => err instanceof DatabaseServiceError && err.statusCode === 400
    );
    await assert.rejects(
      () => withTenantTransaction('   ', 'unitBlankTenant', async () => 'bad'),
      (err: unknown) => err instanceof DatabaseServiceError && err.statusCode === 400
    );
    await assert.rejects(
      () => withTenantTransaction(null as unknown as string, 'unitNullTenant', async () => 'bad'),
      (err: unknown) => err instanceof DatabaseServiceError && err.statusCode === 400
    );
    await assert.rejects(
      () => withTenantTransaction('c'.repeat(129), 'unitLongTenant', async () => 'bad'),
      (err: unknown) => err instanceof DatabaseServiceError && err.statusCode === 400
    );
  });

  it('blocks integration tests from targeting production or Cloud SQL databases', () => {
    const blockedProdDb = validateIsolatedTestDatabase({
      NODE_ENV: 'test',
      SQL_HOST: '127.0.0.1',
      SQL_USER: 'ai_studio_app_user',
      SQL_DB_NAME: 'cloud_sql_development_database',
    } as NodeJS.ProcessEnv);
    assert.equal(blockedProdDb.ok, false);
    assert.ok(blockedProdDb.reasons.some((r) => r.includes('cloud_sql_development_database')));

    const blockedProdEnv = validateIsolatedTestDatabase({
      NODE_ENV: 'production',
      SQL_HOST: '127.0.0.1',
      SQL_USER: 'thor_test_app',
      SQL_DB_NAME: 'thor_iso_test',
    } as NodeJS.ProcessEnv);
    assert.equal(blockedProdEnv.ok, false);

    const blockedCloudSqlSocket = validateIsolatedTestDatabase({
      NODE_ENV: 'test',
      SQL_HOST: '/cloudsql/refined-yarn-pbvhw:europe-west2:ai-studio-b0473b7e',
      SQL_USER: 'thor_test_app',
      SQL_DB_NAME: 'thor_iso_test',
    } as NodeJS.ProcessEnv);
    assert.equal(blockedCloudSqlSocket.ok, false);

    const validIsolated = assertIsolatedTestDatabase({
      NODE_ENV: 'test',
      SQL_HOST: '127.0.0.1',
      SQL_USER: 'thor_test_app',
      SQL_DB_NAME: 'thor_iso_test',
    } as NodeJS.ProcessEnv);
    assert.equal(validIsolated.ok, true);
    assert.equal(validIsolated.dbName, 'thor_iso_test');
  });
});
