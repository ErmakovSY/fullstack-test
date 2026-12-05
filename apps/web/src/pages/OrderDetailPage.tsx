import { type Order, type TestCardShortcut } from '@fena/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useCallback, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { useApiClient } from '../api/apiClientContext';
import { CLIENT_ERROR_CODES, hasErrorCode, isApiError, toUserMessage } from '../api/errors';
import { newIdempotencyKey, useIdempotencyKey } from '../api/idempotency';
import { ordersApi } from '../api/ordersApi';
import { queryKeys } from '../app/queryKeys';
import { routePaths } from '../app/routePaths';
import { CHECKOUT_RETURN_POLL_MS, ORDER_POLL_MS, shouldPoll } from '../app/timing';
import { OrderLines } from '../components/order/OrderLines';
import { TotalsSummary } from '../components/order/TotalsSummary';
import { Alert } from '../components/ui/Alert';
import { StatusBadges } from '../components/ui/Badge';
import { LoadingBlock } from '../components/ui/Spinner';
import { buttonDanger, buttonPrimary, buttonSecondary, card } from '../components/ui/styles';
import {
  ATTEMPT_STATUS_LABELS,
  COUNTRY_NAMES,
  paymentFailureMessage,
  refundFailureMessage,
} from '../format/labels';
import { formatDateTime, formatDuration, formatMoney } from '../format/money';
import { browserLocation } from '../lib/browserLocation';
import { useCountdown } from '../lib/useCountdown';
import { useCustomer } from '../session/useSession';

export function OrderDetailPage() {
  const { orderId = '' } = useParams();
  const { email } = useCustomer();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const orderKey = queryKeys.order(email, orderId);
  // payment-sim sends the browser back here with ?payment_intent=…&redirect_status=…. The
  // redirect is informational: the order only changes when the signed webhook is applied, so
  // poll faster for a while to pick the result up quickly.
  const [searchParams] = useSearchParams();
  const returnStatus = searchParams.get('redirect_status');

  const query = useQuery({
    queryKey: orderKey,
    queryFn: ({ signal }) => ordersApi.getOrder(client, orderId, signal),
    refetchInterval: (q) => {
      if (!shouldPoll(q.state.data)) return false;
      // About 30 s of fast polling after the return, then the normal interval.
      return returnStatus && q.state.dataUpdateCount < 30 ? CHECKOUT_RETURN_POLL_MS : ORDER_POLL_MS;
    },
  });

  const refetchOrder = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.order(email, orderId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.orders(email) });
  }, [queryClient, email, orderId]);

  const back = (
    <Link to={routePaths.orders} className="text-sm font-medium text-indigo-700 hover:underline">
      &larr; All orders
    </Link>
  );

  if (query.isPending) {
    return (
      <section>
        {back}
        <LoadingBlock label="Loading order" />
      </section>
    );
  }
  if (query.isError) {
    const notFound = hasErrorCode(query.error, 'ORDER_NOT_FOUND', 'VALIDATION_ERROR');
    return (
      <section>
        {back}
        <div className="mt-4">
          <Alert
            tone={notFound ? 'warning' : 'danger'}
            title={notFound ? 'Order not found' : 'The order could not be loaded'}
            action={
              !notFound && (
                <button
                  type="button"
                  className={buttonSecondary}
                  onClick={() => void query.refetch()}
                >
                  Try again
                </button>
              )
            }
          >
            {notFound
              ? 'This order does not exist, or it belongs to another customer.'
              : toUserMessage(query.error)}
          </Alert>
        </div>
      </section>
    );
  }

  const order = query.data;
  return (
    <section>
      {back}
      <header className="mt-3 mb-6 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Order {order.orderNumber}</h1>
          <p className="text-sm text-slate-600">
            Placed {formatDateTime(order.createdAt)} · Delivery to{' '}
            {COUNTRY_NAMES[order.deliveryCountry]}
          </p>
        </div>
        <StatusBadges orderStatus={order.orderStatus} paymentStatus={order.paymentStatus} />
      </header>

      {/* Phone: status, payment and actions, then items. Desktop: items left, payment right. */}
      <div className="grid gap-6 lg:grid-cols-[1fr_22rem] lg:grid-rows-[auto_1fr] lg:items-start">
        <div className="lg:col-start-1 lg:row-start-1">
          <OrderStatusPanel order={order} onExpired={refetchOrder} returnStatus={returnStatus} />
        </div>
        <aside
          className="space-y-6 lg:sticky lg:top-20 lg:col-start-2 lg:row-span-2 lg:row-start-1"
          aria-label="Payment"
        >
          <div className={`${card} p-4`}>
            <TotalsSummary
              totals={order.totals}
              currency={order.currency}
              couponCode={order.coupon?.code}
            />
          </div>
          <OrderActions order={order} onStale={refetchOrder} />
        </aside>
        <div className={`${card} px-4 lg:col-start-1 lg:row-start-2`}>
          <h2 className="pt-4 text-base font-semibold">Items</h2>
          <OrderLines lines={order.lines} currency={order.currency} />
        </div>
      </div>
    </section>
  );
}

