import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../api/client';
import { isApiError } from '../api/errors';
import { ordersApi } from '../api/ordersApi';
import { ALICE, TEST_API_BASE_URL } from '../test/renderApp';

const client = (email: string | null = ALICE) =>
  createApiClient({ baseUrl: TEST_API_BASE_URL, getCustomerEmail: () => email });

afterEach(() => {
  vi.useRealTimers();
});

describe('mock API (contract-checked handlers)', () => {
  it('serves the catalogue in the requested currency with VAT estimates', async () => {
    const list = await ordersApi.listProducts(client(), { currency: 'EUR', deliveryCountry: 'IE' });
    const desk = list.items.find((p) => p.id === 'prod-desk');
    expect(desk).toMatchObject({
      unitNetMinor: 11_500,
      vatRateBps: 2300,
      unitGrossEstimateMinor: 14_145,
    });
    expect(list.items.find((p) => p.id === 'prod-monitor')).toMatchObject({
      purchasable: false,
      unavailableReason: 'OUT_OF_STOCK',
    });
  });

  it('answers an invalid request with the contract VALIDATION_ERROR', async () => {
    const error = await ordersApi
      .previewOrder(client(), { email: ALICE, lines: [{ productId: 'prod-desk', quantity: 100 }] })
      .catch((e: unknown) => e);
    expect(isApiError(error) && error.code).toBe('VALIDATION_ERROR');
  });

  it('matches emails exactly, including letter case', async () => {
    const error = await ordersApi
      .lookupCustomer(client(), { email: ALICE.toUpperCase() })
      .catch((e: unknown) => e);
    expect(isApiError(error) && error.code).toBe('CUSTOMER_NOT_FOUND');
  });

  it('replays create with the same key and rejects the key with a different body', async () => {
    const c = client();
    const body = { email: ALICE, lines: [{ productId: 'prod-desk', quantity: 1 }] };
    const preview = await ordersApi.previewOrder(c, body);
    const first = await ordersApi.createOrder(
      c,
      { ...body, expectedTotal: preview.expectedTotal },
      'key-123456',
    );
    const again = await ordersApi.createOrder(
      c,
      { ...body, expectedTotal: preview.expectedTotal },
      'key-123456',
    );
    expect(again.id).toBe(first.id);
    const reused = await ordersApi
      .createOrder(c, { ...body, expectedTotal: preview.expectedTotal + 1 }, 'key-123456')
      .catch((e: unknown) => e);
    expect(isApiError(reused) && reused.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('reports a declined test card on a later read, like a webhook', async () => {
    const c = client();
    const body = { email: ALICE, lines: [{ productId: 'prod-desk', quantity: 1 }] };
    const preview = await ordersApi.previewOrder(c, body);
    const order = await ordersApi.createOrder(
      c,
      { ...body, expectedTotal: preview.expectedTotal },
      'key-pay-1',
    );
    const started = await ordersApi.startPayment(
      c,
      order.id,
      { testCard: 'declined' },
      'key-pay-2',
    );
    expect(started.resumed).toBe(false);
    expect((await ordersApi.getOrder(c, order.id)).lastPaymentAttempt?.status).toBe('open');

    vi.useFakeTimers({ now: Date.now() + 5_000, toFake: ['Date'] });
    const after = await ordersApi.getOrder(c, order.id);
    expect(after.lastPaymentAttempt).toMatchObject({
      status: 'failed',
      failureReason: 'card_declined',
    });
    expect(after.availableActions).toEqual(['pay']);
  });
});
