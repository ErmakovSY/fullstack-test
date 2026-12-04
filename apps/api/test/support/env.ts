// Test environment helpers. The variables come from `pnpm test:integration`
// (scripts/test-integration.mjs); see docs/handoff.md (D4).

export const WORKER_DB_PREFIX = 'fena_test_w';

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} is not set. Run integration tests with \`pnpm test:integration\` (TEST_INFRA=external without Docker).`,
    );
  }
  return value;
}

export function databaseName(url: string): string {
  return new URL(url).pathname.replace(/^\//, '');
}

export function withDatabase(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

/** Stable per Vitest worker (pool id), so parallel workers never share a database or keys. */
export function workerId(): string {
  return process.env.VITEST_POOL_ID ?? process.env.VITEST_WORKER_ID ?? '1';
}
