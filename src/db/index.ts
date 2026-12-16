import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.ts';

const { Pool } = pg;

export type AppDatabase = NodePgDatabase<typeof schema>;

declare global {
  var _postgresPool: pg.Pool | undefined;
}

export class DatabaseServiceError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 500, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'DatabaseServiceError';
    this.statusCode = statusCode;
  }
}

function getPool(): pg.Pool {
  if (!globalThis._postgresPool) {
    globalThis._postgresPool = new Pool({
      host: process.env.SQL_HOST,
      user: process.env.SQL_USER,
      password: process.env.SQL_PASSWORD,
      database: process.env.SQL_DB_NAME,
      max: 10,
      connectionTimeoutMillis: 15000,
    });
  }
  return globalThis._postgresPool;
}

export const db: AppDatabase = drizzle(getPool(), { schema });

export function isSqlConfigured(): boolean {
  return Boolean(
    process.env.SQL_HOST &&
      process.env.SQL_USER &&
      process.env.SQL_PASSWORD &&
      process.env.SQL_DB_NAME
  );
}

export async function runSanitizedDb<T>(
  operationLabel: string,
  fn: (database: AppDatabase) => Promise<T>
): Promise<T> {
  try {
    return await fn(db);
  } catch (err) {
    console.error(`[Database] Failed during ${operationLabel}:`, err);
    if (err instanceof DatabaseServiceError) {
      throw err;
    }
    const errObj =
      typeof err === 'object' && err !== null
        ? (err as { code?: unknown; cause?: { code?: unknown } })
        : null;
    const code = String(errObj?.code || errObj?.cause?.code || '');
    const isTransient =
      code === 'ECONNREFUSED' ||
      code === 'ETIMEDOUT' ||
      code === '57P01' ||
      code === '53300';
    throw new DatabaseServiceError(
      isTransient
        ? 'Database service temporarily unavailable. Please retry shortly.'
        : 'A database operation failed.',
      isTransient ? 503 : 500,
      { cause: err }
    );
  }
}

export async function withPlatformTransaction<T>(
  operationLabel: string,
  fn: (tx: Parameters<Parameters<AppDatabase['transaction']>[0]>[0]) => Promise<T>
): Promise<T> {
  return runSanitizedDb(operationLabel, async (database) => {
    return database.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT set_config('app.platform_bypass', 'true', true), set_config('app.current_company_id', '', true)`
      );
      return fn(tx);
    });
  });
}

export async function withTenantTransaction<T>(
  companyId: string,
  operationLabel: string,
  fn: (tx: Parameters<Parameters<AppDatabase['transaction']>[0]>[0]) => Promise<T>
): Promise<T> {
  const cleanCompanyId = typeof companyId === 'string' ? companyId.trim() : '';
  if (!cleanCompanyId || cleanCompanyId.length > 128) {
    throw new DatabaseServiceError(
      `Tenant transaction "${operationLabel}" requires a valid non-empty companyId.`,
      400
    );
  }
  return runSanitizedDb(operationLabel, async (database) => {
    return database.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT set_config('app.platform_bypass', 'false', true), set_config('app.current_company_id', ${cleanCompanyId}, true)`
      );
      return fn(tx);
    });
  });
}

export async function closeDbPool(): Promise<void> {
  if (globalThis._postgresPool) {
    const p = globalThis._postgresPool;
    globalThis._postgresPool = undefined;
    await p.end();
  }
}
