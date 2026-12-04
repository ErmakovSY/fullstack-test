import { Link, useParams } from 'react-router';
import { routePaths } from '../app/routePaths';
import { PageHeader, PlaceholderPanel } from '../components/PageHeader';

/** Order detail: statuses, last payment attempt, expiry countdown, actions, polling (F3). */
export function OrderDetailPage() {
  const { orderId = '' } = useParams();
  return (
    <section>
      <Link to={routePaths.orders} className="text-sm font-medium text-indigo-700 hover:underline">
        &larr; All orders
      </Link>
      <div className="mt-3">
        <PageHeader title="Order details" />
      </div>
      <PlaceholderPanel>
        Order{' '}
        <span className="font-mono text-slate-700" data-testid="order-id">
          {orderId}
        </span>{' '}
        will be shown here (step F3).
      </PlaceholderPanel>
    </section>
  );
}
