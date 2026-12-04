// Process and Docker Compose helpers for the test scripts (Windows, Linux, CI).
import { spawn, spawnSync } from 'node:child_process';
import { repoRoot } from './env.mjs';

const isWindows = process.platform === 'win32';

/** Run a command with inherited stdio; resolves with its exit code. */
export function runInherit(cmd, args, { env = process.env, cwd = repoRoot } = {}) {
  return new Promise((resolve, reject) => {
    // pnpm is a .cmd shim on Windows, which needs a shell.
    const child = spawn(cmd, args, { cwd, env, stdio: 'inherit', shell: isWindows });
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

/** Run a command and capture its output. */
export function runCapture(cmd, args, { env = process.env, cwd = repoRoot } = {}) {
  const res = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', shell: false });
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    error: res.error,
  };
}

export function dockerAvailable() {
  const res = runCapture('docker', ['info', '--format', '{{.ServerVersion}}']);
  return !res.error && res.status === 0;
}

/** Docker Compose wrapper bound to one compose file and a set of profiles. */
export function compose({ file, profiles = [] }) {
  const base = ['compose', '-f', file, ...profiles.flatMap((p) => ['--profile', p])];
  return {
    /** Names of services whose containers are currently running. */
    running() {
      const res = runCapture('docker', [...base, 'ps', '--services', '--status', 'running']);
      if (res.status !== 0) return [];
      return res.stdout.split(/\r?\n/).filter(Boolean);
    },
    /** Build if needed, start, and wait until every listed service is healthy. */
    up(services, { env, build = true, timeoutSec = 300 } = {}) {
      return runInherit(
        'docker',
        [
          ...base,
          'up',
          '-d',
          ...(build ? ['--build'] : []),
          '--wait',
          '--wait-timeout',
          String(timeoutSec),
          ...services,
        ],
        { env },
      );
    },
    /** Stop and remove the listed services (and their anonymous volumes). */
    remove(services, { env } = {}) {
      if (services.length === 0) return Promise.resolve(0);
      return runInherit('docker', [...base, 'rm', '--stop', '--force', '--volumes', ...services], {
        env,
      });
    },
    logs(services, { env } = {}) {
      return runInherit('docker', [...base, 'logs', '--tail', '100', ...services], { env });
    },
  };
}

/**
 * Run `fn` and always run `cleanup` afterwards, also on Ctrl+C / SIGTERM.
 * Resolves with the exit code returned by `fn`.
 */
export async function withCleanup(fn, cleanup) {
  let cleaned = false;
  const once = async () => {
    if (cleaned) return;
    cleaned = true;
    await cleanup();
  };
  const onSignal = (signal) => {
    console.error(`\nreceived ${signal}, cleaning up...`);
    void once().finally(() => process.exit(130));
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    return await fn();
  } finally {
    await once();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}
