import { type PaymentStatus } from '@fena/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { shouldPoll } from '../app/timing';
import { createApiClient } from '../api/client';
import { browserLocation } from '../lib/browserLocation';
import { mockDb } from '../mocks/db';
import { ALICE, aliceSession, renderApp, TEST_API_BASE_URL } from '../test/renderApp';

const NOW = () => new Date().toISOString();

function seed(paymentStatus: PaymentStatus, extra: Parameters<typeof mockDb.seedOrder>[1] = {}) {
  const base = { paymentStatus, ...extra };
  if (paymentStatus !== 'pending' && paymentStatus !== 'expired') {
    Object.assign(base, { paidAt: NOW() });
  }
  if (paymentStatus === 'refund_pending' || paymentStatus === 'refunded') {
    Object.assign(base, {
      refund: {
        id: crypto.randomUUID(),
        status: paymentStatus === 'refunded' ? 'succeeded' : 'pending',
        amountMinor: 12_000,
        failureReason: null,
        createdAt: NOW(),
        processedAt: paymentStatus === 'refunded' ? NOW() : null,
      },
    });
  }
  return mockDb.seedOrder(ALICE, base);
}

async function openOrder(orderId: string) {
  const utils = renderApp({ path: `/orders/${orderId}`, session: aliceSession() });
  await screen.findByRole('heading', { name: /^Order FO-/ });
  return utils;
}

describe('OrderDetailPage: actions per state (tab 2, section 4.6)', () => {
  it('open / pending: pay with success and declined shortcuts, no refund', async () => {
    const order = seed('pending');
    await openOrder(order.id);
    const badges = screen.getByTestId('status-badges');
    expect(badges).toHaveTextContent('Open');
    expect(badges).toHaveTextContent('Awaiting payment');
    expect(screen.getByRole('button', { name: 'Pay £120.00' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Success card' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Declined card' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /refund/i })).not.toBeInTheDocument();
    expect(screen.getByTestId('countdown')).toHaveTextContent(/^\d+:\d{2}$/);
  });

  it('confirmed / paid: refund only', async () => {
    const order = seed('paid');
    await openOrder(order.id);
    expect(screen.getByRole('button', { name: 'Request a full refund' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Pay/ })).not.toBeInTheDocument();
  });

  it.each([
    [
      'refund_pending',
      'No actions available while the refund is processing.',
      'Refund in progress',
    ],
    ['refunded', 'No further actions for this order.', 'Refunded'],
    ['expired', 'No further actions for this order.', 'Cancelled'],
  ] as const)('%s: no actions', async (status, text, title) => {
    const order = seed(status);
    await openOrder(order.id);
    expect(screen.getByTestId('no-actions')).toHaveTextContent(text);
    expect(screen.getByText(title, { selector: 'p' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Pay|refund/i })).not.toBeInTheDocument();
  });

  it('never offers payment for an overdue order: the read expires it first', async () => {
    const order = seed('pending', { expiresAt: new Date(Date.now() - 1_000).toISOString() });
    await openOrder(order.id);
    expect(screen.getByTestId('status-badges')).toHaveTextContent('Cancelled');
    expect(screen.queryByRole('button', { name: /^Pay/ })).not.toBeInTheDocument();
  });

  it('shows a declined last attempt with the option to try again', async () => {
    const order = seed('pending', {
      lastPaymentAttempt: {
        id: crypto.randomUUID(),
        status: 'failed',
        amountMinor: 12_000,
        failureReason: 'card_declined',
        createdAt: NOW(),
        updatedAt: NOW(),
      },
    });
    await openOrder(order.id);
    const alert = screen.getByText('Last payment attempt failed').closest('[role="alert"]');
    expect(alert).toHaveTextContent('The card was declined. You can try again');
    expect(screen.getByRole('button', { name: 'Pay £120.00' })).toBeEnabled();
  });

  it('starts the hosted checkout with the chosen test card and redirects to it', async () => {
    const assign = vi.spyOn(browserLocation, 'assign').mockImplementation(() => undefined);
    const order = seed('pending');
    const { user } = await openOrder(order.id);
    await user.click(screen.getByRole('button', { name: 'Declined card' }));
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(assign.mock.calls[0]?.[0]).toMatch(
      new RegExp(
        `/orders/${order.id}\\?payment_intent=.+&redirect_status=processing&card=declined$`,
      ),
    );
  });

  it('reports an order that expired meanwhile and refreshes it', async () => {
    vi.spyOn(browserLocation, 'assign').mockImplementation(() => undefined);
    const order = seed('pending');
    const { user } = await openOrder(order.id);
    // The order expires on the server while the page shows it as payable.
    order.expiresAt = new Date(Date.now() - 1).toISOString();
    await user.click(screen.getByRole('button', { name: 'Pay £120.00' }));
    expect(await screen.findByText(/has expired and can no longer be paid/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('status-badges')).toHaveTextContent('Cancelled'));
  });

  it('requests a refund after confirmation and shows it as processing', async () => {
    const order = seed('paid');
    const { user } = await openOrder(order.id);
    await user.click(screen.getByRole('button', { name: 'Request a full refund' }));
    const actions = screen.getByRole('group', { name: 'Order actions' });
    expect(actions).toHaveTextContent('Refund £120.00 to the original card?');
    await user.click(within(actions).getByRole('button', { name: 'Confirm refund' }));

    expect(await screen.findByText('Refund in progress')).toBeInTheDocument();
    expect(screen.getByTestId('status-badges')).toHaveTextContent('Refund pending');
    expect(screen.getByTestId('no-actions')).toBeInTheDocument();
  });

  it('polls a pending refund until it is refunded', async () => {
    mockDb.setOutcomeDelay(0);
    const order = seed('paid');
    const { user } = await openOrder(order.id);
    await user.click(screen.getByRole('button', { name: 'Request a full refund' }));
    await user.click(screen.getByRole('button', { name: 'Confirm refund' }));
    expect(await screen.findByText('Refund in progress')).toBeInTheDocument();
    // The next poll (3 s) brings the provider's result.
    await waitFor(() => expect(screen.getByTestId('status-badges')).toHaveTextContent('Refunded'), {
      timeout: 4_500,
    });
    expect(screen.getByText(/was refunded/)).toBeInTheDocument();
  });

  it('shows a permanently failed refund with its reason and allows asking again', async () => {
    mockDb.setOutcomeDelay(0);
    mockDb.failNextRefunds(1);
    const order = seed('paid');
    const { user } = await openOrder(order.id);
    await user.click(screen.getByRole('button', { name: 'Request a full refund' }));
    await user.click(screen.getByRole('button', { name: 'Confirm refund' }));
    expect(await screen.findByText('Refund in progress')).toBeInTheDocument();

    const again = await screen.findByRole(
      'button',
      { name: 'Request the refund again' },
      { timeout: 4_500 },
    );
    const failed = screen.getByText('Refund failed').closest('[role="alert"]');
    expect(failed).toHaveTextContent('The bank declined the refund. You can request it again.');
    expect(screen.getByTestId('status-badges')).toHaveTextContent('Paid');

    // Asking again is a new request (new key), and this time it goes through.
    await user.click(again);
    await user.click(screen.getByRole('button', { name: 'Confirm refund' }));
    expect(await screen.findByText('Refund in progress')).toBeInTheDocument();
  });

  it('when the countdown reaches zero it refetches and shows the order as cancelled', async () => {
    const order = seed('pending', { expiresAt: new Date(Date.now() + 1_200).toISOString() });
    await openOrder(order.id);
    expect(screen.getByTestId('countdown')).toBeInTheDocument();
    // Faster than the 3 s polling: the countdown's refetch brings the server's expiry.
    await waitFor(
      () => expect(screen.getByTestId('status-badges')).toHaveTextContent('Cancelled'),
      { timeout: 2_600 },
    );
    expect(screen.queryByRole('button', { name: /^Pay/ })).not.toBeInTheDocument();
  });

  it('shows not found for another customer’s order', async () => {
    const order = mockDb.seedOrder('Sean.Murphy@example.ie');
    renderApp({ path: `/orders/${order.id}`, session: aliceSession() });
    expect(await screen.findByText('Order not found')).toBeInTheDocument();
  });
});

