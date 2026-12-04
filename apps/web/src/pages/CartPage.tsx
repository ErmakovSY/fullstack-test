import { PageHeader, PlaceholderPanel } from '../components/PageHeader';

/** Cart and review: delivery country, coupon, live preview, place order (F2). */
export function CartPage() {
  return (
    <section>
      <PageHeader title="Cart and review">
        Choose the delivery country and a coupon, then check the total before placing the order.
      </PageHeader>
      <PlaceholderPanel>Your cart is empty.</PlaceholderPanel>
    </section>
  );
}
