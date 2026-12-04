// Placeholder created by the DevOps scaffold (D1/D3) so the workspace builds and the
// container is health-checkable. The backend builder replaces this with the real service.
import { createServer } from 'node:http';
import { API_PREFIX } from '@fena/shared';

const SERVICE = 'worker';
const port = Number(process.env.WORKER_HEALTH_PORT ?? 3001);
const host = process.env.HOST ?? '0.0.0.0';

function log(message: string): void {
  process.stdout.write(
    `${JSON.stringify({ service: SERVICE, msg: message, time: new Date().toISOString() })}\n`,
  );
}

const server = createServer((req, res) => {
  if (req.url === '/health' || req.url === '/ready') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', service: SERVICE, placeholder: true }));
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'NOT_FOUND' }));
});

server.listen(port, host, () => {
  log(`placeholder listening on http://${host}:${port}`);
  log(`linked @fena/shared (API prefix ${API_PREFIX})`);
});

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    log(`received ${signal}, shutting down`);
    server.close(() => process.exit(0));
  });
}
