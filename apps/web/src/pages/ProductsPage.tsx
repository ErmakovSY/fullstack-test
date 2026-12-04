import { type Currency, type Product } from '@fena/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { useApiClient } from '../api/apiClientContext';
import { toUserMessage } from '../api/errors';
import { ordersApi } from '../api/ordersApi';
import { queryKeys } from '../app/queryKeys';
import { routePaths } from '../app/routePaths';
import { cartItemCount } from '../cart/cartStore';
import { useCart, useCartStore } from '../cart/useCart';
import { PageHeader } from '../components/PageHeader';
import { Alert } from '../components/ui/Alert';
import { Badge } from '../components/ui/Badge';
import { DeliveryCountrySelect } from '../components/ui/DeliveryCountrySelect';
import { QuantityStepper } from '../components/ui/QuantityStepper';
import { LoadingBlock } from '../components/ui/Spinner';
import { buttonPrimary, buttonSecondary, card } from '../components/ui/styles';
import {
  categoryLabel,
  productUnavailableMessage,
  STOCK_LEVEL_LABELS,
  type Tone,
} from '../format/labels';
import { formatMoney, formatRate } from '../format/money';
import { useCustomer } from '../session/useSession';

const STOCK_TONES: Record<Product['stockLevel'], Tone> = {
  in_stock: 'success',
  low: 'warning',
  out_of_stock: 'neutral',
  backorder: 'info',
};

/** Catalogue in the customer's currency, with a VAT-inclusive estimate for the delivery country. */
export function ProductsPage() {
  const { customer } = useCustomer();
  const cart = useCart();
  const cartStore = useCartStore();
  const client = useApiClient();
  const currency = customer.customer.orderCurrency;
  const deliveryCountry = cart.deliveryCountry ?? customer.customer.deliveryCountry;

  const products = useQuery({
    queryKey: queryKeys.products(currency, deliveryCountry),
    queryFn: ({ signal }) => ordersApi.listProducts(client, { currency, deliveryCountry }, signal),
  });

  const quantities = new Map(cart.lines.map((line) => [line.productId, line.quantity]));
  const itemCount = cartItemCount(cart);

  return (
    <section>
      <PageHeader title="Products">
        Prices in {currency}, shown without VAT with an estimate including VAT for your delivery
        country.
      </PageHeader>

      <div className="mb-6 max-w-xs">
        <DeliveryCountrySelect
          value={deliveryCountry}
          profileCountry={customer.customer.deliveryCountry}
          onChange={(country) =>
            cartStore.setDeliveryCountry(
              country === customer.customer.deliveryCountry ? null : country,
            )
          }
        />
      </div>

      {products.isPending && <LoadingBlock label="Loading products" />}
      {products.isError && (
        <Alert
          tone="danger"
          title="Products could not be loaded"
          action={
            <button
              type="button"
              className={buttonSecondary}
              onClick={() => void products.refetch()}
            >
              Try again
            </button>
          }
        >
          {toUserMessage(products.error)}
        </Alert>
      )}

      {products.data && (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {products.data.items.map((product) => (
            <li key={product.id}>
              <ProductCard
                product={product}
                currency={currency}
                quantity={quantities.get(product.id) ?? 0}
                onQuantityChange={(q) => cartStore.setQuantity(product.id, q)}
              />
            </li>
          ))}
        </ul>
      )}

      {itemCount > 0 && (
        <div className="sticky bottom-20 z-10 mt-6 md:bottom-4">
          <div
            className={`${card} flex items-center justify-between gap-3 px-4 py-3 shadow-md`}
            data-testid="cart-bar"
          >
            <span className="text-sm font-medium">
              {itemCount} {itemCount === 1 ? 'item' : 'items'} in your cart
            </span>
            <Link to={routePaths.cart} className={buttonPrimary}>
              Review order
            </Link>
          </div>
        </div>
      )}
    </section>
  );
}

function ProductCard({
  product,
  currency,
  quantity,
  onQuantityChange,
}: {
  product: Product;
  currency: Currency;
  quantity: number;
  onQuantityChange: (quantity: number) => void;
}) {
  const unavailable = !product.purchasable;
  return (
    <article
      aria-label={product.name}
      className={`${card} flex h-full flex-col p-4 ${unavailable ? 'opacity-75' : ''}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">{product.name}</h2>
          <p className="text-xs tracking-wide text-slate-500 uppercase">
            {categoryLabel(product.category)}
          </p>
        </div>
        <Badge tone={STOCK_TONES[product.stockLevel]}>
          {STOCK_LEVEL_LABELS[product.stockLevel]}
        </Badge>
      </div>
      <p className="mt-2 flex-1 text-sm text-slate-600">{product.shortDescription}</p>

      <div className="mt-4">
        {product.unitNetMinor !== null ? (
          <>
            <p className="text-lg font-semibold">
              {formatMoney(product.unitNetMinor, currency)}{' '}
              <span className="text-xs font-normal text-slate-500">excl. VAT</span>
            </p>
            {product.unitGrossEstimateMinor !== null && (
              <p className="text-sm text-slate-600">
                ≈ {formatMoney(product.unitGrossEstimateMinor, currency)} incl. VAT (
                {formatRate(product.vatRateBps)})
              </p>
            )}
          </>
        ) : (
          <p className="text-sm text-slate-500">No price in {currency}</p>
        )}
      </div>

      <div className="mt-4">
        {unavailable && product.unavailableReason ? (
          <p className="text-sm font-medium text-slate-600">
            {productUnavailableMessage(product.unavailableReason, currency)}
          </p>
        ) : quantity === 0 ? (
          <button
            type="button"
            className={`${buttonSecondary} w-full`}
            onClick={() => onQuantityChange(1)}
            aria-label={`Add ${product.name} to cart`}
          >
            Add to cart
          </button>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <QuantityStepper value={quantity} onChange={onQuantityChange} label={product.name} />
            <span className="text-sm text-slate-600">in cart</span>
          </div>
        )}
      </div>
    </article>
  );
}
