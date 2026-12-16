import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

const FORBIDDEN_PROD_DB_NAMES = new Set([
  'cloud_sql_development_database',
  'postgres',
  'production',
  'prod',
  'thor_iso_prod',
  'thor_prod',
]);

const ALLOWED_TEST_DB_PATTERN = /(^|[_-])(test|testing|staging|ci|local)($|[_-])/i;

export interface TestDbValidationResult {
  ok: boolean;
  dbName: string;
  host: string;
  reasons: string[];
}

export function validateIsolatedTestDatabase(
  env: NodeJS.ProcessEnv = process.env
): TestDbValidationResult {
  const reasons: string[] = [];
  const nodeEnv = (env.NODE_ENV || '').trim().toLowerCase();
  const dbName = (env.SQL_DB_NAME || '').trim();
  const host = (env.SQL_HOST || '').trim();
  const sqlUser = (env.SQL_USER || '').trim();

  if (nodeEnv === 'production') {
    reasons.push('Refusing to run integration tests while NODE_ENV=production.');
  }

  if (!dbName) {
    reasons.push(
      'SQL_DB_NAME is not configured. Configure an isolated test database in .env.test or TEST_SQL_DB_NAME (e.g. thor_iso_test).'
    );
  } else {
    if (FORBIDDEN_PROD_DB_NAMES.has(dbName.toLowerCase())) {
      reasons.push(
        `Refusing to run automated tests against protected database "${dbName}". Point tests at an isolated staging/test database (e.g. thor_iso_test).`
      );
    } else if (
      !ALLOWED_TEST_DB_PATTERN.test(dbName) &&
      env.ALLOW_NONSTANDARD_TEST_DB !== 'true'
    ) {
      reasons.push(
        `Database "${dbName}" does not match an isolated test/staging naming pattern (*_test, *_staging, *_ci, *_local).`
      );
    }
  }

  if (host.startsWith('/cloudsql/') && env.ALLOW_TEST_CLOUDSQL !== 'true') {
    reasons.push(
      'Refusing to run automated tests against a /cloudsql/ production Unix socket without explicit ALLOW_TEST_CLOUDSQL=true.'
    );
  }

  if (!host || !sqlUser) {
    reasons.push('Test database SQL_HOST and SQL_USER must be set for integration tests.');
  }

  return {
    ok: reasons.length === 0,
    dbName,
    host,
    reasons,
  };
}

export function assertIsolatedTestDatabase(
  env: NodeJS.ProcessEnv = process.env
): TestDbValidationResult {
  const res = validateIsolatedTestDatabase(env);
  if (!res.ok) {
    throw new Error(
      `[Test DB Isolation Guard] Blocked unsafe test execution:\n - ${res.reasons.join('\n - ')}`
    );
  }
  return res;
}

export function loadIsolatedTestEnv(
  rootDir = process.cwd(),
  env: NodeJS.ProcessEnv = process.env
): void {
  const envTestPath = path.resolve(rootDir, '.env.test');
  if (fs.existsSync(envTestPath)) {
    const parsed = dotenv.parse(fs.readFileSync(envTestPath, 'utf8'));
    for (const [key, val] of Object.entries(parsed)) {
      env[key] = val;
    }
  }

  // Explicit TEST_SQL_* variables override inherited SQL_* values so production .env never leaks in
  if (env.TEST_SQL_HOST) env.SQL_HOST = env.TEST_SQL_HOST;
  if (env.TEST_SQL_PORT) env.SQL_PORT = env.TEST_SQL_PORT;
  if (env.TEST_SQL_USER) env.SQL_USER = env.TEST_SQL_USER;
  if (env.TEST_SQL_PASSWORD) env.SQL_PASSWORD = env.TEST_SQL_PASSWORD;
  if (env.TEST_SQL_DB_NAME) env.SQL_DB_NAME = env.TEST_SQL_DB_NAME;

  if (!env.NODE_ENV) {
    env.NODE_ENV = 'test';
  }
}
