import { assertIsolatedTestDatabase, loadIsolatedTestEnv } from './testDbGuard.ts';

// Loaded before database pool initialization in integration test suites so .env.test / TEST_SQL_*
// settings are applied and verified prior to connecting to PostgreSQL.
loadIsolatedTestEnv(process.cwd(), process.env);
assertIsolatedTestDatabase(process.env);
