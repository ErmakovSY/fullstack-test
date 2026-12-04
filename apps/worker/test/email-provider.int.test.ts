// Contract tests: the EmailProvider adapter against the running email-sim.
import { randomBytes } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EmailProviderError, HttpEmailProvider } from '../src/providers/email-provider.js';

const baseUrl = (process.env.EMAIL_PROVIDER_URL ?? 'http://localhost:4002').replace(/\/$/, '');
const apiKey = `em_test_it_${randomBytes(8).toString('hex')}`;
const provider = new HttpEmailProvider({ baseUrl, apiKey, timeoutMs: 500 });

async function admin(path: string, body?: object) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      authorization: `Bearer ${apiKey}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return response.json();
}
const inbox = () =>
  admin('/_sim/messages') as Promise<{ id: string; to: string; subject: string }[]>;

beforeAll(async () => {
  await fetch(`${baseUrl}/_sim/accounts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ apiKey }),
  });
});
beforeEach(async () => {
  await admin('/_sim/reset', {});
});

const email = (idempotencyKey = `notif-${randomBytes(4).toString('hex')}`) => ({
  from: 'orders@fena.local',
  to: 'alice@example.com',
  subject: 'Order FO-100042 confirmed',
  html: '<p>Thanks for your order.</p>',
  idempotencyKey,
});

describe('EmailProvider adapter against email-sim', () => {
  it('sends a message and returns its id', async () => {
    const { messageId } = await provider.send(email());
    expect(messageId).toMatch(/^msg_/);
    expect(await inbox()).toEqual([
      expect.objectContaining({ id: messageId, subject: 'Order FO-100042 confirmed' }),
    ]);
  });

  it('the same idempotency key never sends a second email', async () => {
    const input = email();
    const first = await provider.send(input);
    const second = await provider.send(input);
    expect(second.messageId).toBe(first.messageId);
    expect(await inbox()).toHaveLength(1);
  });

  it('classifies 503 as transient (the job retries) and then succeeds', async () => {
    await admin('/_sim/faults', { failNext: { count: 2, status: 503 } });
    const input = email();
    for (let i = 0; i < 2; i += 1) {
      await expect(provider.send(input)).rejects.toMatchObject({ kind: 'transient', status: 503 });
    }
    expect((await provider.send(input)).messageId).toMatch(/^msg_/);
  });

  it('passes Retry-After on 429', async () => {
    await admin('/_sim/faults', { failNext: { count: 1, status: 429, retryAfterSeconds: 2 } });
    const error = await provider.send(email()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EmailProviderError);
    expect(error).toMatchObject({ kind: 'transient', status: 429, retryAfterMs: 2000 });
  });

  it('classifies a hard bounce as permanent', async () => {
    await expect(provider.send({ ...email(), to: 'nobody@bounce.test' })).rejects.toMatchObject({
      kind: 'permanent',
      status: 422,
      code: 'hard_bounce',
    });
  });

  it('a timeout is transient, and the retry with the same key returns the first message', async () => {
    await admin('/_sim/faults', { timeoutNext: { count: 1, hangMs: 1_000 } });
    const input = email();
    await expect(provider.send(input)).rejects.toMatchObject({ kind: 'transient' });
    const retry = await provider.send(input);
    expect(await inbox()).toEqual([expect.objectContaining({ id: retry.messageId })]);
  });
});