/** What is happening with the order: countdown, last payment attempt, refund. */
function OrderStatusPanel({
  order,
  onExpired,
  returnStatus,
}: {
  order: Order;
  onExpired: () => void;
  /** redirect_status from the checkout return URL, if the customer just came back. */
  returnStatus: string | null;
}) {
  const pending = order.paymentStatus === 'pending';
  const remaining = useCountdown(pending ? order.expiresAt : null, onExpired);
  const attempt = order.lastPaymentAttempt;
  const refund = order.refund;
  const zeroTotal = order.totals.totalMinor === 0;

  const items: ReactNode[] = [];

  if (pending && remaining !== null) {
    items.push(
      <Alert key="expiry" tone={remaining > 60_000 ? 'info' : 'warning'} title="Awaiting payment">
        {remaining > 0 ? (
          <>
            Pay within{' '}
            <span className="font-mono font-semibold" data-testid="countdown">
              {formatDuration(remaining)}
            </span>{' '}
            or the order is cancelled and the items are released.
          </>
        ) : (
          'The payment time is over. Checking the order status…'
        )}
      </Alert>,
    );
  }

  const awaitingWebhook =
    pending &&
    returnStatus !== null &&
    returnStatus !== 'failed' &&
    returnStatus !== 'canceled' &&
    attempt !== null &&
    attempt.status !== 'failed' &&
    attempt.status !== 'canceled';
  if (awaitingWebhook) {
    items.push(
      <Alert key="return" tone="info" title="Confirming your payment">
        Thanks, you are back from the checkout. We are waiting for the payment provider to confirm
        the result; this page updates automatically.
      </Alert>,
    );
  }

  if (attempt && order.paymentStatus === 'pending' && !awaitingWebhook) {
    if (attempt.status === 'failed') {
      items.push(
        <Alert key="attempt" tone="danger" title="Last payment attempt failed">
          {paymentFailureMessage(attempt.failureReason)} You can try again before the order expires.
        </Alert>,
      );
    } else if (attempt.status === 'open' || attempt.status === 'processing') {
      items.push(
        <Alert
          key="attempt"
          tone="info"
          title={`Payment ${ATTEMPT_STATUS_LABELS[attempt.status].toLowerCase()}`}
        >
          {attempt.status === 'processing'
            ? 'Your payment is being processed. This page updates automatically.'
            : 'A checkout is open for this order. Paying again resumes it instead of charging twice.'}
        </Alert>,
      );
    }
  }

  if (order.paymentStatus === 'paid') {
    items.push(
      <Alert key="paid" tone="success" title="Paid">
        {zeroTotal
          ? 'Paid in full by your coupon: no card payment was needed.'
          : `Payment received${order.paidAt ? ` on ${formatDateTime(order.paidAt)}` : ''}. A confirmation email is on its way.`}
      </Alert>,
    );
    if (refund?.status === 'failed') {
      items.push(
        <Alert key="refund" tone="danger" title="Refund failed">
          {refundFailureMessage(refund.failureReason)} You can request it again.
        </Alert>,
      );
    }
  }
  if (order.paymentStatus === 'refund_pending') {
    items.push(
      <Alert key="refund" tone="info" title="Refund in progress">
        Your refund of {formatMoney(refund?.amountMinor ?? order.totals.totalMinor, order.currency)}{' '}
        is being processed. This page updates automatically.
      </Alert>,
    );
  }
  if (order.paymentStatus === 'refunded') {
    items.push(
      <Alert key="refund" tone="neutral" title="Refunded">
        {formatMoney(refund?.amountMinor ?? order.totals.totalMinor, order.currency)} was refunded
        {refund?.processedAt ? ` on ${formatDateTime(refund.processedAt)}` : ''}.
      </Alert>,
    );
  }
  if (order.paymentStatus === 'expired') {
    items.push(
      <Alert key="expired" tone="neutral" title="Cancelled">
        This order expired before it was paid, so the items were released. Place a new order to buy
        them.
      </Alert>,
    );
  }

  const automatic = order.automaticRefund;
  if (automatic) {
    // A payment the order could not accept: it arrived after expiry, or the order was already paid.
    const amount = formatMoney(automatic.amountMinor, order.currency);
    const why =
      order.paymentStatus === 'expired'
        ? 'Your payment arrived after the order expired'
        : 'We received an extra payment for this order';
    if (automatic.status === 'failed') {
      items.push(
        <Alert key="automatic-refund" tone="danger" title="Automatic refund failed">
          {why}, but refunding it ({amount}) failed. {refundFailureMessage(automatic.failureReason)}{' '}
          Please contact us so we can return it.
        </Alert>,
      );
    } else if (automatic.status === 'succeeded') {
      items.push(
        <Alert key="automatic-refund" tone="info" title="Payment refunded">
          {why}, so it was refunded automatically ({amount})
          {automatic.processedAt ? ` on ${formatDateTime(automatic.processedAt)}` : ''}.
        </Alert>,
      );
    } else {
      items.push(
        <Alert key="automatic-refund" tone="info" title="Refunding your payment">
          {why}, so it is being refunded automatically ({amount}). This page updates automatically.
        </Alert>,
      );
    }
  }

  return items.length > 0 ? <div className="space-y-3">{items}</div> : null;
}

