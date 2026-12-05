import { type CreateOrderRequest, type OrderPreviewRequest } from '@fena/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useApiClient } from '../api/apiClientContext';
import { hasErrorCode, isApiError, isInvalidResponse, toUserMessage } from '../api/errors';
import { useIdempotencyKey } from '../api/idempotency';
import { ordersApi } from '../api/ordersApi';
import { queryKeys } from '../app/queryKeys';
import { routePaths } from '../app/routePaths';
import { PREVIEW_DEBOUNCE_MS } from '../app/timing';
import { useCart, useCartStore } from '../cart/useCart';
import { CouponSelector } from '../components/order/CouponSelector';
import { OrderLines } from '../components/order/OrderLines';
import { TotalsSummary } from '../components/order/TotalsSummary';
import { PageHeader } from '../components/PageHeader';
import { Alert } from '../components/ui/Alert';
import { ErrorAlert, ReloadPageButton } from '../components/ui/ErrorActions';
import { DeliveryCountrySelect } from '../components/ui/DeliveryCountrySelect';
import { QuantityStepper } from '../components/ui/QuantityStepper';
import { LoadingBlock, Spinner } from '../components/ui/Spinner';
import { buttonLink, buttonPrimary, buttonSecondary, card } from '../components/ui/styles';
import { couponReasonMessage } from '../format/labels';
import { formatMoney } from '../format/money';
import { useDebouncedValue } from '../lib/useDebouncedValue';
import { useCustomer } from '../session/useSession';

interface PriceChange {
  /** The request the notice belongs to; any change to the cart hides it. */
  requestKey: string;
  from: number;
  to: number;
}

/**
 * Cart and review: delivery country, coupon, a live preview (lines, discount, VAT, total), and
 * place order. The reviewed total is sent as expectedTotal; a PRICE_CHANGED answer carries the
 * new preview, which replaces the figures on screen so the customer confirms the new total.
 */