describe('shouldPoll', () => {
  it('polls only while the order waits for payment, expiry or a refund', () => {
    expect(shouldPoll({ paymentStatus: 'pending' })).toBe(true);
    expect(shouldPoll({ paymentStatus: 'refund_pending' })).toBe(true);
    for (const paymentStatus of ['paid', 'refunded', 'expired'] as const) {
      expect(shouldPoll({ paymentStatus })).toBe(false);
    }
    expect(shouldPoll(undefined)).toBe(false);
  });

  it('keeps polling while a late payment or its automatic refund is unsettled', () => {
    const attempt = (status: 'processing' | 'succeeded') => ({
      id: crypto.randomUUID(),
      status,
      amountMinor: 12_000,
      failureReason: null,
      createdAt: NOW(),
      updatedAt: NOW(),
    });
    const refund = (status: 'pending' | 'succeeded') => ({
      id: crypto.randomUUID(),
      status,
      amountMinor: 12_000,
      failureReason: null,
      createdAt: NOW(),
      processedAt: null,
    });
    expect(
      shouldPoll({ paymentStatus: 'expired', lastPaymentAttempt: attempt('processing') }),
    ).toBe(true);
    expect(
      shouldPoll({
        paymentStatus: 'expired',
        lastPaymentAttempt: attempt('succeeded'),
        automaticRefund: refund('pending'),
      }),
    ).toBe(true);
    expect(
      shouldPoll({
        paymentStatus: 'expired',
        lastPaymentAttempt: attempt('succeeded'),
        automaticRefund: refund('succeeded'),
      }),
    ).toBe(false);
  });
});

