// Payment provider behaviour: intents, card outcomes, refunds, events and webhook delivery.
import { createHmac, randomBytes } from 'node:crypto';
import {
  type Account,
  type Intent,
  type Refund,
  type Store,
  type WebhookEventRow,
} from './store.js';

export interface SimulatorOptions {
  publicUrl: string;
  webhookRetryBaseMs: number;
  webhookMaxAttempts: number;
  webhookTimeoutMs: number;
  refundDelayMs: number;
  slowCardMs: number;
  now?: () => number;
  log?: (message: string, extra?: Record<string, unknown>) => void;
}

/** Test cards shown on the hosted checkout. */
export const TEST_CARDS = {
  success: { number: '4242424242424242', label: 'Succeeds' },
  declined: { number: '4000000000000002', label: 'Declined (card_declined)' },
  insufficient_funds: { number: '4000000000009995', label: 'Declined (insufficient_funds)' },
  three_d_secure: { number: '4000000000003220', label: '3-D Secure authentication' },
  slow: { number: '4000000000000077', label: 'Slow processing, then succeeds' },
} as const;
export type TestCard = keyof typeof TEST_CARDS;

export function cardByNumber(number: string): TestCard | null {
  const digits = number.replace(/\s+/g, '');
  for (const [name, card] of Object.entries(TEST_CARDS)) {
    if (card.number === digits || name === digits) return name as TestCard;
  }
  return null;
}

export class SimError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly type = 'invalid_request_error',
  ) {
    super(message);
  }
  toBody() {
    return { error: { type: this.type, code: this.code, message: this.message } };
  }
}

export const newId = (prefix: string) => `${prefix}_${randomBytes(12).toString('hex')}`;

/** `Fena-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`. */
export function signPayload(secret: string, payload: string, timestamp: number): string {
  const signature = createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex');
  return `t=${timestamp},v1=${signature}`;
}

export function intentObject(intent: Intent, publicUrl: string) {
  return {
    id: intent.id,
    object: 'payment_intent' as const,
    amount: intent.amount,
    currency: intent.currency,
    status: intent.status,
    expires_at: Math.floor(intent.expiresAt / 1000),
    metadata: intent.metadata,
    return_url: intent.returnUrl,
    checkout_url: `${publicUrl}/checkout/${intent.id}`,
    last_payment_error: intent.lastErrorCode
      ? { code: intent.lastErrorCode, message: intent.lastErrorMessage ?? intent.lastErrorCode }
      : null,
    created: Math.floor(intent.createdAt / 1000),
  };
}

export function refundObject(refund: Refund) {
  return {
    id: refund.id,
    object: 'refund' as const,
    payment_intent: refund.intentId,
    amount: refund.amount,
    status: refund.status,
    failure_reason: refund.failureReason,
    created: Math.floor(refund.createdAt / 1000),
  };
}

const DECLINES: Partial<Record<TestCard, { code: string; message: string }>> = {
  declined: { code: 'card_declined', message: 'Your card was declined.' },
  insufficient_funds: { code: 'insufficient_funds', message: 'Your card has insufficient funds.' },
};

export class Simulator {
  private ticking = false;
  private readonly now: () => number;

  constructor(
    readonly store: Store,
    readonly options: SimulatorOptions,
  ) {
    this.now = options.now ?? Date.now;
  }

  private log(message: string, extra?: Record<string, unknown>) {
    this.options.log?.(message, extra);
  }

  // --- intents --------------------------------------------------------------------------

  createIntent(
    account: Account,
    input: {
      amount: number;
      currency: string;
      expiresAt: number;
      metadata: Record<string, string>;
      returnUrl: string | null;
    },
  ) {
    if (input.expiresAt <= this.now()) {
      throw new SimError(400, 'expires_at_in_past', 'expires_at must be in the future');
    }
    const intent: Intent = {
      id: newId('pi'),
      accountKey: account.apiKey,
      amount: input.amount,
      currency: input.currency.toLowerCase(),
      status: 'requires_payment_method',
      expiresAt: input.expiresAt,
      metadata: input.metadata,
      returnUrl: input.returnUrl,
      lastErrorCode: null,
      lastErrorMessage: null,
      settleAt: null,
      settleOutcome: null,
      createdAt: this.now(),
    };
    this.store.insertIntent(intent);
    return intent;
  }

  requireIntent(id: string, account?: Account): Intent {
    const intent = this.store.getIntent(id, account?.apiKey);
    if (!intent) throw new SimError(404, 'resource_missing', `No such payment_intent: ${id}`);
    return intent;
  }

