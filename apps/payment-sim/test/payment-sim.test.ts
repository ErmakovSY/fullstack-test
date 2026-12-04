import { createHmac } from 'node:crypto';
import { type Server, createServer } from 'node:http';
import { type AddressInfo } from 'node:net';
import { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { Simulator, TEST_CARDS } from '../src/simulator.js';
import { Store } from '../src/store.js';

interface Received {
  body: string;
  signature: string;
}

let receiver: Server;
let received: Received[] = [];
let receiverStatus = 200;
let webhookUrl = '';

beforeAll(async () => {
  receiver = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      received.push({ body, signature: String(req.headers['fena-signature']) });
      res.writeHead(receiverStatus).end();
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
  webhookUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/webhooks/payments`;
});
afterAll(() => new Promise<void>((resolve) => receiver.close(() => resolve())));

const KEY = 'sk_test_unit_0001';
const SECRET = 'whsec_unit_secret';
let clock = 1_800_000_000_000;
let app: FastifyInstance;
let sim: Simulator;

beforeEach(async () => {
  received = [];
  receiverStatus = 200;
  clock = 1_800_000_000_000;
  sim = new Simulator(Store.open(null), {
    publicUrl: 'http://sim.test',
    webhookRetryBaseMs: 1000,
    webhookMaxAttempts: 3,
    webhookTimeoutMs: 2000,
    refundDelayMs: 500,
    slowCardMs: 5000,
    now: () => clock,
  });
  app = buildApp(sim);
  await app.inject({
    method: 'POST',
    url: '/_sim/accounts',
    payload: { apiKey: KEY, webhookUrl, webhookSecret: SECRET },
  });
});
afterEach(async () => {
  await app.close();
  sim.store.close();
});

const auth = { authorization: `Bearer ${KEY}` };

async function createIntent(overrides: Record<string, unknown> = {}, key?: string) {
  const response = await app.inject({
    method: 'POST',
    url: '/v1/payment_intents',
    headers: { ...auth, ...(key ? { 'idempotency-key': key } : {}) },
    payload: {
      amount: 12_000,
      currency: 'GBP',
      expires_at: Math.floor(clock / 1000) + 600,
      metadata: { order_id: 'ord-1' },
      return_url: 'http://shop.test/orders/ord-1',
      ...overrides,
    },
  });
  return response;
}

async function pay(intentId: string, card: keyof typeof TEST_CARDS) {
  return form(`/checkout/${intentId}/pay`, { card: TEST_CARDS[card].number });
}

/** Posts like the browser does (form-encoded), so the checkout answers with HTML or a redirect. */
function form(url: string, fields: Record<string, string>) {
  return app.inject({
    method: 'POST',
    url,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams(fields).toString(),
  });
}

const json = (response: { body: string }) => JSON.parse(response.body) as Record<string, unknown>;
const events = async () =>
  (await app.inject({ method: 'GET', url: '/_sim/events', headers: auth })).json<
    {
      id: string;
      type: string;
      status: string;
      attempts: number;
      payload: { data: { object: Record<string, unknown> } };
    }[]
  >();

function verify(signature: string, body: string) {
  const parts = Object.fromEntries(
    signature.split(',').map((p) => p.split('=') as [string, string]),
  );
  const expected = createHmac('sha256', SECRET).update(`${parts.t}.${body}`).digest('hex');
  return parts.v1 === expected;
}

describe('payment intents', () => {
  it('requires a valid API key', async () => {
    const response = await app.inject({ method: 'GET', url: '/v1/payment_intents/pi_x' });
    expect(response.statusCode).toBe(401);
    expect(json(response)).toMatchObject({ error: { code: 'invalid_api_key' } });
  });

  it('creates an intent with a checkout URL and the order expiry', async () => {
    const response = await createIntent();
    expect(response.statusCode).toBe(200);
    expect(json(response)).toMatchObject({
      object: 'payment_intent',
      amount: 12_000,
      currency: 'gbp',
      status: 'requires_payment_method',
      expires_at: Math.floor(clock / 1000) + 600,
      metadata: { order_id: 'ord-1' },
    });
    expect(String(json(response).checkout_url)).toMatch(/^http:\/\/sim\.test\/checkout\/pi_/);
  });

  it('replays the same Idempotency-Key and refuses it with a different body', async () => {
    const first = await createIntent({}, 'idem-key-1');
    const second = await createIntent({}, 'idem-key-1');
    expect(json(second).id).toBe(json(first).id);
    expect(second.headers['idempotent-replayed']).toBe('true');
    const conflict = await createIntent({ amount: 1 }, 'idem-key-1');
    expect(conflict.statusCode).toBe(409);
  });

  it('rejects an amount of 0 and an expiry in the past', async () => {
    expect((await createIntent({ amount: 0 })).statusCode).toBe(400);
    expect((await createIntent({ expires_at: Math.floor(clock / 1000) - 1 })).statusCode).toBe(400);
  });
});

describe('hosted checkout and webhooks', () => {
  it('renders the checkout with the preselected card', async () => {
    const intent = json(await createIntent());
    const page = await app.inject({
      method: 'GET',
      url: `/checkout/${String(intent.id)}?card=declined`,
    });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('value="4000000000000002" checked');
    expect(page.body).toContain('£120.00');
  });

  it('a success card succeeds, redirects to the return URL and sends a signed webhook', async () => {
    const intent = json(await createIntent());
    const response = await pay(String(intent.id), 'success');
    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toContain('redirect_status=succeeded');

    await sim.tick();
    expect(received).toHaveLength(1);
    const event = JSON.parse(received[0]?.body ?? '{}') as {
      type: string;
      data: { object: { status: string } };
    };
    expect(event.type).toBe('payment_intent.succeeded');
    expect(event.data.object.status).toBe('succeeded');
    expect(verify(received[0]?.signature ?? '', received[0]?.body ?? '')).toBe(true);
    expect((await events())[0]).toMatchObject({ status: 'delivered', attempts: 1 });
  });

  it.each([
    ['declined', 'card_declined'],
    ['insufficient_funds', 'insufficient_funds'],
  ] as const)('a %s card fails with %s', async (card, code) => {
    const intent = json(await createIntent());
    await pay(String(intent.id), card);
    const [event] = await events();
    expect(event?.type).toBe('payment_intent.payment_failed');
    expect(event?.payload.data.object).toMatchObject({
      status: 'failed',
      last_payment_error: { code },
    });
  });

  it('3-D Secure asks for authentication, then succeeds or fails', async () => {
    const ok = json(await createIntent());
    const step = await pay(String(ok.id), 'three_d_secure');
    expect(step.body).toContain('Complete authentication');
    await form(`/checkout/${String(ok.id)}/3ds`, { result: 'pass' });
    const bad = json(await createIntent());
    await pay(String(bad.id), 'three_d_secure');
    await form(`/checkout/${String(bad.id)}/3ds`, { result: 'fail' });
    expect((await events()).map((e) => e.type)).toEqual([
      'payment_intent.succeeded',
      'payment_intent.payment_failed',
    ]);
  });

  it('a slow card stays processing, then succeeds, even if that is after the expiry', async () => {
    const intent = json(await createIntent({ expires_at: Math.floor(clock / 1000) + 2 }));
    await pay(String(intent.id), 'slow');
    await sim.tick();
    expect(await events()).toHaveLength(0);
    clock += 5_000; // past the intent's expiry
    await sim.tick();
    expect((await events()).map((e) => e.type)).toEqual(['payment_intent.succeeded']);
  });

  it('refuses payment after the checkout expired', async () => {
    const intent = json(await createIntent({ expires_at: Math.floor(clock / 1000) + 1 }));
    clock += 1_000;
    const response = await app.inject({
      method: 'POST',
      url: `/checkout/${String(intent.id)}/pay`,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ card: TEST_CARDS.success.number }),
    });
    expect(response.statusCode).toBe(409);
    expect(json(response)).toMatchObject({ error: { code: 'checkout_expired' } });
    const page = await app.inject({ method: 'GET', url: `/checkout/${String(intent.id)}` });
    expect(page.body).toContain('expired');
  });

  it('cancels an unpaid intent, but not a succeeded one', async () => {
    const open = json(await createIntent());
    const canceled = await app.inject({
      method: 'POST',
      url: `/v1/payment_intents/${String(open.id)}/cancel`,
      headers: auth,
    });
    expect(json(canceled).status).toBe('canceled');
    const paid = json(await createIntent());
    await pay(String(paid.id), 'success');
    const refused = await app.inject({
      method: 'POST',
      url: `/v1/payment_intents/${String(paid.id)}/cancel`,
      headers: auth,
    });
    expect(refused.statusCode).toBe(409);
  });

  it('retries a failed delivery with backoff and gives up after the maximum', async () => {
    receiverStatus = 500;
    const intent = json(await createIntent());
    await pay(String(intent.id), 'success');
    await sim.tick();
    expect((await events())[0]).toMatchObject({ status: 'pending', attempts: 1 });
    await sim.tick(); // not due yet (backoff 1 s)
    expect((await events())[0]?.attempts).toBe(1);
    clock += 1_000;
    await sim.tick();
    clock += 2_000;
    await sim.tick();
    expect((await events())[0]).toMatchObject({ status: 'failed', attempts: 3 });
    receiverStatus = 200;
    const [event] = await events();
    await app.inject({
      method: 'POST',
      url: `/_sim/events/${event?.id ?? ''}/redeliver`,
      headers: auth,
    });
    await sim.tick();
    expect((await events())[0]?.status).toBe('delivered');
  });
});

describe('fault injection', () => {
  const setFaults = (faults: unknown) =>
    app.inject({ method: 'POST', url: '/_sim/faults', headers: auth, payload: faults as object });

  it('fails the next N calls with the given status', async () => {
    await setFaults({ failNext: { count: 2, status: 503 } });
    expect((await createIntent()).statusCode).toBe(503);
    expect((await createIntent()).statusCode).toBe(503);
    expect((await createIntent()).statusCode).toBe(200);
  });

  it('a timed-out call was processed: the retry with the same key gets the same intent', async () => {
    await setFaults({ timeoutNext: { count: 1, hangMs: 50 } });
    const started = Date.now();
    const first = await createIntent({}, 'timeout-key');
    expect(Date.now() - started).toBeGreaterThanOrEqual(45);
    const retry = await createIntent({}, 'timeout-key');
    expect(json(retry).id).toBe(json(first).id);
  });

  it('drops, duplicates and reorders webhooks', async () => {
    await setFaults({ webhooks: { dropNext: 1 } });
    const lost = json(await createIntent());
    await pay(String(lost.id), 'success');
    await sim.tick();
    expect(received).toHaveLength(0);
    expect((await events())[0]?.status).toBe('dropped');

    await setFaults({ webhooks: { duplicate: true } });
    const dup = json(await createIntent());
    await pay(String(dup.id), 'success');
    await sim.tick();
    expect(received).toHaveLength(2);
    expect(received[0]?.body).toBe(received[1]?.body);

    received = [];
    await setFaults({ webhooks: { reorderWindowMs: 1000 } });
    const a = json(await createIntent());
    const b = json(await createIntent());
    await pay(String(a.id), 'declined');
    await pay(String(b.id), 'success');
    await sim.tick();
    expect(received).toHaveLength(0);
    clock += 1_000;
    await sim.tick();
    const types = received.map((r) => (JSON.parse(r.body) as { type: string }).type);
    expect(types).toEqual(['payment_intent.succeeded', 'payment_intent.payment_failed']);
  });

  it('reset clears state and faults of the account only', async () => {
    await setFaults({ latencyMs: 1 });
    const intent = json(await createIntent());
    await app.inject({ method: 'POST', url: '/_sim/reset', headers: auth });
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/v1/payment_intents/${String(intent.id)}`,
          headers: auth,
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: 'GET', url: '/_sim/faults', headers: auth })).json(),
    ).toEqual({});
  });
});

