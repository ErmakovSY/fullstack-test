// Contract tests: the PaymentProvider adapter against the running payment-sim.
import { type Server, createServer } from 'node:http';
import { type AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HttpPaymentProvider, ProviderError } from '../src/providers/payment-provider.js';
import { verifyWebhookSignature } from '../src/providers/webhook-signature.js';
import {
  CARDS,
  type PaymentSimAccount,
  paymentSim,
  paymentSimUrl,
  registerPaymentAccount,
  waitFor,
  webhookHost,
} from './support/sims.js';

let receiver: Server;
const received: { body: string; signature: string | undefined }[] = [];
let account: PaymentSimAccount;
let provider: HttpPaymentProvider;
let sim: ReturnType<typeof paymentSim>;

beforeAll(async () => {
  receiver = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      const signature = req.headers['fena-signature'];
      received.push({ body, signature: typeof signature === 'string' ? signature : undefined });
      res.writeHead(200).end();
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, '0.0.0.0', resolve));
  const port = (receiver.address() as AddressInfo).port;
  account = await registerPaymentAccount(`http://${webhookHost()}:${port}/webhooks/payments`);
  sim = paymentSim(account);
  provider = new HttpPaymentProvider({
    baseUrl: paymentSimUrl(),
    apiKey: account.apiKey,
    timeoutMs: 500,
    retryBaseMs: 20,
  });
});
afterAll(() => new Promise<void>((resolve) => receiver.close(() => resolve())));
beforeEach(async () => {
  received.length = 0;
  await sim.reset();
});

const key = () => `test-${Math.random().toString(36).slice(2)}`;
const intentInput = (idempotencyKey = key()) => ({
  amount: 27_599,
  currency: 'GBP',
  expiresAt: new Date(Date.now() + 10 * 60_000),
  metadata: { order_id: 'order-1', attempt_id: 'attempt-1' },
  returnUrl: 'http://localhost:5173/orders/order-1',
  idempotencyKey,
});

describe('PaymentProvider adapter against payment-sim', () => {
  it('creates an intent with a checkout URL and the expiry, idempotently', async () => {
    const input = intentInput();
    const intent = await provider.createIntent(input);
    expect(intent).toMatchObject({
      status: 'requires_payment_method',
      amount: 27_599,
      currency: 'gbp',
      metadata: { order_id: 'order-1', attempt_id: 'attempt-1' },
    });
    expect(intent.checkoutUrl).toContain(`/checkout/${intent.id}`);
    expect(Math.abs(intent.expiresAt.getTime() - input.expiresAt.getTime())).toBeLessThan(1000);
    expect((await provider.createIntent(input)).id).toBe(intent.id);
    expect((await provider.getIntent(intent.id)).status).toBe('requires_payment_method');
  });

  it('retries 5xx with the same key and succeeds', async () => {
    await sim.faults({ failNext: { count: 2, status: 503 } });
    const intent = await provider.createIntent(intentInput());
    expect(intent.id).toMatch(/^pi_/);
  });

  it('a timeout is retried with the same key and does not create a second intent', async () => {
    await sim.faults({ timeoutNext: { count: 1, hangMs: 1_500 } });
    const input = intentInput();
    const intent = await provider.createIntent(input);
    // The first call timed out after it was processed; the retry got the same intent back.
    const again = await new HttpPaymentProvider({
      baseUrl: paymentSimUrl(),
      apiKey: account.apiKey,
    }).createIntent(input);
    expect(again.id).toBe(intent.id);
  });

  it('classifies a 4xx as permanent and does not retry it', async () => {
    const error = await provider
      .createIntent({ ...intentInput(), amount: 0 })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ kind: 'permanent', status: 400 });
    const missing = await provider.getIntent('pi_missing').catch((e: unknown) => e);
    expect(missing).toMatchObject({ kind: 'permanent', status: 404 });
  });

  it('gives up with a transient error when the provider keeps failing', async () => {
    await sim.faults({ failNext: { count: 5, status: 500 } });
    const error = await provider.createIntent(intentInput()).catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: 'transient', status: 500 });
  });

  it('delivers a signed payment_intent.succeeded webhook after checkout', async () => {
    const intent = await provider.createIntent(intentInput());
    await sim.pay(intent.id, CARDS.success);
    const delivery = await waitFor('webhook', () => received[0]);
    expect(
      verifyWebhookSignature({
        payload: delivery.body,
        header: delivery.signature,
        secret: account.webhookSecret,
      }),
    ).toMatchObject({ ok: true });
    expect(JSON.parse(delivery.body)).toMatchObject({
      type: 'payment_intent.succeeded',
      data: { object: { id: intent.id, status: 'succeeded', metadata: { order_id: 'order-1' } } },
    });
  });

  it('reports a declined card on the intent and by webhook', async () => {
    const intent = await provider.createIntent(intentInput());
    await sim.pay(intent.id, CARDS.declined);
    expect(await provider.getIntent(intent.id)).toMatchObject({
      status: 'failed',
      lastPaymentError: { code: 'card_declined' },
    });
    const delivery = await waitFor('webhook', () => received[0]);
    expect(JSON.parse(delivery.body)).toMatchObject({ type: 'payment_intent.payment_failed' });
  });

  it('cancels an open intent, and refuses to cancel a paid one', async () => {
    const open = await provider.createIntent(intentInput());
    expect((await provider.cancelIntent(open.id, key())).status).toBe('canceled');
    const paid = await provider.createIntent(intentInput());
    await sim.pay(paid.id, CARDS.success);
    expect(await provider.cancelIntent(paid.id, key()).catch((e: unknown) => e)).toMatchObject({
      kind: 'permanent',
      status: 409,
    });
  });

  it('refunds a paid intent asynchronously, once per key', async () => {
    const intent = await provider.createIntent(intentInput());
    await sim.pay(intent.id, CARDS.success);
    const refundKey = key();
    const refund = await provider.createRefund({
      paymentIntentId: intent.id,
      amount: 27_599,
      idempotencyKey: refundKey,
    });
    expect(refund).toMatchObject({ status: 'pending', paymentIntentId: intent.id, amount: 27_599 });
    expect(
      (
        await provider.createRefund({
          paymentIntentId: intent.id,
          amount: 27_599,
          idempotencyKey: refundKey,
        })
      ).id,
    ).toBe(refund.id);
    await waitFor(
      'refund settled',
      async () => (await provider.getRefund(refund.id)).status === 'succeeded',
    );
    await waitFor('refund webhook', () =>
      received.find((r) => (JSON.parse(r.body) as { type: string }).type === 'refund.succeeded'),
    );
  });
});
