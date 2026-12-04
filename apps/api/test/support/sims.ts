// Simulator control for integration tests. Each test file registers its own account (random API
// key, its own webhook URL), so resets and faults never touch development data or other workers.
import { randomBytes } from 'node:crypto';
import { requireEnv } from './env.js';

export const paymentSimUrl = () => requireEnv('PAYMENT_PROVIDER_URL').replace(/\/$/, '');
export const webhookHost = () => process.env.TEST_WEBHOOK_HOST ?? 'localhost';

export interface PaymentSimAccount {
  apiKey: string;
  webhookSecret: string;
}

async function call<T>(url: string, init: RequestInit & { apiKey?: string } = {}): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...(init.apiKey ? { authorization: `Bearer ${init.apiKey}` } : {}),
      ...(init.headers as Record<string, string> | undefined),
    },
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${init.method ?? 'GET'} ${url} → ${response.status} ${text}`);
  return (text ? JSON.parse(text) : null) as T;
}

export async function registerPaymentAccount(
  webhookUrl: string | null,
): Promise<PaymentSimAccount> {
  const apiKey = `sk_test_it_${randomBytes(8).toString('hex')}`;
  const webhookSecret = `whsec_it_${randomBytes(12).toString('hex')}`;
  await call(`${paymentSimUrl()}/_sim/accounts`, {
    method: 'POST',
    body: JSON.stringify({ apiKey, webhookUrl, webhookSecret }),
  });
  return { apiKey, webhookSecret };
}

export const paymentSim = (account: PaymentSimAccount) => ({
  reset: () => call(`${paymentSimUrl()}/_sim/reset`, { method: 'POST', apiKey: account.apiKey }),
  faults: (faults: object) =>
    call(`${paymentSimUrl()}/_sim/faults`, {
      method: 'POST',
      apiKey: account.apiKey,
      body: JSON.stringify(faults),
    }),
  events: () =>
    call<{ id: string; type: string; status: string; attempts: number; payload: unknown }[]>(
      `${paymentSimUrl()}/_sim/events`,
      { apiKey: account.apiKey },
    ),
  redeliver: (eventId: string) =>
    call(`${paymentSimUrl()}/_sim/events/${eventId}/redeliver`, {
      method: 'POST',
      apiKey: account.apiKey,
    }),
  /** What the customer does on the hosted checkout, as JSON. */
  pay: (intentId: string, card: string) =>
    call<{ status: string; next: string | null }>(`${paymentSimUrl()}/checkout/${intentId}/pay`, {
      method: 'POST',
      body: JSON.stringify({ card }),
    }),
  intent: (intentId: string) =>
    call<{ id: string; status: string }>(`${paymentSimUrl()}/v1/payment_intents/${intentId}`, {
      apiKey: account.apiKey,
    }),
});

export const CARDS = {
  success: '4242424242424242',
  declined: '4000000000000002',
  insufficientFunds: '4000000000009995',
  threeDSecure: '4000000000003220',
  slow: '4000000000000077',
} as const;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls until `check` returns a truthy value or the timeout passes. */
export async function waitFor<T>(
  label: string,
  check: () => Promise<T | undefined | null | false> | T | undefined | null | false,
  timeoutMs = 10_000,
  intervalMs = 50,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `timed out waiting for ${label}${last instanceof Error ? `: ${last.message}` : ''}`,
      );
    }
    await sleep(intervalMs);
  }
}