  cancelIntent(account: Account, id: string): Intent {
    const intent = this.requireIntent(id, account);
    if (intent.status === 'canceled') return intent;
    if (intent.status === 'succeeded' || intent.status === 'processing') {
      throw new SimError(
        409,
        'payment_intent_unexpected_state',
        `Cannot cancel a ${intent.status} payment_intent`,
      );
    }
    this.store.updateIntent(id, { status: 'canceled' });
    const canceled = this.requireIntent(id, account);
    this.emit(account, 'payment_intent.canceled', intentObject(canceled, this.options.publicUrl));
    return canceled;
  }

  /** The customer submits a card on the hosted checkout. */
  pay(intentId: string, card: TestCard): { intent: Intent; next: 'done' | 'three_d_secure' } {
    const intent = this.requireIntent(intentId);
    this.assertPayable(intent);
    const account = this.accountOf(intent);
    if (card === 'three_d_secure') return { intent, next: 'three_d_secure' };
    if (card === 'slow') {
      const slowMs = account.faults.slowCardMs ?? this.options.slowCardMs;
      this.store.updateIntent(intent.id, {
        status: 'processing',
        settleAt: this.now() + slowMs,
        settleOutcome: 'succeeded',
      });
      return { intent: this.requireIntent(intent.id), next: 'done' };
    }
    const decline = DECLINES[card];
    return {
      intent: this.settle(account, intent, decline ? 'failed' : 'succeeded', decline),
      next: 'done',
    };
  }

  /** Result of the 3-D Secure step. */
  authenticate(intentId: string, passed: boolean): Intent {
    const intent = this.requireIntent(intentId);
    this.assertPayable(intent);
    return this.settle(
      this.accountOf(intent),
      intent,
      passed ? 'succeeded' : 'failed',
      passed
        ? undefined
        : { code: 'authentication_failed', message: '3-D Secure authentication failed.' },
    );
  }

  private assertPayable(intent: Intent) {
    if (intent.status !== 'requires_payment_method') {
      throw new SimError(
        409,
        'payment_intent_unexpected_state',
        `This payment is ${intent.status}.`,
      );
    }
    if (this.now() >= intent.expiresAt) {
      throw new SimError(409, 'checkout_expired', 'This checkout has expired.');
    }
  }

  private settle(
    account: Account,
    intent: Intent,
    outcome: 'succeeded' | 'failed',
    error?: { code: string; message: string },
  ): Intent {
    this.store.updateIntent(intent.id, {
      status: outcome,
      lastErrorCode: error?.code ?? null,
      lastErrorMessage: error?.message ?? null,
      settleAt: null,
      settleOutcome: null,
    });
    const settled = this.requireIntent(intent.id);
    this.emit(
      account,
      outcome === 'succeeded' ? 'payment_intent.succeeded' : 'payment_intent.payment_failed',
      intentObject(settled, this.options.publicUrl),
    );
    return settled;
  }

  private accountOf(intent: Intent): Account {
    const account = this.store.getAccount(intent.accountKey);
    if (!account) throw new SimError(404, 'account_missing', 'Account no longer exists');
    return account;
  }

  // --- refunds --------------------------------------------------------------------------

  createRefund(
    account: Account,
    input: { paymentIntent: string; amount?: number | undefined },
  ): Refund {
    const intent = this.requireIntent(input.paymentIntent, account);
    if (intent.status !== 'succeeded') {
      throw new SimError(
        400,
        'charge_not_succeeded',
        'Only a succeeded payment_intent can be refunded',
      );
    }
    if (this.store.activeRefundFor(intent.id)) {
      throw new SimError(
        409,
        'charge_already_refunded',
        'This payment_intent already has a refund',
      );
    }
    const amount = input.amount ?? intent.amount;
    if (amount !== intent.amount) {
      throw new SimError(400, 'partial_refund_not_supported', 'Only full refunds are supported');
    }
    const failNext = account.faults.failNextRefunds ?? 0;
    if (failNext > 0)
      this.store.setFaults(account.apiKey, { ...account.faults, failNextRefunds: failNext - 1 });
    const refund: Refund = {
      id: newId('re'),
      accountKey: account.apiKey,
      intentId: intent.id,
      amount,
      status: 'pending',
      failureReason: null,
      completeAt: this.now() + this.options.refundDelayMs,
      outcome: failNext > 0 ? 'failed' : 'succeeded',
      createdAt: this.now(),
    };
    this.store.insertRefund(refund);
    return refund;
  }

  // --- events and delivery --------------------------------------------------------------

