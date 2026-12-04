// Payment start (tab 4, section 8): only for an open/pending order before expires_at. At most one
// open checkout per order (partial unique index): a second click, a second tab or a retry gets
// the open checkout back instead of a second intent, so the customer cannot be charged twice.
import { type StartPaymentResponse, type TestCardShortcut } from '@fena/shared';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { returnUrlFor } from '../config.js';
import { UNIQUE_VIOLATION, pgConstraint, pgErrorCode } from '../db/client.js';
import { paymentAttempts } from '../db/schema.js';
import { AppError } from '../errors.js';
import { type PaymentProvider, ProviderError } from '../providers/payment-provider.js';
import { type OrdersDeps, findOwnedOrder } from './orders.js';
import { type AttemptRow, type OrderRow, attemptView, loadOrderRow } from './order-view.js';

export interface PaymentsDeps extends OrdersDeps {
  payments: PaymentProvider;
  paymentReturnUrl: string;
}

const OPEN = ['open', 'processing'];

async function attemptByKey(deps: PaymentsDeps, key: string): Promise<AttemptRow | null> {
  const [row] = await deps.db
    .select()
    .from(paymentAttempts)
    .where(eq(paymentAttempts.idempotencyKey, key))
    .limit(1);
  return row ?? null;
}

async function openAttempt(deps: PaymentsDeps, orderId: string): Promise<AttemptRow | null> {
  const [row] = await deps.db
    .select()
    .from(paymentAttempts)
    .where(and(eq(paymentAttempts.orderId, orderId), inArray(paymentAttempts.status, OPEN)))
    .orderBy(desc(paymentAttempts.createdAt))
    .limit(1);
  return row ?? null;
}

/**
 * Makes sure the attempt has a provider intent. The provider call uses a key derived from the
 * attempt, so a retry after a timeout (or a resume from another tab) never creates a second one.
 */
async function ensureIntent(
  deps: PaymentsDeps,
  order: OrderRow,
  attempt: AttemptRow,
): Promise<AttemptRow> {
  if (attempt.providerIntentId && attempt.checkoutUrl) return attempt;
  let intent;
  try {
    intent = await deps.payments.createIntent({
      amount: attempt.amount,
      currency: order.currency,
      expiresAt: order.expiresAt,
      metadata: { order_id: order.id, attempt_id: attempt.id, order_number: order.orderNumber },
      returnUrl: returnUrlFor({ PAYMENT_RETURN_URL: deps.paymentReturnUrl }, order.id),
      idempotencyKey: `attempt-${attempt.id}`,
    });
  } catch (error) {
    if (error instanceof ProviderError) {
      deps.log?.warn(
        { attemptId: attempt.id, kind: error.kind, status: error.status },
        'payment provider error',
      );
      throw new AppError(
        'PAYMENT_PROVIDER_ERROR',
        'The payment provider is not available. Please try again.',
      );
    }
    throw error;
  }
  const [updated] = await deps.db
    .update(paymentAttempts)
    .set({ providerIntentId: intent.id, checkoutUrl: intent.checkoutUrl, updatedAt: new Date() })
    .where(eq(paymentAttempts.id, attempt.id))
    .returning();
  return updated ?? attempt;
}

function response(
  order: OrderRow,
  attempt: AttemptRow,
  resumed: boolean,
  testCard: TestCardShortcut | undefined,
): StartPaymentResponse {
  const url = new URL(attempt.checkoutUrl ?? '');
  if (testCard) url.searchParams.set('card', testCard);
  return {
    attempt: attemptView(attempt),
    checkoutUrl: url.toString(),
    expiresAt: order.expiresAt.toISOString(),
    resumed,
  };
}

export async function startPayment(
  deps: PaymentsDeps,
  input: {
    email: string;
    orderId: string;
    idempotencyKey: string;
    testCard?: TestCardShortcut | undefined;
  },
  now: Date,
): Promise<{ status: 200 | 201; body: StartPaymentResponse }> {
  const order = await findOwnedOrder(deps, input.email, input.orderId, now);

  // Same key again: the same answer (also for an order that has been paid since).
  const replayed = await attemptByKey(deps, input.idempotencyKey);
  if (replayed) {
    if (replayed.orderId !== order.id) {
      throw new AppError(
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was used for another order',
      );
    }
    const ready = OPEN.includes(replayed.status)
      ? await ensureIntent(deps, order, replayed)
      : replayed;
    if (!ready.checkoutUrl)
      throw new AppError('PAYMENT_PROVIDER_ERROR', 'The checkout could not be created');
    return { status: 200, body: response(order, ready, false, input.testCard) };
  }

  const state = { orderStatus: order.orderStatus, paymentStatus: order.paymentStatus } as never;
  if (order.paymentStatus === 'expired') {
    throw AppError.detailed(
      'ORDER_EXPIRED',
      'This order has expired and can no longer be paid',
      state,
    );
  }
  if (order.paymentStatus !== 'pending' || order.total === 0) {
    throw AppError.detailed('ORDER_NOT_PAYABLE', 'This order cannot be paid', state);
  }

  const resume = async (): Promise<{ status: 200; body: StartPaymentResponse } | null> => {
    const open = await openAttempt(deps, order.id);
    if (!open) return null;
    return {
      status: 200,
      body: response(order, await ensureIntent(deps, order, open), true, input.testCard),
    };
  };
  const resumed = await resume();
  if (resumed) return resumed;

  let attempt: AttemptRow;
  try {
    const [inserted] = await deps.db
      .insert(paymentAttempts)
      .values({
        orderId: order.id,
        idempotencyKey: input.idempotencyKey,
        amount: order.total,
        status: 'open',
      })
      .returning();
    if (!inserted) throw new Error('attempt insert returned nothing');
    attempt = inserted;
  } catch (error) {
    if (pgErrorCode(error) !== UNIQUE_VIOLATION) throw error;
    // Lost a race: another request opened a checkout (or used this key) first.
    if (pgConstraint(error) === 'payment_attempts_one_open_per_order') {
      const raced = await resume();
      if (raced) return raced;
    }
    return startPayment(deps, input, now);
  }
  const ready = await ensureIntent(deps, (await loadOrderRow(deps.db, order.id)) ?? order, attempt);
  return { status: 201, body: response(order, ready, false, input.testCard) };
}
