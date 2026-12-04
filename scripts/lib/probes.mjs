// Dependency-free readiness probes used by the helper scripts (works on Windows, Linux, CI).
import net from 'node:net';

/** Parse host/port (and Redis db index) from a postgres:// or redis:// URL. */
export function endpointOf(url, defaultPort) {
  const u = new URL(url);
  return {
    host: u.hostname || 'localhost',
    port: Number(u.port || defaultPort),
    db: u.pathname.replace(/^\//, ''),
  };
}

function connect(host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    socket.setTimeout(timeoutMs, () => {
      socket.destroy();
      reject(new Error(`timeout connecting to ${host}:${port}`));
    });
    socket.once('connect', () => resolve(socket));
    socket.once('error', reject);
  });
}

// Enough RESP parsing for the replies used here: status, error, integer, bulk string,
// and flat arrays of bulk strings (CONFIG GET).
function replyComplete(data) {
  if (!data.endsWith('\r\n')) return false;
  const lines = data.split('\r\n').slice(0, -1);
  const head = lines[0] ?? '';
  if (head.startsWith('*')) return lines.length >= 1 + 2 * Math.max(0, Number(head.slice(1)));
  if (head.startsWith('$')) return Number(head.slice(1)) < 0 || lines.length >= 2;
  return true;
}

/** Send one RESP command to Redis and return the raw reply text. */
export async function redisCommand(url, args, timeoutMs = 2000) {
  const { host, port } = endpointOf(url, 6379);
  const socket = await connect(host, port, timeoutMs);
  const payload =
    `*${args.length}\r\n` + args.map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`).join('');
  return new Promise((resolve, reject) => {
    let data = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('redis reply timeout'));
    }, timeoutMs);
    socket.on('data', (chunk) => {
      data += chunk.toString('utf8');
      if (replyComplete(data)) {
        clearTimeout(timer);
        socket.end();
        resolve(data);
      }
    });
    socket.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    socket.write(payload);
  });
}

/** True when Redis answers PING with PONG. */
export async function redisReady(url) {
  try {
    return (await redisCommand(url, ['PING'])).startsWith('+PONG');
  } catch {
    return false;
  }
}

/** Read one CONFIG GET value, e.g. maxmemory-policy. */
export async function redisConfig(url, key) {
  const reply = await redisCommand(url, ['CONFIG', 'GET', key]);
  const lines = reply.split('\r\n');
  return lines[4] ?? '';
}

/**
 * True when a Postgres server accepts connections: sends an SSLRequest and expects
 * the one-byte answer 'S' or 'N' (the postmaster is up and accepting).
 */
export async function postgresReady(url) {
  const { host, port } = endpointOf(url, 5432);
  try {
    const socket = await connect(host, port, 2000);
    return await new Promise((resolve) => {
      const timer = setTimeout(() => {
        socket.destroy();
        resolve(false);
      }, 2000);
      socket.once('data', (chunk) => {
        clearTimeout(timer);
        socket.destroy();
        resolve(chunk[0] === 0x53 || chunk[0] === 0x4e);
      });
      socket.once('error', () => resolve(false));
      const buf = Buffer.alloc(8);
      buf.writeInt32BE(8, 0);
      buf.writeInt32BE(80877103, 4);
      socket.write(buf);
    });
  } catch {
    return false;
  }
}

/** True when GET <url> answers 2xx. */
export async function httpReady(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch {
    return false;
  }
}

/** Poll a check until it returns true or the timeout expires. */
export async function waitFor(label, check, { timeoutMs = 60_000, intervalMs = 500 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline)
      throw new Error(`timed out after ${timeoutMs} ms waiting for ${label}`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}