  emit(account: Account, type: string, object: unknown): WebhookEventRow {
    const now = this.now();
    const id = newId('evt');
    const payload = JSON.stringify({ id, type, created: Math.floor(now / 1000), data: { object } });
    const faults = account.faults.webhooks ?? {};
    let status: WebhookEventRow['status'] = 'pending';
    let nextAttemptAt = now + (faults.delayMs ?? 0);
    if ((faults.dropNext ?? 0) > 0) {
      status = 'dropped';
      this.store.setFaults(account.apiKey, {
        ...account.faults,
        webhooks: { ...faults, dropNext: (faults.dropNext ?? 0) - 1 },
      });
    } else if (faults.reorderWindowMs) {
      // All events of one window become due together and go out newest first.
      const window = faults.reorderWindowMs;
      nextAttemptAt = Math.ceil((nextAttemptAt + 1) / window) * window;
    }
    const event: WebhookEventRow = {
      id,
      accountKey: account.apiKey,
      type,
      payload,
      status,
      attempts: 0,
      nextAttemptAt,
      lastError: status === 'dropped' ? 'dropped by fault injection' : null,
      deliveredAt: null,
      createdAt: now,
    };
    this.store.insertEvent(event);
    this.log('event created', { id, type, status });
    return event;
  }

  /** One scheduler pass: settle slow payments and refunds, then deliver due webhooks. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const now = this.now();
      for (const intent of this.store.dueSettlements(now)) {
        this.settle(this.accountOf(intent), intent, intent.settleOutcome ?? 'succeeded');
      }
      for (const refund of this.store.dueRefunds(now)) {
        const failed = refund.outcome === 'failed';
        this.store.completeRefund(
          refund.id,
          refund.outcome,
          failed ? 'refund_declined_by_bank' : null,
        );
        const account = this.store.getAccount(refund.accountKey);
        const completed = account ? this.store.getRefund(refund.id, account.apiKey) : null;
        if (account && completed) {
          this.emit(
            account,
            failed ? 'refund.failed' : 'refund.succeeded',
            refundObject(completed),
          );
        }
      }
      const due = this.store.dueEvents(this.now());
      // Events held by a reorder window go out newest first.
      due.sort((a, b) => {
        const reorder = (e: WebhookEventRow) =>
          Boolean(this.store.getAccount(e.accountKey)?.faults.webhooks?.reorderWindowMs);
        if (reorder(a) && reorder(b) && a.accountKey === b.accountKey)
          return (b.seq ?? 0) - (a.seq ?? 0);
        return 0;
      });
      for (const event of due) await this.deliver(event);
    } finally {
      this.ticking = false;
    }
  }

  async deliver(event: WebhookEventRow): Promise<void> {
    const account = this.store.getAccount(event.accountKey);
    const attempts = event.attempts + 1;
    if (!account?.webhookUrl) {
      this.store.updateEvent(event.id, {
        status: 'failed',
        attempts,
        nextAttemptAt: event.nextAttemptAt,
        lastError: 'no webhook URL registered',
        deliveredAt: null,
      });
      return;
    }
    const error = await this.post(account, event.payload);
    if (error === null) {
      if (account.faults.webhooks?.duplicate) await this.post(account, event.payload);
      this.store.updateEvent(event.id, {
        status: 'delivered',
        attempts,
        nextAttemptAt: event.nextAttemptAt,
        lastError: null,
        deliveredAt: this.now(),
      });
      return;
    }
    const exhausted = attempts >= this.options.webhookMaxAttempts;
    this.store.updateEvent(event.id, {
      status: exhausted ? 'failed' : 'pending',
      attempts,
      nextAttemptAt: this.now() + this.options.webhookRetryBaseMs * 2 ** (attempts - 1),
      lastError: error,
      deliveredAt: null,
    });
    this.log('webhook delivery failed', { id: event.id, attempts, error });
  }

  /** POSTs a signed payload; null on 2xx, otherwise the error. */
  private async post(account: Account, payload: string): Promise<string | null> {
    const timestamp = Math.floor(this.now() / 1000);
    try {
      const response = await fetch(account.webhookUrl ?? '', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'fena-signature': signPayload(account.webhookSecret, payload, timestamp),
          'user-agent': 'payment-sim/1.0',
        },
        body: payload,
        signal: AbortSignal.timeout(this.options.webhookTimeoutMs),
      });
      await response.body?.cancel();
      return response.ok ? null : `HTTP ${response.status}`;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  redeliver(account: Account, eventId: string): WebhookEventRow {
    const event = this.store.getEvent(eventId, account.apiKey);
    if (!event) throw new SimError(404, 'resource_missing', `No such event: ${eventId}`);
    this.store.updateEvent(event.id, {
      status: 'pending',
      attempts: event.attempts,
      nextAttemptAt: this.now(),
      lastError: event.lastError,
      deliveredAt: event.deliveredAt,
    });
    return { ...event, status: 'pending' };
  }
}
