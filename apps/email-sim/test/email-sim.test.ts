import { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { Store } from '../src/store.js';

const KEY = 'em_test_unit_0001';
const auth = { authorization: `Bearer ${KEY}` };
let store: Store;
let app: FastifyInstance;

beforeEach(async () => {
  store = Store.open(null);
  app = buildApp(store);
  await app.inject({ method: 'POST', url: '/_sim/accounts', payload: { apiKey: KEY } });
});
afterEach(async () => {
  await app.close();
  store.close();
});

const message = (overrides: Record<string, unknown> = {}) => ({
  from: 'orders@fena.local',
  to: 'alice@example.com',
  subject: 'Your order FO-100042',
  html: '<p>Thanks!</p>',
  ...overrides,
});

const send = (body = message(), key?: string) =>
  app.inject({
    method: 'POST',
    url: '/v1/messages',
    headers: { ...auth, ...(key ? { 'idempotency-key': key } : {}) },
    payload: body,
  });
const setFaults = (faults: object) =>
  app.inject({ method: 'POST', url: '/_sim/faults', headers: auth, payload: faults });
const inbox = async () =>
  (await app.inject({ method: 'GET', url: '/_sim/messages', headers: auth })).json<
    { id: string; subject: string }[]
  >();

describe('email-sim', () => {
  it('requires an API key and validates the message', async () => {
    expect(
      (await app.inject({ method: 'POST', url: '/v1/messages', payload: message() })).statusCode,
    ).toBe(401);
    expect((await send(message({ to: 'not-an-email' }))).statusCode).toBe(400);
  });

  it('accepts a message with 202 and shows it in the inbox', async () => {
    const response = await send();
    expect(response.statusCode).toBe(202);
    expect(response.json()).toMatchObject({ status: 'accepted' });
    expect(await inbox()).toHaveLength(1);
    const html = await app.inject({ method: 'GET', url: `/inbox?account=${KEY}` });
    expect(html.body).toContain('Your order FO-100042');
  });

  it('the same Idempotency-Key returns the first message and sends nothing more', async () => {
    const first = await send(message(), 'notif-1');
    const second = await send(message(), 'notif-1');
    expect(second.json()).toEqual(first.json());
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(await inbox()).toHaveLength(1);
    expect((await send(message({ subject: 'other' }), 'notif-1')).statusCode).toBe(409);
  });

  it('fails the next sends with 503, then recovers', async () => {
    await setFaults({ failNext: { count: 2, status: 503 } });
    expect((await send()).statusCode).toBe(503);
    expect((await send()).statusCode).toBe(503);
    expect((await send()).statusCode).toBe(202);
    expect(await inbox()).toHaveLength(1);
  });

  it('rate limits with 429 and Retry-After', async () => {
    await setFaults({ failNext: { count: 1, status: 429, retryAfterSeconds: 3 } });
    const response = await send();
    expect(response.statusCode).toBe(429);
    expect(response.headers['retry-after']).toBe('3');
  });

  it('hard-bounces configured and @bounce.test recipients with a permanent 422', async () => {
    await setFaults({ bounce: ['alice@example.com'] });
    expect((await send()).json()).toMatchObject({ error: { code: 'hard_bounce' } });
    expect((await send(message({ to: 'x@bounce.test' }))).statusCode).toBe(422);
    expect(await inbox()).toHaveLength(0);
  });

  it('a timed-out send was accepted: the retry with the same key does not send twice', async () => {
    await setFaults({ timeoutNext: { count: 1, hangMs: 30 } });
    const first = await send(message(), 'notif-timeout');
    const retry = await send(message(), 'notif-timeout');
    expect(retry.json()).toEqual(first.json());
    expect(await inbox()).toHaveLength(1);
  });

  it('reset clears the account inbox and faults', async () => {
    await send();
    await setFaults({ latencyMs: 1 });
    await app.inject({ method: 'POST', url: '/_sim/reset', headers: auth });
    expect(await inbox()).toHaveLength(0);
    expect(
      (await app.inject({ method: 'GET', url: '/_sim/faults', headers: auth })).json(),
    ).toEqual({});
  });
});
