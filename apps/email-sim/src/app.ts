// HTTP API and inbox UI of the email simulator (tab 3, section 6).
import { createHash, randomBytes } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { type Account, type Faults, type Message, type Store } from './store.js';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class SimError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly type = 'invalid_request_error',
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
  toBody() {
    return { error: { type: this.type, code: this.code, message: this.message } };
  }
}

const SendBody = z.object({
  from: z.email(),
  to: z.email(),
  subject: z.string().min(1).max(998),
  html: z.string().min(1),
  text: z.string().optional(),
});

const FaultsBody = z.object({
  latencyMs: z.number().int().min(0).optional(),
  failNext: z
    .object({
      count: z.number().int().min(0),
      status: z.number().int().min(400).max(599),
      retryAfterSeconds: z.number().int().min(0).optional(),
    })
    .optional(),
  timeoutNext: z
    .object({ count: z.number().int().min(0), hangMs: z.number().int().min(0).optional() })
    .optional(),
  bounce: z.array(z.string()).optional(),
});

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export interface AppOptions {
  logger?: boolean | object;
  /** Account shown by the inbox UI when none is selected. */
  defaultInboxAccount?: string | undefined;
  now?: () => number;
}

export function buildApp(store: Store, options: AppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? false });
  const now = options.now ?? Date.now;

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof SimError) {
      return reply.status(error.status).headers(error.headers).send(error.toBody());
    }
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    const message = error instanceof Error ? error.message : 'Internal error';
    return reply.status(status).send({ error: { type: 'api_error', code: 'internal', message } });
  });

  const authenticate = (request: FastifyRequest): Account => {
    const header = request.headers.authorization ?? '';
    const key = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const account = key ? store.getAccount(key) : null;
    if (!account)
      throw new SimError(401, 'invalid_api_key', 'Invalid API key', 'authentication_error');
    return account;
  };

  app.get('/health', () => ({ status: 'ok', service: 'email-sim' }));

  app.post('/v1/messages', async (request, reply) => {
    const account = authenticate(request);
    const faults = account.faults;
    if (faults.latencyMs) await sleep(faults.latencyMs);
    if (faults.failNext && faults.failNext.count > 0) {
      store.setFaults(account.apiKey, {
        ...faults,
        failNext: { ...faults.failNext, count: faults.failNext.count - 1 },
      });
      const { status, retryAfterSeconds } = faults.failNext;
      throw new SimError(
        status,
        status === 429 ? 'rate_limited' : 'service_unavailable',
        status === 429 ? 'Too many requests' : 'Temporary failure',
        'api_error',
        status === 429 ? { 'retry-after': String(retryAfterSeconds ?? 1) } : {},
      );
    }
    let hangMs = 0;
    if (faults.timeoutNext && faults.timeoutNext.count > 0) {
      hangMs = faults.timeoutNext.hangMs ?? 10_000;
      store.setFaults(account.apiKey, {
        ...faults,
        timeoutNext: { ...faults.timeoutNext, count: faults.timeoutNext.count - 1 },
      });
    }

    const parsed = SendBody.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new SimError(
        400,
        'parameter_invalid',
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      );
    }
    const body = parsed.data;
    const keyHeader = request.headers['idempotency-key'];
    const idempotencyKey = typeof keyHeader === 'string' && keyHeader ? keyHeader : null;
    const requestHash = createHash('sha256').update(JSON.stringify(body)).digest('hex');
    if (idempotencyKey) {
      const previous = store.getIdempotent(account.apiKey, idempotencyKey);
      if (previous && previous.requestHash !== requestHash) {
        throw new SimError(
          409,
          'idempotency_key_in_use',
          'Idempotency-Key reused with a different request',
          'idempotency_error',
        );
      }
      if (previous) {
        if (hangMs) await sleep(hangMs);
        return reply
          .status(previous.statusCode)
          .header('idempotent-replayed', 'true')
          .send(previous.response);
      }
    }

    const bounces =
      body.to.toLowerCase().endsWith('@bounce.test') ||
      (faults.bounce ?? []).some((address) => address.toLowerCase() === body.to.toLowerCase());
    if (bounces) {
      throw new SimError(422, 'hard_bounce', `Recipient ${body.to} does not exist (hard bounce)`);
    }

    const message: Message = {
      id: `msg_${randomBytes(12).toString('hex')}`,
      accountKey: account.apiKey,
      idempotencyKey,
      from: body.from,
      to: body.to,
      subject: body.subject,
      html: body.html,
      text: body.text ?? null,
      createdAt: now(),
    };
    store.insertMessage(message);
    const response = { id: message.id, status: 'accepted' };
    if (idempotencyKey)
      store.saveIdempotent(account.apiKey, idempotencyKey, requestHash, 202, response);
    if (hangMs) await sleep(hangMs);
    return reply.status(202).send(response);
  });

  // --- admin API --------------------------------------------------------------------------
  app.post('/_sim/accounts', (request, reply) => {
    const parsed = z.object({ apiKey: z.string().min(8).max(200) }).safeParse(request.body ?? {});
    if (!parsed.success)
      throw new SimError(400, 'parameter_invalid', 'apiKey is required (8+ characters)');
    return reply.status(201).send(store.upsertAccount(parsed.data.apiKey));
  });

  app.post('/_sim/reset', (request) => {
    store.reset(authenticate(request).apiKey);
    return { reset: true };
  });

  app.get('/_sim/faults', (request) => authenticate(request).faults);

  app.post('/_sim/faults', (request) => {
    const account = authenticate(request);
    const parsed = FaultsBody.safeParse(request.body ?? {});
    if (!parsed.success) throw new SimError(400, 'parameter_invalid', parsed.error.message);
    store.setFaults(account.apiKey, parsed.data as Faults);
    return parsed.data;
  });

  app.get('/_sim/messages', (request) => {
    const account = authenticate(request);
    const { to } = request.query as { to?: string };
    return store.listMessages(account.apiKey, to);
  });

  // --- inbox UI ---------------------------------------------------------------------------
  app.get('/', (_request, reply) => reply.redirect('/inbox'));

  app.get('/inbox', (request, reply) => {
    const accounts = store.listAccounts();
    const { account: selected } = request.query as { account?: string };
    const key = selected ?? options.defaultInboxAccount ?? accounts[0] ?? '';
    const messages = key ? store.listMessages(key) : [];
    const picker = accounts
      .map(
        (a) => `<option value="${escape(a)}"${a === key ? ' selected' : ''}>${escape(a)}</option>`,
      )
      .join('');
    const rows = messages
      .map(
        (m) =>
          `<li><a href="/inbox/${escape(m.id)}"><strong>${escape(m.subject)}</strong></a><br><span class="muted">to ${escape(m.to)} · ${new Date(m.createdAt).toISOString().replace('T', ' ').slice(0, 19)} UTC</span></li>`,
      )
      .join('');
    return reply.type('text/html').send(
      page(
        'Inbox',
        `<form method="get"><label>Account <select name="account" onchange="this.form.submit()">${picker}</select></label> <noscript><button>Show</button></noscript></form>
<h1>Inbox (${messages.length})</h1>${rows ? `<ul>${rows}</ul>` : '<p class="muted">No messages yet.</p>'}`,
      ),
    );
  });

  app.get('/inbox/:id', (request, reply) => {
    const { id } = request.params as { id: string };
    const message = store.getMessage(id);
    if (!message)
      return reply
        .status(404)
        .type('text/html')
        .send(page('Not found', '<h1>Message not found</h1>'));
    return reply.type('text/html').send(
      page(
        message.subject,
        `<p><a href="/inbox?account=${encodeURIComponent(message.accountKey)}">← Inbox</a></p>
<h1>${escape(message.subject)}</h1><p class="muted">From ${escape(message.from)} to ${escape(message.to)}</p>
<iframe sandbox="" title="Message body" srcdoc="${escape(message.html)}"></iframe>`,
      ),
    );
  });

  return app;
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} · email-sim</title><style>
:root{color-scheme:light dark}body{margin:0;font:16px/1.5 system-ui,sans-serif;background:Canvas;color:CanvasText}
main{max-width:800px;margin:0 auto;padding:16px}li{margin:12px 0}.muted{opacity:.7;font-size:.9rem}
iframe{width:100%;min-height:60vh;border:1px solid #8884;border-radius:8px;background:#fff}
</style></head><body><main><p class="muted">email-sim · simulated email vendor</p>${body}</main></body></html>`;
}

export type { Faults };