describe('refunds', () => {
  const refund = (intentId: string, key?: string) =>
    app.inject({
      method: 'POST',
      url: '/v1/refunds',
      headers: { ...auth, ...(key ? { 'idempotency-key': key } : {}) },
      payload: { payment_intent: intentId },
    });

  it('refunds a succeeded payment asynchronously, once', async () => {
    const intent = json(await createIntent());
    expect((await refund(String(intent.id))).statusCode).toBe(400); // not paid yet
    await pay(String(intent.id), 'success');
    const created = await refund(String(intent.id), 'refund-key');
    expect(json(created)).toMatchObject({ object: 'refund', status: 'pending', amount: 12_000 });
    expect(json(await refund(String(intent.id), 'refund-key')).id).toBe(json(created).id);
    expect((await refund(String(intent.id))).statusCode).toBe(409);
    clock += 500;
    await sim.tick();
    expect((await events()).map((e) => e.type)).toContain('refund.succeeded');
  });

  it('fails the next refund permanently when asked, and allows a new one after', async () => {
    await app.inject({
      method: 'POST',
      url: '/_sim/faults',
      headers: auth,
      payload: { failNextRefunds: 1 },
    });
    const intent = json(await createIntent());
    await pay(String(intent.id), 'success');
    await refund(String(intent.id));
    clock += 500;
    await sim.tick();
    const failed = (await events()).find((e) => e.type === 'refund.failed');
    expect(failed?.payload.data.object).toMatchObject({
      status: 'failed',
      failure_reason: 'refund_declined_by_bank',
    });
    expect((await refund(String(intent.id))).statusCode).toBe(200);
  });
});
