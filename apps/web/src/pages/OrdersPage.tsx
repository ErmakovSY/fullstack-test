import { type OrderSummary } from '@fena/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { useApiClient } from '../api/apiClientContext';
import { toUserMessage } from '../api/errors';
import { ordersApi } from '../api/ordersApi';
import { queryKeys } from '../app/queryKeys';
import { routePaths } from '../app/routePaths';
import { ORDERS_PAGE_SIZE } from '../app/timing';
import { PageHeader } from '../components/PageHeader';
import { Alert } from '../components/ui/Alert';
import { StatusBadges } from '../components/ui/Badge';
import { LoadingBlock } from '../components/ui/Spinner';
import { buttonPrimary, buttonSecondary, card } from '../components/ui/styles';
import { formatDateTime, formatMoney } from '../format/money';
import { useCustomer } from '../session/useSession';

/** The customer's orders, newest first, with cursor pagination ("Load more") and status badges. */
export function OrdersPage() {
  const { email } = useCustomer();
  const client = useApiClient();

  const orders = useInfiniteQuery({
    queryKey: queryKeys.orders(email),
    queryFn: ({ pageParam, signal }) =>
      ordersApi.listOrders(client, { cursor: pageParam, limit: ORDERS_PAGE_SIZE }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });

  const items = orders.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <section>
      <PageHeader title="Your orders" />
      {orders.isPending && <LoadingBlock label="Loading orders" />}
      {orders.isError && (
        <Alert
          tone="danger"
          title="Your orders could not be loaded"
          action={
            <button type="button" className={buttonSecondary} onClick={() => void orders.refetch()}>
              Try again
            </button>
          }
        >
          {toUserMessage(orders.error)}
        </Alert>
      )}
      {orders.isSuccess && items.length === 0 && (
        <div className={`${card} p-6 text-center`}>
          <p className="text-slate-600">You have no orders yet.</p>
          <Link to={routePaths.products} className={`${buttonPrimary} mt-4`}>
            Browse products
          </Link>
        </div>
      )}
      {items.length > 0 && (
        <ul className={`${card} divide-y divide-slate-200`} aria-label="Orders">
          {items.map((order) => (
            <OrderRow key={order.id} order={order} />
          ))}
        </ul>
      )}
      {orders.hasNextPage && (
        <div className="mt-4 flex justify-center">
          <button
            type="button"
            className={buttonSecondary}
            disabled={orders.isFetchingNextPage}
            onClick={() => void orders.fetchNextPage()}
          >
            {orders.isFetchingNextPage ? 'Loading…' : 'Load more orders'}
          </button>
        </div>
      )}
    </section>
  );
}

function OrderRow({ order }: { order: OrderSummary }) {
  return (
    <li>
      <Link
        to={routePaths.order(order.id)}
        className="flex flex-col gap-2 p-4 hover:bg-slate-50 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="min-w-0">
          <p className="font-semibold">{order.orderNumber}</p>
          <p className="text-sm text-slate-600">
            {formatDateTime(order.createdAt)} · {order.itemCount}{' '}
            {order.itemCount === 1 ? 'item' : 'items'}
          </p>
        </div>
        <div className="flex items-center justify-between gap-3 sm:justify-end">
          <StatusBadges orderStatus={order.orderStatus} paymentStatus={order.paymentStatus} />
          <span className="font-semibold">{formatMoney(order.totalMinor, order.currency)}</span>
        </div>
      </Link>
    </li>
  );
}
