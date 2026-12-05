import { type OrderPreviewRequest } from '@fena/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { mockDb } from '../mocks/db';
import { server } from '../test/server';
import { ALICE, aliceSession, renderApp } from '../test/renderApp';

const desk = { productId: 'prod-desk', quantity: 2 };
const headphones = { productId: 'prod-headphones', quantity: 1 };

function summary() {
  return screen.getByRole('complementary', { name: 'Order summary' });
}

describe('CartPage', () => {
  it('shows an empty state without items', () => {
    renderApp({ path: '/cart', session: aliceSession() });
    expect(screen.getByText('Your cart is empty.')).toBeInTheDocument();
  });

  it('previews lines, VAT and total, and updates live when the quantity changes', async () => {
    const { user } = renderApp({ path: '/cart', session: aliceSession(), cart: { lines: [desk] } });
    expect(await screen.findByTestId('order-total')).toHaveTextContent('£240.00');
    const line = screen.getByRole('listitem', { name: 'Oak desk' });
    expect(within(line).getByText('VAT 20%')).toBeInTheDocument();

    await user.click(within(line).getByRole('button', { name: 'Increase quantity of Oak desk' }));
    await waitFor(() => expect(screen.getByTestId('order-total')).toHaveTextContent('£360.00'));
  });

  it('switches VAT with the delivery country', async () => {
    const { user } = renderApp({ path: '/cart', session: aliceSession(), cart: { lines: [desk] } });
    await screen.findByTestId('order-total');
    await user.selectOptions(screen.getByLabelText('Delivery country'), 'IE');
    await waitFor(() => expect(screen.getByTestId('order-total')).toHaveTextContent('£246.00'));
  });

  it('shows why each coupon does or does not apply to this basket', async () => {
    renderApp({ path: '/cart', session: aliceSession(), cart: { lines: [desk] } });
    await screen.findByTestId('order-total');
    // Basket-dependent reasons come from the preview's couponOptions.
    expect(await screen.findByTestId('coupon-reason-TECH20')).toHaveTextContent(
      'Only for electronics items, and none are in your cart.',
    );
    expect(screen.getByTestId('coupon-reason-BIG15')).toHaveTextContent(
      'Needs at least £300.00 of eligible items (before VAT).',
    );
    expect(screen.getByTestId('coupon-reason-OLD20')).toHaveTextContent('This coupon has expired.');
    expect(screen.getByRole('radio', { name: /TECH20/ })).toBeDisabled();
    // Eligible coupons show what they save.
    const furn = screen.getByRole('radio', { name: /FURN10/ });
    expect(furn).toBeEnabled();
    expect(furn.closest('label')).toHaveTextContent('Saves £20.00');
  });

  it('says a coupon held by an unpaid order is held, and a paid one is used', async () => {
    const place = (couponCode: string) => {
      const request = { email: ALICE, lines: [desk], couponCode };
      const { expectedTotal } = mockDb.preview(ALICE, request);
      mockDb.createOrder({ ...request, expectedTotal }, `key-${couponCode}`);
    };
    place('FURN10'); // left unpaid: the use is only reserved
    place('FREE100'); // zero total: paid at once, the use is redeemed

    renderApp({ path: '/cart', session: aliceSession(), cart: { lines: [desk] } });
    expect(await screen.findByTestId('coupon-reason-FURN10')).toHaveTextContent(
      'This coupon is held by an unpaid order. Pay that order, or it will be released when the order expires.',
    );
    expect(screen.getByTestId('coupon-reason-FREE100')).toHaveTextContent(
      'This coupon has already been used.',
    );
    expect(screen.getByRole('radio', { name: /FURN10/ })).toBeDisabled();
  });

  it('applies a coupon and shows the discount in the totals', async () => {
    const { user } = renderApp({ path: '/cart', session: aliceSession(), cart: { lines: [desk] } });
    await screen.findByTestId('order-total');
    await user.click(screen.getByRole('radio', { name: /FURN10/ }));
    await waitFor(() => expect(screen.getByTestId('order-total')).toHaveTextContent('£216.00'));
    expect(within(summary()).getByText('Discount (FURN10)')).toBeInTheDocument();
  });

  it('explains a selected coupon that stops applying and blocks the order until it is changed', async () => {
    const { user } = renderApp({
      path: '/cart',
      session: aliceSession(),
      cart: { lines: [desk, headphones], couponCode: 'TECH20' },
    });
    expect(await screen.findByTestId('order-total')).toHaveTextContent('£287.99');
    // Remove the only electronics line: TECH20 no longer matches anything.
    await user.click(screen.getByRole('button', { name: 'Remove Headphones' }));
    expect(await within(summary()).findByText('Coupon TECH20 cannot be used')).toBeInTheDocument();
    expect(within(summary()).getByRole('alert')).toHaveTextContent(
      'Only for electronics items, and none are in your cart.',
    );
    expect(screen.getByRole('button', { name: /Place order/ })).toBeDisabled();

    await user.click(screen.getByRole('radio', { name: 'No coupon' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Place order/ })).toBeEnabled());
  });

  it('places the order with the reviewed total and opens the order', async () => {
    const { user, router, cartStore } = renderApp({
      path: '/cart',
      session: aliceSession(),
      cart: { lines: [desk] },
    });
    const place = await screen.findByRole('button', { name: 'Place order · £240.00' });
    await waitFor(() => expect(place).toBeEnabled());
    await user.click(place);
    expect(await screen.findByRole('heading', { name: /^Order FO-/ })).toBeInTheDocument();
    expect(router.state.location.pathname).toMatch(/^\/orders\/[0-9a-f-]{36}$/);
    expect(cartStore.getSnapshot().lines).toEqual([]);
  });

  it('on PRICE_CHANGED shows the new figures and places the order with the new total', async () => {
    const { user, router } = renderApp({
      path: '/cart',
      session: aliceSession(),
      cart: { lines: [desk] },
    });
    const place = await screen.findByRole('button', { name: 'Place order · £240.00' });
    await waitFor(() => expect(place).toBeEnabled());

    // The price changes between the preview and the submission.
    mockDb.setPrice('prod-desk', 'GBP', 11_000);
    await user.click(place);

    const notice = await within(summary()).findByRole('alert');
    expect(notice).toHaveTextContent('The total has changed');
    expect(notice).toHaveTextContent('It was £240.00 when you reviewed it and is now £264.00');
    expect(screen.getByTestId('order-total')).toHaveTextContent('£264.00');
    expect(router.state.location.pathname).toBe('/cart');

    // Confirming again sends the new expectedTotal with a new idempotency key (the mock would
    // answer IDEMPOTENCY_KEY_REUSED for the old key with a different body).
    await user.click(screen.getByRole('button', { name: 'Place order · £264.00' }));
    expect(await screen.findByRole('heading', { name: /^Order FO-/ })).toBeInTheDocument();
  });

  it('confirms a zero-total order (100% coupon) without a checkout', async () => {
    const { user } = renderApp({
      path: '/cart',
      session: aliceSession(),
      cart: { lines: [desk], couponCode: 'FREE100' },
    });
    expect(await screen.findByTestId('order-total')).toHaveTextContent('£0.00');
    expect(screen.getByText(/no card payment is needed/i)).toBeInTheDocument();
    const place = screen.getByRole('button', { name: 'Place order · £0.00' });
    await waitFor(() => expect(place).toBeEnabled());
    await user.click(place);

    expect(await screen.findByText(/paid in full by your coupon/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Pay/ })).not.toBeInTheDocument();
  });

  it('flags lines without enough stock and blocks the order', async () => {
    renderApp({
      path: '/cart',
      session: aliceSession(),
      cart: { lines: [{ productId: 'prod-headphones', quantity: 5 }] },
    });
    expect(await screen.findByText('Not enough stock for this quantity.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Place order/ })).toBeDisabled();
  });

  it('shows a generic message for coupon reason codes newer than this app', async () => {
    const future = 'SOME_FUTURE_REASON';
    // Lookup (stored session) and preview both carry a code this bundle does not know.
    const session = aliceSession();
    for (const coupon of session.customer?.coupons ?? []) {
      if (coupon.code === 'OLD20') Object.assign(coupon, { unavailableReason: future });
    }
    server.use(
      http.post('*/api/v1/orders/preview', async ({ request }) => {
        const body = (await request.json()) as OrderPreviewRequest;
        const preview = structuredClone(mockDb.preview(body.email, body));
        for (const option of preview.couponOptions) {
          if (!option.eligible) Object.assign(option, { reason: future });
        }
        if (preview.coupon?.status === 'rejected')
          Object.assign(preview.coupon, { reason: future });
        return HttpResponse.json(preview);
      }),
    );

    renderApp({
      path: '/cart',
      session,
      cart: { lines: [desk], couponCode: 'TECH20' },
    });
    expect(await screen.findByTestId('order-total')).toHaveTextContent('£240.00');
    const generic = 'This coupon cannot be used right now.';
    expect(await screen.findByTestId('coupon-reason-TECH20')).toHaveTextContent(generic);
    expect(screen.getByTestId('coupon-reason-OLD20')).toHaveTextContent(generic);
    expect(within(summary()).getByText('Coupon TECH20 cannot be used')).toBeInTheDocument();
    expect(within(summary()).getByRole('alert')).toHaveTextContent(generic);
    expect(screen.getByRole('button', { name: /Place order/ })).toBeDisabled();
    expect(screen.getByRole('radio', { name: /OLD20/ })).toBeDisabled();
    // The eligible coupons still work.
    expect(screen.getByRole('radio', { name: /FURN10/ })).toBeEnabled();
  });
});
