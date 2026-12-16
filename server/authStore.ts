import crypto from 'node:crypto';
import { and, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import { db, isSqlConfigured, withPlatformTransaction } from '../src/db/index.ts';
import { authRateLimits, ephemeralAuthTokens, revokedTokens } from '../src/db/schema.ts';

export const DEFAULT_MAX_FAILED_AUTH_ATTEMPTS = 5;
export const DEFAULT_AUTH_LOCKOUT_MS = 15 * 60 * 1000;
export const DEFAULT_SSE_TICKET_TTL_MS = 45 * 1000;

export interface RateLimitCheckResult {
  blocked: boolean;
  retryAfterSec: number;
}

export interface RateLimitFailureResult {
  locked: boolean;
  remainingAttempts: number;
  retryAfterSec: number;
}

export interface SseTicketPrincipal {
  uid: string;
  tv: number;
}

export interface AuthStoreSqlAdapter {
  isAvailable(): boolean;
  insertRevokedToken(jti: string, userId: string | null, expiresAt: Date): Promise<void>;
  hasActiveRevokedToken(jti: string, now: Date): Promise<boolean>;
  getRateLimitRow(
    limitKey: string
  ): Promise<{ failureCount: number; lastAttemptAt: Date; lockedUntil: Date | null } | null>;
  upsertRateLimitFailure(params: {
    limitKey: string;
    maxAttempts: number;
    windowMs: number;
    lockoutMs: number;
    now: Date;
  }): Promise<RateLimitFailureResult>;
  deleteRateLimitRow(limitKey: string): Promise<void>;
  insertEphemeralToken(params: {
    tokenId: string;
    purpose: '2FA_CHALLENGE' | 'SSE_TICKET';
    userId: string;
    tokenVersion: number;
    expiresAt: Date;
  }): Promise<void>;
  consumeSseTicketAtomic(tokenId: string, now: Date): Promise<SseTicketPrincipal | null>;
  isChallengeConsumed(jti: string): Promise<boolean>;
  consumeChallengeAtomic(jti: string, userId: string, expiresAt: Date): Promise<boolean>;
  pruneExpired(
    now: Date,
    rateLimitWindowCutoff: Date
  ): Promise<{ deletedRevoked: number; deletedRateLimits: number; deletedEphemeral: number }>;
}

function hashSseTicket(rawTicket: string): string {
  return crypto.createHash('sha256').update(`sse-ticket:${rawTicket}`).digest('hex');
}

function extractPgErrorCode(err: unknown): string {
  let cur: unknown = err;
  for (let i = 0; i < 8 && typeof cur === 'object' && cur !== null; i += 1) {
    if ('code' in cur && (cur as { code?: unknown }).code) {
      return String((cur as { code?: unknown }).code);
    }
    cur = 'cause' in cur ? (cur as { cause?: unknown }).cause : null;
  }
  return '';
}

function createDrizzleAuthAdapter(): AuthStoreSqlAdapter {
  return {
    isAvailable: () => isSqlConfigured(),

    async insertRevokedToken(jti, userId, expiresAt) {
      await withPlatformTransaction('authStore.insertRevokedToken', async (tx) => {
        await tx
          .insert(revokedTokens)
          .values({
            jti,
            userId,
            expiresAt,
          })
          .onConflictDoUpdate({
            target: revokedTokens.jti,
            set: {
              expiresAt,
              revokedAt: new Date(),
            },
          });
      });
    },

    async hasActiveRevokedToken(jti, now) {
      return withPlatformTransaction('authStore.hasActiveRevokedToken', async (tx) => {
        const rows = await tx
          .select({ jti: revokedTokens.jti })
          .from(revokedTokens)
          .where(and(eq(revokedTokens.jti, jti), gt(revokedTokens.expiresAt, now)))
          .limit(1);
        return rows.length > 0;
      });
    },

    async getRateLimitRow(limitKey) {
      return withPlatformTransaction('authStore.getRateLimitRow', async (tx) => {
        const rows = await tx
          .select()
          .from(authRateLimits)
          .where(eq(authRateLimits.limitKey, limitKey))
          .limit(1);
        if (!rows[0]) return null;
        return {
          failureCount: rows[0].failureCount,
          lastAttemptAt: rows[0].lastAttemptAt,
          lockedUntil: rows[0].lockedUntil ?? null,
        };
      });
    },

    async upsertRateLimitFailure({ limitKey, maxAttempts, windowMs, lockoutMs, now }) {
      const windowCutoff = new Date(now.getTime() - windowMs);
      const lockUntil = new Date(now.getTime() + lockoutMs);

      return withPlatformTransaction('authStore.upsertRateLimitFailure', async (tx) => {
        const existing = await tx
          .select()
          .from(authRateLimits)
          .where(eq(authRateLimits.limitKey, limitKey))
          .limit(1);

        const prev = existing[0];
        const prevCount =
          prev && prev.lastAttemptAt.getTime() >= windowCutoff.getTime()
            ? prev.failureCount
            : 0;
        const nextCount = prevCount + 1;
        const locked = nextCount >= maxAttempts;
        const nextLockedUntil = locked ? lockUntil : null;

        await tx
          .insert(authRateLimits)
          .values({
            limitKey,
            failureCount: nextCount,
            lastAttemptAt: now,
            lockedUntil: nextLockedUntil,
          })
          .onConflictDoUpdate({
            target: authRateLimits.limitKey,
            set: {
              failureCount: nextCount,
              lastAttemptAt: now,
              lockedUntil: nextLockedUntil,
            },
          });

        if (locked) {
          return {
            locked: true,
            remainingAttempts: 0,
            retryAfterSec: Math.ceil(lockoutMs / 1000),
          };
        }
        return {
          locked: false,
          remainingAttempts: Math.max(0, maxAttempts - nextCount),
          retryAfterSec: 0,
        };
      });
    },

    async deleteRateLimitRow(limitKey) {
      await withPlatformTransaction('authStore.deleteRateLimitRow', async (tx) => {
        await tx.delete(authRateLimits).where(eq(authRateLimits.limitKey, limitKey));
      });
    },

    async insertEphemeralToken({ tokenId, purpose, userId, tokenVersion, expiresAt }) {
      await withPlatformTransaction('authStore.insertEphemeralToken', async (tx) => {
        await tx
          .insert(ephemeralAuthTokens)
          .values({
            tokenId,
            purpose,
            userId,
            tokenVersion,
            expiresAt,
            consumedAt: null,
          })
          .onConflictDoUpdate({
            target: ephemeralAuthTokens.tokenId,
            set: {
              purpose,
              userId,
              tokenVersion,
              expiresAt,
              consumedAt: null,
            },
          });
      });
    },

    async consumeSseTicketAtomic(tokenId, now) {
      return withPlatformTransaction('authStore.consumeSseTicketAtomic', async (tx) => {
        const updated = await tx
          .update(ephemeralAuthTokens)
          .set({ consumedAt: now })
          .where(
            and(
              eq(ephemeralAuthTokens.tokenId, tokenId),
              eq(ephemeralAuthTokens.purpose, 'SSE_TICKET'),
              isNull(ephemeralAuthTokens.consumedAt),
              gt(ephemeralAuthTokens.expiresAt, now)
            )
          )
          .returning({
            userId: ephemeralAuthTokens.userId,
            tokenVersion: ephemeralAuthTokens.tokenVersion,
          });
        if (!updated[0]) return null;
        return {
          uid: updated[0].userId,
          tv: updated[0].tokenVersion,
        };
      });
    },

    async isChallengeConsumed(jti) {
      return withPlatformTransaction('authStore.isChallengeConsumed', async (tx) => {
        const rows = await tx
          .select({ tokenId: ephemeralAuthTokens.tokenId })
          .from(ephemeralAuthTokens)
          .where(
            and(
              eq(ephemeralAuthTokens.tokenId, jti),
              eq(ephemeralAuthTokens.purpose, '2FA_CHALLENGE'),
              sql`${ephemeralAuthTokens.consumedAt} IS NOT NULL`
            )
          )
          .limit(1);
        return rows.length > 0;
      });
    },

    async consumeChallengeAtomic(jti, userId, expiresAt) {
      return withPlatformTransaction('authStore.consumeChallengeAtomic', async (tx) => {
        const inserted = await tx
          .insert(ephemeralAuthTokens)
          .values({
            tokenId: jti,
            purpose: '2FA_CHALLENGE',
            userId,
            tokenVersion: 1,
            expiresAt,
            consumedAt: new Date(),
          })
          .onConflictDoNothing({ target: ephemeralAuthTokens.tokenId })
          .returning({ tokenId: ephemeralAuthTokens.tokenId });
        return inserted.length > 0;
      });
    },

    async pruneExpired(now, rateLimitWindowCutoff) {
      return withPlatformTransaction('authStore.pruneExpired', async (tx) => {
        const rev = await tx
          .delete(revokedTokens)
          .where(lt(revokedTokens.expiresAt, now))
          .returning({ jti: revokedTokens.jti });

        const ephem = await tx
          .delete(ephemeralAuthTokens)
          .where(lt(ephemeralAuthTokens.expiresAt, now))
          .returning({ tokenId: ephemeralAuthTokens.tokenId });

        const rl = await tx
          .delete(authRateLimits)
          .where(
            sql`(${authRateLimits.lockedUntil} IS NOT NULL AND ${authRateLimits.lockedUntil} <= ${now}) OR (${authRateLimits.lockedUntil} IS NULL AND ${authRateLimits.lastAttemptAt} < ${rateLimitWindowCutoff})`
          )
          .returning({ limitKey: authRateLimits.limitKey });

        return {
          deletedRevoked: rev.length,
          deletedRateLimits: rl.length,
          deletedEphemeral: ephem.length,
        };
      });
    },
  };
}

interface MemoryRateLimitState {
  count: number;
  lastAttemptAt: number;
  lockedUntil: number;
}

interface MemorySseEntry {
  uid: string;
  tv: number;
  expiresAt: number;
}

export class AuthStateStore {
  private readonly adapter: AuthStoreSqlAdapter;
  private readonly memRevokedTokens = new Map<string, number>();
  private readonly memRateLimits = new Map<string, MemoryRateLimitState>();
  private readonly memConsumedChallenges = new Map<string, number>();
  private readonly memSseTickets = new Map<string, MemorySseEntry>();
  private schemaMissingWarned = false;
  private schemaTablesMissing = false;

  constructor(adapter: AuthStoreSqlAdapter = createDrizzleAuthAdapter()) {
    this.adapter = adapter;
  }

  public getMode(): 'postgres' | 'memory-fallback' {
    return this.adapter.isAvailable() && !this.schemaTablesMissing ? 'postgres' : 'memory-fallback';
  }

  public resetMemoryStateForTests(): void {
    this.memRevokedTokens.clear();
    this.memRateLimits.clear();
    this.memConsumedChallenges.clear();
    this.memSseTickets.clear();
    this.schemaTablesMissing = false;
    this.schemaMissingWarned = false;
  }

  private async runWithFallback<T>(
    pgOp: () => Promise<T>,
    memOp: () => T
  ): Promise<T> {
    if (!this.adapter.isAvailable() || this.schemaTablesMissing) {
      return memOp();
    }
    try {
      return await pgOp();
    } catch (err) {
      const code = extractPgErrorCode(err);
      // 42P01 = undefined_table (occurs cleanly before Phase 1 SQL migration is approved/executed)
      if (code === '42P01' && process.env.AUTH_STORE_STRICT !== 'true') {
        this.schemaTablesMissing = true;
        if (!this.schemaMissingWarned) {
          this.schemaMissingWarned = true;
          console.warn(
            '[AuthStore] PostgreSQL auth state tables are not yet provisioned (42P01). Falling back to process memory until phase1_security_hardening.sql is applied.'
          );
        }
        return memOp();
      }
      throw err;
    }
  }

  public async revokeTokenJti(
    jti: string,
    expiresAtMs: number,
    userId: string | null = null
  ): Promise<void> {
    if (!jti) return;
    await this.runWithFallback(
      () => this.adapter.insertRevokedToken(jti, userId, new Date(expiresAtMs)),
      () => {
        this.memRevokedTokens.set(jti, expiresAtMs);
      }
    );
  }

  public async isTokenRevoked(jti: string): Promise<boolean> {
    if (!jti) return false;
    const nowMs = Date.now();
    return this.runWithFallback(
      () => this.adapter.hasActiveRevokedToken(jti, new Date(nowMs)),
      () => {
        const exp = this.memRevokedTokens.get(jti);
        if (!exp) return false;
        if (exp <= nowMs) {
          this.memRevokedTokens.delete(jti);
          return false;
        }
        return true;
      }
    );
  }

  public async checkAuthRateLimit(key: string): Promise<RateLimitCheckResult> {
    const nowMs = Date.now();
    return this.runWithFallback(
      async () => {
        const row = await this.adapter.getRateLimitRow(key);
        if (!row || !row.lockedUntil) return { blocked: false, retryAfterSec: 0 };
        const lockedUntilMs = row.lockedUntil.getTime();
        if (lockedUntilMs > nowMs) {
          return {
            blocked: true,
            retryAfterSec: Math.ceil((lockedUntilMs - nowMs) / 1000),
          };
        }
        await this.adapter.deleteRateLimitRow(key);
        return { blocked: false, retryAfterSec: 0 };
      },
      () => {
        const state = this.memRateLimits.get(key);
        if (!state) return { blocked: false, retryAfterSec: 0 };
        if (state.lockedUntil > nowMs) {
          return {
            blocked: true,
            retryAfterSec: Math.ceil((state.lockedUntil - nowMs) / 1000),
          };
        }
        if (state.lockedUntil > 0) {
          this.memRateLimits.delete(key);
        }
        return { blocked: false, retryAfterSec: 0 };
      }
    );
  }

  public async recordAuthFailure(
    key: string,
    maxAttempts = DEFAULT_MAX_FAILED_AUTH_ATTEMPTS,
    lockoutMs = DEFAULT_AUTH_LOCKOUT_MS
  ): Promise<RateLimitFailureResult> {
    const nowMs = Date.now();
    return this.runWithFallback(
      () =>
        this.adapter.upsertRateLimitFailure({
          limitKey: key,
          maxAttempts,
          windowMs: lockoutMs,
          lockoutMs,
          now: new Date(nowMs),
        }),
      () => {
        const prev = this.memRateLimits.get(key);
        const cur: MemoryRateLimitState =
          prev && nowMs - prev.lastAttemptAt <= lockoutMs
            ? { ...prev, lastAttemptAt: nowMs }
            : { count: 0, lastAttemptAt: nowMs, lockedUntil: 0 };
        cur.count += 1;
        if (cur.count >= maxAttempts) {
          cur.lockedUntil = nowMs + lockoutMs;
          this.memRateLimits.set(key, cur);
          return {
            locked: true,
            remainingAttempts: 0,
            retryAfterSec: Math.ceil(lockoutMs / 1000),
          };
        }
        this.memRateLimits.set(key, cur);
        return {
          locked: false,
          remainingAttempts: maxAttempts - cur.count,
          retryAfterSec: 0,
        };
      }
    );
  }

  public async clearAuthFailures(key: string): Promise<void> {
    await this.runWithFallback(
      () => this.adapter.deleteRateLimitRow(key),
      () => {
        this.memRateLimits.delete(key);
      }
    );
  }

  public async createSseTicket(
    rawTicket: string,
    userId: string,
    tokenVersion: number,
    ttlMs = DEFAULT_SSE_TICKET_TTL_MS
  ): Promise<void> {
    const tokenId = hashSseTicket(rawTicket);
    const expiresAtMs = Date.now() + ttlMs;
    await this.runWithFallback(
      () =>
        this.adapter.insertEphemeralToken({
          tokenId,
          purpose: 'SSE_TICKET',
          userId,
          tokenVersion,
          expiresAt: new Date(expiresAtMs),
        }),
      () => {
        this.memSseTickets.set(tokenId, {
          uid: userId,
          tv: tokenVersion,
          expiresAt: expiresAtMs,
        });
      }
    );
  }

  public async consumeSseTicket(rawTicket: string): Promise<SseTicketPrincipal | null> {
    if (!rawTicket) return null;
    const tokenId = hashSseTicket(rawTicket);
    const nowMs = Date.now();
    return this.runWithFallback(
      () => this.adapter.consumeSseTicketAtomic(tokenId, new Date(nowMs)),
      () => {
        const entry = this.memSseTickets.get(tokenId);
        this.memSseTickets.delete(tokenId);
        if (!entry || entry.expiresAt <= nowMs) return null;
        return { uid: entry.uid, tv: entry.tv };
      }
    );
  }

  public async isTwoFactorChallengeConsumed(jti: string): Promise<boolean> {
    if (!jti) return false;
    return this.runWithFallback(
      () => this.adapter.isChallengeConsumed(jti),
      () => this.memConsumedChallenges.has(jti)
    );
  }

  public async consumeTwoFactorChallenge(
    jti: string,
    userId: string,
    expiresAtMs: number
  ): Promise<boolean> {
    if (!jti) return false;
    return this.runWithFallback(
      () => this.adapter.consumeChallengeAtomic(jti, userId, new Date(expiresAtMs)),
      () => {
        if (this.memConsumedChallenges.has(jti)) return false;
        this.memConsumedChallenges.set(jti, expiresAtMs);
        return true;
      }
    );
  }

  public async pruneExpired(): Promise<{
    deletedRevoked: number;
    deletedRateLimits: number;
    deletedEphemeral: number;
  }> {
    const nowMs = Date.now();
    const cutoffMs = nowMs - DEFAULT_AUTH_LOCKOUT_MS;
    return this.runWithFallback(
      () => this.adapter.pruneExpired(new Date(nowMs), new Date(cutoffMs)),
      () => {
        let deletedRevoked = 0;
        let deletedRateLimits = 0;
        let deletedEphemeral = 0;

        for (const [jti, exp] of this.memRevokedTokens.entries()) {
          if (exp <= nowMs) {
            this.memRevokedTokens.delete(jti);
            deletedRevoked += 1;
          }
        }
        for (const [jti, exp] of this.memConsumedChallenges.entries()) {
          if (exp <= nowMs) {
            this.memConsumedChallenges.delete(jti);
            deletedEphemeral += 1;
          }
        }
        for (const [ticket, entry] of this.memSseTickets.entries()) {
          if (entry.expiresAt <= nowMs) {
            this.memSseTickets.delete(ticket);
            deletedEphemeral += 1;
          }
        }
        for (const [key, state] of this.memRateLimits.entries()) {
          if (
            (state.lockedUntil > 0 && state.lockedUntil <= nowMs) ||
            (state.lockedUntil === 0 && state.lastAttemptAt < cutoffMs)
          ) {
            this.memRateLimits.delete(key);
            deletedRateLimits += 1;
          }
        }

        return { deletedRevoked, deletedRateLimits, deletedEphemeral };
      }
    );
  }
}

export const defaultAuthStore = new AuthStateStore();

export const revokeTokenJti = (jti: string, expiresAtMs: number, userId?: string | null) =>
  defaultAuthStore.revokeTokenJti(jti, expiresAtMs, userId);

export const isTokenRevoked = (jti: string) => defaultAuthStore.isTokenRevoked(jti);

export const checkAuthRateLimit = (key: string) => defaultAuthStore.checkAuthRateLimit(key);

export const recordAuthFailure = (
  key: string,
  maxAttempts?: number,
  lockoutMs?: number
) => defaultAuthStore.recordAuthFailure(key, maxAttempts, lockoutMs);

export const clearAuthFailures = (key: string) => defaultAuthStore.clearAuthFailures(key);

export const createSseTicket = (
  rawTicket: string,
  userId: string,
  tokenVersion: number,
  ttlMs?: number
) => defaultAuthStore.createSseTicket(rawTicket, userId, tokenVersion, ttlMs);

export const consumeSseTicket = (rawTicket: string) => defaultAuthStore.consumeSseTicket(rawTicket);

export const isTwoFactorChallengeConsumed = (jti: string) =>
  defaultAuthStore.isTwoFactorChallengeConsumed(jti);

export const consumeTwoFactorChallenge = (jti: string, userId: string, expiresAtMs: number) =>
  defaultAuthStore.consumeTwoFactorChallenge(jti, userId, expiresAtMs);

export const pruneExpiredAuthState = () => defaultAuthStore.pruneExpired();

// Re-export db symbol type check guard so drizzle schema remains aligned
export type { AuthStoreSqlAdapter as AuthStoreBackend };
void db;
