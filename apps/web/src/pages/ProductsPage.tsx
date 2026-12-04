import { PageHeader, PlaceholderPanel } from '../components/PageHeader';

/** Catalogue in the customer's currency (F2). */
export function ProductsPage() {
  return (
    <section>
      <PageHeader title="Products">
        Prices in your currency, with a VAT-inclusive estimate.
      </PageHeader>
      <PlaceholderPanel>
        The product list arrives with the shared contracts (step F2).
      </PlaceholderPanel>
    </section>
  );
}
