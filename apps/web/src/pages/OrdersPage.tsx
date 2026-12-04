import { PageHeader, PlaceholderPanel } from '../components/PageHeader';

/** Paginated order list with status badges (F3). */
export function OrdersPage() {
  return (
    <section>
      <PageHeader title="Your orders" />
      <PlaceholderPanel>Your orders will be listed here (step F3).</PlaceholderPanel>
    </section>
  );
}