export function CartPage() {
  const { email, customer } = useCustomer();
  const cart = useCart();
  const cartStore = useCartStore();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const idempotency = useIdempotencyKey();
  const [priceChange, setPriceChange] = useState<PriceChange | null>(null);

  const currency = customer.customer.orderCurrency;
  const profileCountry = customer.customer.deliveryCountry;
  const deliveryCountry = cart.deliveryCountry ?? profileCountry;

  const request: OrderPreviewRequest = useMemo(
    () => ({ email, lines: cart.lines, couponCode: cart.couponCode, deliveryCountry }),
    [email, cart.lines, cart.couponCode, deliveryCountry],
  );
  const requestKey = JSON.stringify(request);
  const debouncedKey = useDebouncedValue(requestKey, PREVIEW_DEBOUNCE_MS);
  const previewRequest = useMemo(
    () => JSON.parse(debouncedKey) as OrderPreviewRequest,
    [debouncedKey],
  );

  const preview = useQuery({
    queryKey: queryKeys.preview(previewRequest),
    queryFn: ({ signal }) => ordersApi.previewOrder(client, previewRequest, signal),
    enabled: previewRequest.lines.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 0,
  });

  const create = useMutation({
    mutationFn: (body: CreateOrderRequest) =>
      ordersApi.createOrder(client, body, idempotency.keyFor(body)),
    onSuccess: (order) => {
      idempotency.reset();
      cartStore.clearItems();
      queryClient.setQueryData(queryKeys.order(email, order.id), order);
      void queryClient.invalidateQueries({ queryKey: queryKeys.orders(email) });
      void navigate(routePaths.order(order.id));
    },
    onError: (error, body) => {
      const changed = isApiError(error) ? error.detailsFor('PRICE_CHANGED') : undefined;
      if (changed) {
        // Show the new figures: they become the preview the customer reviews and confirms.
        queryClient.setQueryData(queryKeys.preview(previewRequest), changed.preview);
        setPriceChange({ requestKey, from: body.expectedTotal, to: changed.preview.expectedTotal });
        return;
      }
      if (hasErrorCode(error, 'OUT_OF_STOCK', 'COUPON_REJECTED', 'PRODUCT_NOT_PURCHASABLE')) {
        void queryClient.invalidateQueries({ queryKey: ['preview', email] });
      }
    },
  });

  if (cart.lines.length === 0) {
    return (
      <section>
        <PageHeader title="Cart and review" />
        <div className={`${card} p-6 text-center`}>
          <p className="text-slate-600">Your cart is empty.</p>
          <Link to={routePaths.products} className={`${buttonPrimary} mt-4`}>
            Browse products
          </Link>
        </div>
      </section>
    );
  }

  const data = preview.data;
  const upToDate =
    debouncedKey === requestKey &&
    preview.isSuccess &&
    !preview.isPlaceholderData &&
    !preview.isFetching;
  const shortLines = data?.lines.filter((line) => line.insufficientStock) ?? [];
  const couponRejected = data?.coupon?.status === 'rejected';
  const canSubmit =
    upToDate && !!data && shortLines.length === 0 && !couponRejected && !create.isPending;
  const showPriceChange = priceChange && priceChange.requestKey === requestKey;
  const createError =
    create.error && !hasErrorCode(create.error, 'PRICE_CHANGED') ? create.error : null;
  const unpurchasable = isApiError(preview.error)
    ? preview.error.detailsFor('PRODUCT_NOT_PURCHASABLE')
    : undefined;
  const quantities = new Map(cart.lines.map((line) => [line.productId, line.quantity]));

  function placeOrder() {
    if (!data) return;
    setPriceChange(null);
    create.mutate({
      email,
      lines: cart.lines,
      couponCode: cart.couponCode,
      deliveryCountry,
      expectedTotal: data.expectedTotal,
    });
  }

  return (
    <section>
      <PageHeader title="Cart and review">
        Choose the delivery country and a coupon, then check the total before placing the order.
      </PageHeader>

      <div className="grid gap-6 lg:grid-cols-[1fr_22rem] lg:items-start">
        <div className="space-y-6">
          <div className={`${card} p-4`}>
            <div className="max-w-xs">
              <DeliveryCountrySelect
                value={deliveryCountry}
                profileCountry={profileCountry}
                onChange={(country) =>
                  cartStore.setDeliveryCountry(country === profileCountry ? null : country)
                }
              />
            </div>
          </div>

          <div className={`${card} px-4`}>
            <h2 className="pt-4 text-base font-semibold">Items</h2>
            {preview.isPending && <LoadingBlock label="Calculating" />}
            {preview.isError && !data && (
              <div className="py-4">
                <Alert
                  tone="danger"
                  title="Your cart could not be priced"
                  action={isInvalidResponse(preview.error) && <ReloadPageButton />}
                >
                  {toUserMessage(preview.error)}
                </Alert>
                {unpurchasable && (
                  <button
                    type="button"
                    className={`${buttonSecondary} mt-3`}
                    onClick={() => {
                      for (const p of unpurchasable.products) cartStore.setQuantity(p.productId, 0);
                    }}
                  >
                    Remove unavailable items
                  </button>
                )}
              </div>
            )}
            {data && (
              <OrderLines
                lines={data.lines}
                currency={data.currency}
                notes={(line) =>
                  shortLines.some((s) => s.productId === line.productId) && (
                    <p className="mt-1 text-sm font-medium text-red-700">
                      Not enough stock for this quantity.
                    </p>
                  )
                }
                controls={(line) => (
                  <div className="flex items-center justify-between gap-3">
                    <QuantityStepper
                      value={quantities.get(line.productId) ?? line.quantity}
                      min={1}
                      label={line.name}
                      onChange={(q) => cartStore.setQuantity(line.productId, q)}
                    />
                    <button
                      type="button"
                      className={buttonLink}
                      aria-label={`Remove ${line.name}`}
                      onClick={() => cartStore.setQuantity(line.productId, 0)}
                    >
                      Remove
                    </button>
                  </div>
                )}
              />
            )}
          </div>

          <div className={`${card} p-4`}>
            <h2 className="mb-3 text-base font-semibold">Coupon</h2>
            <CouponSelector
              coupons={customer.coupons}
              options={data?.couponOptions}
              applied={data?.coupon}
              selected={cart.couponCode}
              currency={currency}
              onSelect={(code) => cartStore.setCouponCode(code)}
            />
          </div>
        </div>

        <aside className={`${card} space-y-4 p-4 lg:sticky lg:top-20`} aria-label="Order summary">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold">Summary</h2>
            {!upToDate && data && <Spinner label="Updating" />}
          </div>

          {showPriceChange && (
            <Alert tone="warning" title="The total has changed">
              It was {formatMoney(priceChange.from, currency)} when you reviewed it and is now{' '}
              {formatMoney(priceChange.to, currency)}. Please check the figures and place the order
              again.
            </Alert>
          )}
          {couponRejected && data.coupon?.reason && (
            <Alert tone="warning" title={`Coupon ${data.coupon.code} cannot be used`}>
              {couponReasonMessage(
                data.coupon.reason,
                customer.coupons.find((c) => c.code === data.coupon?.code),
                currency,
              )}{' '}
              Choose another coupon or none to continue.
            </Alert>
          )}
          {shortLines.length > 0 && (
            <Alert tone="warning">Lower the quantity of the items marked as out of stock.</Alert>
          )}

          {data ? (
            <TotalsSummary
              totals={data.totals}
              currency={data.currency}
              couponCode={data.coupon?.status === 'applied' ? data.coupon.code : null}
            />
          ) : (
            !preview.isError && <LoadingBlock label="Calculating" />
          )}

          {data && data.totals.totalMinor === 0 && (
            <p className="text-sm text-emerald-700">
              Your coupon covers the full amount: no card payment is needed.
            </p>
          )}

          {createError && <ErrorAlert error={createError} />}

          <button
            type="button"
            className={`${buttonPrimary} w-full`}
            disabled={!canSubmit}
            onClick={placeOrder}
          >
            {create.isPending
              ? 'Placing order…'
              : data
                ? `Place order · ${formatMoney(data.expectedTotal, data.currency)}`
                : 'Place order'}
          </button>
          <p className="text-xs text-slate-500">
            You have 10 minutes to pay after placing the order; the items are reserved meanwhile.
          </p>
        </aside>
      </div>
    </section>
  );
}
