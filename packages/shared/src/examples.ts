// Example payloads that satisfy the schemas (checked by unit tests). Starting points for frontend
// mocks and component tests; the figures are internally consistent (VAT half-up per line).
import type { ProductListResponse } from './api/catalog.js';
import type { CustomerLookupResponse } from './api/customers.js';
import type { Order, OrderListResponse, OrderPreviewResponse } from './api/orders.js';
import type { RefundResponse, StartPaymentResponse } from './api/payments.js';

const ORDER_ID = '0b9c5f2e-7d1a-4c3b-9e8f-1a2b3c4d5e6f';
const ATTEMPT_ID = '5f0e2a8c-3b4d-4e6f-8a9b-0c1d2e3f4a5b';
const REFUND_ID = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const CREATED_AT = '2026-12-04T10:00:00.000Z';
const EXPIRES_AT = '2026-12-04T10:10:00.000Z';

export const exampleProductList: ProductListResponse = {
  currency: 'GBP',
  deliveryCountry: 'GB',
  items: [
    {
      id: 'prod-desk',
      name: 'Oak desk',
      shortDescription: 'Solid oak writing desk',
      category: 'furniture',
      taxCategory: 'standard',
      unitNetMinor: 10_000,
      vatRateBps: 2000,
      unitGrossEstimateMinor: 12_000,
      stockLevel: 'in_stock',
      purchasable: true,
      unavailableReason: null,
    },
    {
      id: 'prod-headphones',
      name: 'Headphones',
      shortDescription: 'Over-ear wireless headphones',
      category: 'electronics',
      taxCategory: 'standard',
      unitNetMinor: 4_999,
      vatRateBps: 2000,
      unitGrossEstimateMinor: 5_999,
      stockLevel: 'low',
      purchasable: true,
      unavailableReason: null,
    },
    {
      id: 'prod-eur-only',
      name: 'Lamp (IE only)',
      shortDescription: 'Sold in EUR only',
      category: null,
      taxCategory: 'standard',
      unitNetMinor: null,
      vatRateBps: 2000,
      unitGrossEstimateMinor: null,
      stockLevel: 'in_stock',
      purchasable: false,
      unavailableReason: 'NO_PRICE_IN_CURRENCY',
    },
  ],
};

export const exampleCustomerLookup: CustomerLookupResponse = {
  customer: {
    id: 'cust-gb',
    name: 'Alice Example',
    email: 'alice@example.com',
    deliveryCountry: 'GB',
    orderCurrency: 'GBP',
  },
  coupons: [
    {
      code: 'FURN10',
      discountPercentage: 10,
      category: 'furniture',
      expired: false,
      validFrom: null,
      validUntil: null,
      minSubtotalMinor: null,
      maxDiscountMinor: null,
      maxUses: 1,
      usesRemaining: 1,
      unavailableReason: null,
    },
    {
      code: 'OLD20',
      discountPercentage: 20,
      category: null,
      expired: true,
      validFrom: null,
      validUntil: null,
      minSubtotalMinor: null,
      maxDiscountMinor: null,
      maxUses: 1,
      usesRemaining: 1,
      unavailableReason: 'EXPIRED',
    },
  ],
};

const lines: Order['lines'] = [
  {
    productId: 'prod-desk',
    name: 'Oak desk',
    category: 'furniture',
    quantity: 2,
    unitNetMinor: 10_000,
    lineNetMinor: 20_000,
    discountMinor: 2_000,
    discountedNetMinor: 18_000,
    taxCategory: 'standard',
    vatRateBps: 2000,
    vatMinor: 3_600,
    lineTotalMinor: 21_600,
  },
  {
    productId: 'prod-headphones',
    name: 'Headphones',
    category: 'electronics',
    quantity: 1,
    unitNetMinor: 4_999,
    lineNetMinor: 4_999,
    discountMinor: 0,
    discountedNetMinor: 4_999,
    taxCategory: 'standard',
    vatRateBps: 2000,
    // 4999 × 0.20 = 999.8 → 1000 (half-up)
    vatMinor: 1_000,
    lineTotalMinor: 5_999,
  },
];

const totals: Order['totals'] = {
  subtotalNetMinor: 24_999,
  discountTotalMinor: 2_000,
  vatTotalMinor: 4_600,
  totalMinor: 27_599,
};

export const exampleOrderPreview: OrderPreviewResponse = {
  currency: 'GBP',
  deliveryCountry: 'GB',
  lines: lines.map((line) => ({ ...line, insufficientStock: false })),
  totals,
  coupon: { code: 'FURN10', status: 'applied', reason: null, discountMinor: 2_000 },
  couponOptions: [
    { code: 'FURN10', eligible: true, reason: null, discountMinor: 2_000 },
    { code: 'OLD20', eligible: false, reason: 'EXPIRED', discountMinor: 0 },
  ],
  expectedTotal: 27_599,
};

export const exampleOrder: Order = {
  id: ORDER_ID,
  orderNumber: 'FO-100042',
  currency: 'GBP',
  deliveryCountry: 'GB',
  orderStatus: 'open',
  paymentStatus: 'pending',
  coupon: { code: 'FURN10', discountPercentage: 10, category: 'furniture' },
  lines,
  totals,
  createdAt: CREATED_AT,
  expiresAt: EXPIRES_AT,
  paidAt: null,
  lastPaymentAttempt: {
    id: ATTEMPT_ID,
    status: 'failed',
    amountMinor: 27_599,
    failureReason: 'card_declined',
    createdAt: '2026-12-04T10:01:00.000Z',
    updatedAt: '2026-12-04T10:01:20.000Z',
  },
  refund: null,
  automaticRefund: null,
  availableActions: ['pay'],
};

export const exampleOrderList: OrderListResponse = {
  items: [
    {
      id: ORDER_ID,
      orderNumber: 'FO-100042',
      currency: 'GBP',
      orderStatus: 'open',
      paymentStatus: 'pending',
      totalMinor: 27_599,
      itemCount: 3,
      createdAt: CREATED_AT,
      expiresAt: EXPIRES_AT,
    },
  ],
  nextCursor: null,
};

export const exampleStartPayment: StartPaymentResponse = {
  attempt: {
    id: ATTEMPT_ID,
    status: 'open',
    amountMinor: 27_599,
    failureReason: null,
    createdAt: '2026-12-04T10:02:00.000Z',
    updatedAt: '2026-12-04T10:02:00.000Z',
  },
  checkoutUrl: 'http://localhost:4001/checkout/pi_123?card=success',
  expiresAt: EXPIRES_AT,
  resumed: false,
};

export const exampleRefund: RefundResponse = {
  refund: {
    id: REFUND_ID,
    status: 'pending',
    amountMinor: 27_599,
    failureReason: null,
    createdAt: '2026-12-04T11:00:00.000Z',
    processedAt: null,
  },
  order: {
    ...exampleOrder,
    orderStatus: 'confirmed',
    paymentStatus: 'refund_pending',
    paidAt: '2026-12-04T10:03:00.000Z',
    lastPaymentAttempt: {
      id: ATTEMPT_ID,
      status: 'succeeded',
      amountMinor: 27_599,
      failureReason: null,
      createdAt: '2026-12-04T10:02:00.000Z',
      updatedAt: '2026-12-04T10:03:00.000Z',
    },
    refund: {
      id: REFUND_ID,
      status: 'pending',
      amountMinor: 27_599,
      failureReason: null,
      createdAt: '2026-12-04T11:00:00.000Z',
      processedAt: null,
    },
    availableActions: [],
  },
};