describe('OrderDetailPage: automatic refunds', () => {
  const automaticRefund = (status: 'pending' | 'succeeded' | 'failed') => ({
    id: crypto.randomUUID(),
    status,
    amountMinor: 1_196,
    failureReason: status === 'failed' ? 'expired_card' : null,
    createdAt: NOW(),
    processedAt: status === 'pending' ? null : NOW(),
  });
  const alertFor = (title: string) =>
    screen.getByText(title).closest('[role="alert"], [role="status"]');

  it('explains a late payment on an expired order that was refunded', async () => {
    const order = seed('expired', { automaticRefund: automaticRefund('succeeded') });
    await openOrder(order.id);
    expect(screen.getByText('Cancelled', { selector: 'p' })).toBeInTheDocument();
    expect(alertFor('Payment refunded')).toHaveTextContent(
      /Your payment arrived after the order expired, so it was refunded automatically \(£11\.96\) on /,
    );
  });

  it('says a late payment is being refunded while the refund is pending', async () => {
    const order = seed('expired', { automaticRefund: automaticRefund('pending') });
    await openOrder(order.id);
    expect(alertFor('Refunding your payment')).toHaveTextContent(
      'Your payment arrived after the order expired, so it is being refunded automatically (£11.96).',
    );
  });

  it('explains an extra payment on a paid order and a failed automatic refund', async () => {
    const order = seed('paid', { automaticRefund: automaticRefund('failed') });
    await openOrder(order.id);
    expect(alertFor('Automatic refund failed')).toHaveTextContent(
      /We received an extra payment for this order, but refunding it \(£11\.96\) failed\./,
    );
  });

  it('shows nothing extra without an automatic refund', async () => {
    const order = seed('expired');
    await openOrder(order.id);
    expect(screen.queryByText(/refunded automatically/)).not.toBeInTheDocument();
  });
});

describe('OrderDetailPage: payment against the real API rules (F4)', () => {
  /** A client whose fetch records every payment request's Idempotency-Key. */
  function recordingClient(failFirst = false) {
    const keys: string[] = [];
    let calls = 0;
    const client = createApiClient({
      baseUrl: TEST_API_BASE_URL,
      getCustomerEmail: () => ALICE,
      fetch: (input, init) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith('/payments')) {
          keys.push(new Headers(init?.headers).get('Idempotency-Key') ?? '');
          calls += 1;
          if (failFirst && calls === 1) return Promise.reject(new TypeError('Failed to fetch'));
        }
        return globalThis.fetch(input, init);
      },
    });
    return { client, keys };
  }

  it('uses a new idempotency key for every Pay click', async () => {
    vi.spyOn(browserLocation, 'assign').mockImplementation(() => undefined);
    const order = seed('pending');
    const { client, keys } = recordingClient();
    const { user } = renderApp({
      path: `/orders/${order.id}`,
      session: aliceSession(),
      apiClient: client,
    });
    await screen.findByRole('heading', { name: /^Order FO-/ });

    await user.click(screen.getByRole('button', { name: 'Declined card' }));
    await waitFor(() => expect(keys).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: 'Success card' }));
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('retries a click that failed on the network with the same key', async () => {
    const assign = vi.spyOn(browserLocation, 'assign').mockImplementation(() => undefined);
    const order = seed('pending');
    const { client, keys } = recordingClient(true);
    const { user } = renderApp({
      path: `/orders/${order.id}`,
      session: aliceSession(),
      apiClient: client,
    });
    await screen.findByRole('heading', { name: /^Order FO-/ });

    await user.click(screen.getByRole('button', { name: 'Pay £120.00' }));
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1), { timeout: 3_000 });
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it('after the checkout return, shows that the payment is being confirmed', async () => {
    const order = seed('pending', {
      lastPaymentAttempt: {
        id: crypto.randomUUID(),
        status: 'processing',
        amountMinor: 12_000,
        failureReason: null,
        createdAt: NOW(),
        updatedAt: NOW(),
      },
    });
    renderApp({
      path: `/orders/${order.id}?payment_intent=pi_1&redirect_status=processing`,
      session: aliceSession(),
    });
    expect(await screen.findByText('Confirming your payment')).toBeInTheDocument();
  });

  it('words a declined attempt with the exported failure reasons', async () => {
    const order = seed('pending', {
      lastPaymentAttempt: {
        id: crypto.randomUUID(),
        status: 'failed',
        amountMinor: 12_000,
        failureReason: 'insufficient_funds',
        createdAt: NOW(),
        updatedAt: NOW(),
      },
    });
    await openOrder(order.id);
    expect(screen.getByText(/The card has insufficient funds\./)).toBeInTheDocument();
  });

  it('offers no actions on a zero-total order (nothing to pay or refund)', async () => {
    const order = seed('paid', {
      totals: {
        subtotalNetMinor: 10_000,
        discountTotalMinor: 10_000,
        vatTotalMinor: 0,
        totalMinor: 0,
      },
    });
    await openOrder(order.id);
    expect(screen.getByText(/paid in full by your coupon/i)).toBeInTheDocument();
    expect(screen.getByTestId('no-actions')).toBeInTheDocument();
  });
});