/**
 * The actions the API offers for the current state (`availableActions`, tab 2 section 4.6):
 * pay (with success / declined test-card shortcuts) for open/pending, refund for confirmed/paid.
 */
function OrderActions({ order, onStale }: { order: Order; onStale: () => void }) {
  const { email } = useCustomer();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const refundKey = useIdempotencyKey();
  const [confirmRefund, setConfirmRefund] = useState(false);

  // Pay: a NEW idempotency key per click (reusing a declined attempt's key would return that
  // failed attempt). Only an automatic retry of the same click (network error or timeout)
  // reuses it. Two clicks never charge twice: the API resumes the open checkout instead.
  const pay = useMutation({
    mutationFn: ({ testCard, key }: { testCard: TestCardShortcut | undefined; key: string }) =>
      ordersApi.startPayment(client, order.id, testCard ? { testCard } : {}, key),
    retry: (failureCount, error) =>
      failureCount < 1 &&
      isApiError(error) &&
      (error.code === CLIENT_ERROR_CODES.network || error.code === CLIENT_ERROR_CODES.timeout),
    onSuccess: (result) => {
      browserLocation.assign(result.checkoutUrl);
    },
    onError: (error) => {
      if (hasErrorCode(error, 'ORDER_EXPIRED', 'ORDER_NOT_PAYABLE')) onStale();
    },
  });

  const refund = useMutation({
    mutationFn: () =>
      ordersApi.requestRefund(client, order.id, refundKey.keyFor({ orderId: order.id })),
    onSuccess: (result) => {
      refundKey.reset();
      setConfirmRefund(false);
      queryClient.setQueryData(queryKeys.order(email, order.id), result.order);
      void queryClient.invalidateQueries({ queryKey: queryKeys.orders(email) });
    },
    onError: (error) => {
      if (hasErrorCode(error, 'REFUND_NOT_ALLOWED')) onStale();
    },
  });

  const canPay = order.availableActions.includes('pay');
  const canRefund = order.availableActions.includes('refund');
  const total = formatMoney(order.totals.totalMinor, order.currency);
  const error = pay.error ?? refund.error;

  if (!canPay && !canRefund) {
    return (
      <div className="space-y-3">
        {/* Keep the reason visible when a failed action refreshed the order into this state. */}
        {error && <Alert tone="danger">{toUserMessage(error)}</Alert>}
        <div className={`${card} p-4 text-sm text-slate-600`} data-testid="no-actions">
          {order.paymentStatus === 'refund_pending'
            ? 'No actions available while the refund is processing.'
            : order.paymentStatus === 'pending'
              ? 'This order can no longer be paid.'
              : 'No further actions for this order.'}
        </div>
      </div>
    );
  }

  return (
    <div className={`${card} space-y-3 p-4`} aria-label="Order actions" role="group">
      {canPay && (
        <>
          <button
            type="button"
            className={`${buttonPrimary} w-full`}
            disabled={pay.isPending}
            onClick={() => pay.mutate({ testCard: undefined, key: newIdempotencyKey() })}
          >
            {pay.isPending ? 'Opening checkout…' : `Pay ${total}`}
          </button>
          <div className="rounded-md bg-slate-50 p-3">
            <p className="text-xs font-medium text-slate-600">Test shortcuts</p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <button
                type="button"
                className={buttonSecondary}
                disabled={pay.isPending}
                onClick={() => pay.mutate({ testCard: 'success', key: newIdempotencyKey() })}
              >
                Success card
              </button>
              <button
                type="button"
                className={buttonSecondary}
                disabled={pay.isPending}
                onClick={() => pay.mutate({ testCard: 'declined', key: newIdempotencyKey() })}
              >
                Declined card
              </button>
            </div>
          </div>
        </>
      )}

      {canRefund && !confirmRefund && (
        <button
          type="button"
          className={`${buttonSecondary} w-full`}
          onClick={() => setConfirmRefund(true)}
        >
          {order.refund?.status === 'failed' ? 'Request the refund again' : 'Request a full refund'}
        </button>
      )}
      {canRefund && confirmRefund && (
        <div className="space-y-3">
          <p className="text-sm">
            Refund {total} to the original card? The order will be cancelled and the items returned
            to stock.
          </p>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              className={buttonDanger}
              disabled={refund.isPending}
              onClick={() => refund.mutate()}
            >
              {refund.isPending ? 'Requesting…' : 'Confirm refund'}
            </button>
            <button
              type="button"
              className={buttonSecondary}
              disabled={refund.isPending}
              onClick={() => setConfirmRefund(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {error && <Alert tone="danger">{toUserMessage(error)}</Alert>}
    </div>
  );
}
