/**
 * In-memory mock of the Orders API behaviour, priced with the real @fena/domain functions so the
 * figures match the API: line merging, coupon evaluation and allocation, VAT half-up per line,
 * stock reservation, PRICE_CHANGED, idempotency, expiry on read, one open checkout per order,
 * refunds. Payment and refund outcomes are simulated after a short delay.
 */
import {
  availableActions,
  calculateOrder,
  calculateVat,
  canReserve,
  checkCouponAvailability,
  type CouponRequest,
  type CouponRules,
  type CouponUsage,
  isOverdue,
  orderStatusFor,
  productAvailability,
  stockLevel,
  formatOrderNumber,
} from '@fena/domain';
import {
  type ApiErrorDetails,
  type Country,
  type Coupon,
  type CouponOption,
  type CreateOrderRequest,
  type Currency,
  type CustomerLookupResponse,
  type DetailedErrorCode,
  type ErrorCode,
  mergeOrderLines,
  type Order,
  type OrderListResponse,
  type OrderPreviewRequest,
  type OrderPreviewResponse,
  type PaymentStatus,
  type PreviewLine,
  type Product,
  type ProductListResponse,
  type RefundResponse,
  type StartPaymentResponse,
  type TestCardShortcut,
} from '@fena/shared';
import {
  type MockCoupon,
  type MockCustomer,
  type MockProduct,
  seedCustomers,
  seedProducts,
  VAT_RATES_BPS,
} from './data';

/** An error the handlers turn into a contract error body. */
export class MockApiError extends Error {
  readonly code: ErrorCode;
  readonly details: unknown;
  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.code = code;
    this.details = details;
  }
  static detailed<C extends DetailedErrorCode>(
    code: C,
    message: string,
    details: ApiErrorDetails<C>,
  ): MockApiError {
    return new MockApiError(code, message, details);
  }
}

export interface MockDbOptions {
  /** Unpaid orders expire after this long (10 minutes, like the API). */
  orderExpiryMs?: number;
  /** Delay before a simulated checkout or refund result. */
  outcomeDelayMs?: number;
  /** Origin used for the fake hosted checkout URL. */
  checkoutOrigin?: string;
}

interface StoredOrder {
  order: Omit<Order, 'availableActions'>;
  email: string;
  couponCode: string | null;
  /** Simulated provider result for a test-card checkout, applied when due (on read). */
  pendingCard?: { attemptId: string; card: TestCardShortcut; dueAt: number } | undefined;
  /** Simulated refund success, applied when due (on read). */
  refundDueAt?: number | undefined;
}

interface PersistedState {
  customers: MockCustomer[];
  products: MockProduct[];
  orders: [string, StoredOrder][];
  idempotency: [string, IdempotentResult][];
  sequence: number;
}

const PERSIST_KEY = 'fena.mock-api.v1';

interface IdempotentResult {
  fingerprint: string;
  status: number;
  body: unknown;
}

const uuid = () => globalThis.crypto.randomUUID();
const iso = (date: Date) => date.toISOString();

function couponRules(coupon: MockCoupon): CouponRules {
  return {
    code: coupon.code,
    discountPercentage: coupon.discountPercentage,
    category: coupon.category,
    expired: coupon.expired,
    maxUses: coupon.maxUses,
    minSubtotalMinor: coupon.minSubtotalMinor,
    maxDiscountMinor: coupon.maxDiscountMinor,
    validFrom: coupon.validFrom ? new Date(coupon.validFrom) : null,
    validUntil: coupon.validUntil ? new Date(coupon.validUntil) : null,
  };
}

export class MockDb {
  private customers: MockCustomer[] = [];
  private products: MockProduct[] = [];
  private orders = new Map<string, StoredOrder>();
  private idempotency = new Map<string, IdempotentResult>();
  private storage: Storage | undefined;
  private sequence = 100_000;
  readonly options: Required<MockDbOptions>;
  /** Reasons for the next refunds to fail permanently (payment-sim's failNextRefunds). */
  private refundFailures: string[] = [];
  private readonly defaultOutcomeDelayMs: number;

  constructor(options: MockDbOptions = {}) {
    this.options = {
      orderExpiryMs: options.orderExpiryMs ?? 10 * 60_000,
      outcomeDelayMs: options.outcomeDelayMs ?? 1_500,
      checkoutOrigin:
        options.checkoutOrigin ?? globalThis.location?.origin ?? 'http://localhost:5173',
    };
    this.defaultOutcomeDelayMs = this.options.outcomeDelayMs;
    this.reset();
  }

  reset(): void {
    this.refundFailures = [];
    this.setOutcomeDelay(this.defaultOutcomeDelayMs);
    this.customers = seedCustomers();
    this.products = seedProducts();
    this.orders.clear();
    this.idempotency.clear();
    this.sequence = 100_000;
    this.storage?.removeItem(PERSIST_KEY);
  }

  /**
   * Browser development only: keep the mock state in sessionStorage, so it survives the full-page
   * redirect to the (fake) hosted checkout and reloads. Tests keep it in memory.
   */
  persistTo(storage: Storage): void {
    this.storage = storage;
    try {
      const raw = storage.getItem(PERSIST_KEY);
      if (!raw) return;
      const state = JSON.parse(raw) as PersistedState;
      this.customers = state.customers;
      this.products = state.products;
      this.orders = new Map(state.orders);
      this.idempotency = new Map(state.idempotency);
      this.sequence = state.sequence;
    } catch {
      this.reset();
    }
  }

  /** Called by the handlers after every request. */
  save(): void {
    if (!this.storage) return;
    const state: PersistedState = {
      customers: this.customers,
      products: this.products,
      orders: [...this.orders],
      idempotency: [...this.idempotency],
      sequence: this.sequence,
    };
    try {
      this.storage.setItem(PERSIST_KEY, JSON.stringify(state));
    } catch {
      // Storage full: the in-memory state still works until the next reload.
    }
  }

  now(): Date {
    return new Date();
  }

  // -------------------------------------------------------------------------------------------
  // Test helpers
  // -------------------------------------------------------------------------------------------

  product(id: string): MockProduct | undefined {
    return this.products.find((p) => p.id === id);
  }

  /** Makes the next `count` refunds fail permanently with `reason`. */
  failNextRefunds(count: number, reason = 'refund_declined_by_bank'): void {
    this.refundFailures.push(...Array.from({ length: count }, () => reason));
  }

  /** Delay before simulated checkout and refund results (tests shorten it). */
  setOutcomeDelay(ms: number): void {
    (this.options as { outcomeDelayMs: number }).outcomeDelayMs = ms;
  }

  /** Changes a price (to provoke PRICE_CHANGED). */
  setPrice(productId: string, currency: Currency, unitNetMinor: number): void {
    const product = this.product(productId);
    if (!product) throw new Error(`unknown product ${productId}`);
    product.prices[currency] = unitNetMinor;
  }

  /** Inserts an order in a given state, for screens that need one. */
  seedOrder(
    email: string,
    patch: Partial<Omit<Order, 'availableActions'>> = {},
  ): Omit<Order, 'availableActions'> {
    const preview = this.preview(email, {
      email,
      lines: [{ productId: 'prod-desk', quantity: 1 }],
    });
    const created = this.now();
    const paymentStatus = patch.paymentStatus ?? 'pending';
    const order: Omit<Order, 'availableActions'> = {
      id: uuid(),
      orderNumber: formatOrderNumber(++this.sequence),
      currency: preview.currency,
      deliveryCountry: preview.deliveryCountry,
      orderStatus: orderStatusFor(paymentStatus),
      paymentStatus,
      coupon: null,
      lines: preview.lines.map(({ insufficientStock: _ignored, ...line }) => line),
      totals: preview.totals,
      createdAt: iso(created),
      expiresAt: iso(new Date(created.getTime() + this.options.orderExpiryMs)),
      paidAt: null,
      lastPaymentAttempt: null,
      refund: null,
      automaticRefund: null,
      ...patch,
    };
    order.orderStatus = orderStatusFor(order.paymentStatus);
    this.orders.set(order.id, { order, email, couponCode: null });
    return order;
  }

  // -------------------------------------------------------------------------------------------
  // Catalogue and customers
  // -------------------------------------------------------------------------------------------

  private customer(email: string): MockCustomer {
    // Exact match, including letter case (tab 2, 4.1).
    const found = this.customers.find((c) => c.customer.email === email);
    if (!found) throw new MockApiError('CUSTOMER_NOT_FOUND', 'No customer with this email');
    return found;
  }

  private vatRate(product: Pick<MockProduct, 'taxCategory'>, country: Country): number {
    return VAT_RATES_BPS[country][product.taxCategory];
  }

  private productView(product: MockProduct, currency: Currency, country: Country): Product {
    const unitNetMinor = product.prices[currency] ?? null;
    const vatRateBps = this.vatRate(product, country);
    return {
      id: product.id,
      name: product.name,
      shortDescription: product.shortDescription,
      category: product.category,
      taxCategory: product.taxCategory,
      unitNetMinor,
      vatRateBps,
      unitGrossEstimateMinor:
        unitNetMinor === null ? null : unitNetMinor + calculateVat(unitNetMinor, vatRateBps),
      stockLevel: stockLevel(product),
      ...productAvailability(unitNetMinor, product),
    };
  }

  listProducts(currency: Currency, deliveryCountry: Country): ProductListResponse {
    return {
      currency,
      deliveryCountry,
      items: this.products.map((p) => this.productView(p, currency, deliveryCountry)),
    };
  }

  getProduct(productId: string, currency: Currency, deliveryCountry: Country): Product {
    const product = this.product(productId);
    if (!product) throw new MockApiError('PRODUCT_NOT_FOUND', 'Unknown product');
    return this.productView(product, currency, deliveryCountry);
  }

  private couponView(email: string, coupon: MockCoupon): Coupon {
    const { used, ...rest } = coupon;
    return {
      ...rest,
      usesRemaining: Math.max(0, coupon.maxUses - used),
      unavailableReason: checkCouponAvailability(
        couponRules(coupon),
        this.couponUsage(email, coupon),
        this.now(),
      ),
    };
  }

  /** Like the API: uses taken, and how many of them are paid (the rest are held by open orders). */
  private couponUsage(email: string, coupon: MockCoupon): CouponUsage {
    let held = 0;
    for (const stored of this.orders.values()) {
      if (
        stored.email === email &&
        stored.couponCode === coupon.code &&
        stored.order.orderStatus === 'open'
      ) {
        held += 1;
      }
    }
    return { used: coupon.used, redeemed: Math.max(0, coupon.used - held) };
  }

  lookupCustomer(email: string): CustomerLookupResponse {
    const { customer, coupons } = this.customer(email);
    return { customer, coupons: coupons.map((c) => this.couponView(email, c)) };
  }

  // -------------------------------------------------------------------------------------------
  // Pricing
  // -------------------------------------------------------------------------------------------

  preview(email: string, request: OrderPreviewRequest): OrderPreviewResponse {
    const { customer, coupons } = this.customer(email);
    const currency = customer.orderCurrency;
    const deliveryCountry = request.deliveryCountry ?? customer.deliveryCountry;
    const merged = mergeOrderLines(request.lines);

    const rejected: { productId: string; reason: 'UNKNOWN_PRODUCT' | 'NO_PRICE_IN_CURRENCY' }[] =
      [];
    const pricingLines = merged.flatMap((line) => {
      const product = this.product(line.productId);
      if (!product) {
        rejected.push({ productId: line.productId, reason: 'UNKNOWN_PRODUCT' });
        return [];
      }
      const unitNetMinor = product.prices[currency];
      if (unitNetMinor === undefined) {
        rejected.push({ productId: line.productId, reason: 'NO_PRICE_IN_CURRENCY' });
        return [];
      }
      return [
        {
          productId: product.id,
          name: product.name,
          category: product.category,
          quantity: line.quantity,
          unitNetMinor,
          taxCategory: product.taxCategory,
          vatRateBps: this.vatRate(product, deliveryCountry),
        },
      ];
    });
    if (rejected.length > 0) {
      throw MockApiError.detailed(
        'PRODUCT_NOT_PURCHASABLE',
        'Some products cannot be bought in this currency',
        { products: rejected },
      );
    }

    const now = this.now();
    const price = (code: string | null) => {
      const found = code === null ? undefined : coupons.find((c) => c.code === code);
      const request: CouponRequest | null =
        code === null ? null : { code, rules: found ? couponRules(found) : null };
      return calculateOrder({
        currency,
        lines: pricingLines,
        coupon: request,
        usage: found ? this.couponUsage(email, found) : { used: 0 },
        now,
      });
    };

    const requested = request.couponCode ?? null;
    let result = price(requested);
    let coupon: OrderPreviewResponse['coupon'] = null;
    if (!result.ok) {
      coupon = { code: requested!, status: 'rejected', reason: result.reason, discountMinor: 0 };
      result = price(null);
    } else if (result.coupon) {
      coupon = {
        code: result.coupon.code,
        status: 'applied',
        reason: null,
        discountMinor: result.coupon.discountTotalMinor,
      };
    }
    if (!result.ok) throw new Error('pricing without a coupon cannot fail');

    const couponOptions: CouponOption[] = coupons.map((c) => {
      const option = price(c.code);
      return option.ok
        ? {
            code: c.code,
            eligible: true,
            reason: null,
            discountMinor: option.coupon?.discountTotalMinor ?? 0,
          }
        : { code: c.code, eligible: false, reason: option.reason, discountMinor: 0 };
    });

    const lines: PreviewLine[] = result.lines.map((line) => {
      const product = this.product(line.productId)!;
      return {
        productId: line.productId,
        name: line.name,
        category: line.category,
        quantity: line.quantity,
        unitNetMinor: line.unitNetMinor,
        lineNetMinor: line.lineNetMinor,
        discountMinor: line.discountMinor,
        discountedNetMinor: line.discountedNetMinor,
        taxCategory: line.taxCategory,
        vatRateBps: line.vatRateBps,
        vatMinor: line.vatMinor,
        lineTotalMinor: line.lineTotalMinor,
        insufficientStock: !canReserve(product, line.quantity),
      };
    });

    return {
      currency,
      deliveryCountry,
      lines,
      totals: result.totals,
      coupon,
      couponOptions,
      expectedTotal: result.totals.totalMinor,
    };
  }

  // -------------------------------------------------------------------------------------------
  // Orders
  // -------------------------------------------------------------------------------------------

  private replay<T>(key: string, scope: string, request: unknown, run: () => T, status: number) {
    const fingerprint = JSON.stringify({ scope, request });
    const previous = this.idempotency.get(key);
    if (previous) {
      if (previous.fingerprint !== fingerprint) {
        throw new MockApiError(
          'IDEMPOTENCY_KEY_REUSED',
          'Idempotency-Key was used with a different request',
        );
      }
      return { status: 200, body: previous.body as T, replayed: true };
    }
    const body = run();
    this.idempotency.set(key, { fingerprint, status, body });
    return { status, body, replayed: false };
  }

  createOrder(body: CreateOrderRequest, idempotencyKey: string): { status: number; body: Order } {
    return this.replay(idempotencyKey, 'createOrder', body, () => this.insertOrder(body), 201);
  }

  private insertOrder(body: CreateOrderRequest): Order {
    const preview = this.preview(body.email, body);
    const requested = body.couponCode ?? null;
    if (preview.coupon?.status === 'rejected') {
      throw MockApiError.detailed('COUPON_REJECTED', 'Coupon cannot be applied', {
        couponCode: preview.coupon.code,
        reason: preview.coupon.reason!,
      });
    }
    if (preview.expectedTotal !== body.expectedTotal) {
      throw MockApiError.detailed('PRICE_CHANGED', 'The total changed', { preview });
    }
    const short = preview.lines.filter((l) => l.insufficientStock).map((l) => l.productId);
    if (short.length > 0) {
      throw MockApiError.detailed('OUT_OF_STOCK', 'Not enough stock', {
        productIds: short,
      });
    }

    // Reserve stock (ascending id, like the API) and the coupon use.
    for (const line of [...preview.lines].sort((a, b) => a.productId.localeCompare(b.productId))) {
      this.product(line.productId)!.stockReserved += line.quantity;
    }
    const { coupons } = this.customer(body.email);
    const coupon = requested ? coupons.find((c) => c.code === requested) : undefined;
    if (coupon) coupon.used += 1;

    const created = this.now();
    const zeroTotal = preview.totals.totalMinor === 0;
    const paymentStatus: PaymentStatus = zeroTotal ? 'paid' : 'pending';
    const order: Omit<Order, 'availableActions'> = {
      id: uuid(),
      orderNumber: formatOrderNumber(++this.sequence),
      currency: preview.currency,
      deliveryCountry: preview.deliveryCountry,
      orderStatus: orderStatusFor(paymentStatus),
      paymentStatus,
      coupon: coupon
        ? {
            code: coupon.code,
            discountPercentage: coupon.discountPercentage,
            category: coupon.category,
          }
        : null,
      lines: preview.lines.map(({ insufficientStock: _ignored, ...line }) => line),
      totals: preview.totals,
      createdAt: iso(created),
      expiresAt: iso(new Date(created.getTime() + this.options.orderExpiryMs)),
      // A zero-total order (100% coupon) is confirmed at once, without a checkout.
      paidAt: zeroTotal ? iso(created) : null,
      lastPaymentAttempt: null,
      refund: null,
      automaticRefund: null,
    };
    if (zeroTotal) this.deductStock(order);
    this.orders.set(order.id, { order, email: body.email, couponCode: requested });
    return this.view(order);
  }

  private deductStock(order: Pick<Order, 'lines'>): void {
    for (const line of order.lines) {
      const product = this.product(line.productId);
      if (!product) continue;
      product.stockReserved = Math.max(0, product.stockReserved - line.quantity);
      product.inStock -= line.quantity;
    }
  }

  private releaseStock(order: Pick<Order, 'lines'>, restock: boolean): void {
    for (const line of order.lines) {
      const product = this.product(line.productId);
      if (!product) continue;
      if (restock) product.inStock += line.quantity;
      else product.stockReserved = Math.max(0, product.stockReserved - line.quantity);
    }
  }

  private releaseCoupon(stored: StoredOrder): void {
    if (!stored.couponCode) return;
    const coupon = this.customer(stored.email).coupons.find((c) => c.code === stored.couponCode);
    if (coupon) coupon.used = Math.max(0, coupon.used - 1);
  }

  private view(order: Omit<Order, 'availableActions'>): Order {
    return {
      ...order,
      // Like the API: a zero-total order was paid by its coupon and has nothing to refund.
      availableActions:
        order.totals.totalMinor === 0
          ? []
          : availableActions(
              { paymentStatus: order.paymentStatus, expiresAt: new Date(order.expiresAt) },
              this.now(),
            ),
    };
  }

  /** Expire on read, like the API: an overdue order is never shown as payable. */
  private load(email: string, orderId: string): StoredOrder {
    const stored = this.orders.get(orderId);
    if (!stored || stored.email !== email) {
      throw new MockApiError('ORDER_NOT_FOUND', 'Order not found');
    }
    this.applyDueOutcomes(stored);
    const { order } = stored;
    if (
      isOverdue(
        { paymentStatus: order.paymentStatus, expiresAt: new Date(order.expiresAt) },
        this.now(),
      )
    ) {
      this.setStatus(stored, 'expired');
      this.releaseStock(order, false);
      this.releaseCoupon(stored);
      if (order.lastPaymentAttempt?.status === 'open') {
        order.lastPaymentAttempt = {
          ...order.lastPaymentAttempt,
          status: 'canceled',
          updatedAt: iso(this.now()),
        };
      }
    }
    return stored;
  }

  private setStatus(stored: StoredOrder, paymentStatus: PaymentStatus): void {
    stored.order.paymentStatus = paymentStatus;
    stored.order.orderStatus = orderStatusFor(paymentStatus);
  }

  getOrder(email: string, orderId: string): Order {
    return this.view(this.load(email, orderId).order);
  }

  listOrders(email: string, cursor: string | undefined, limit: number): OrderListResponse {
    this.customer(email);
    const mine = [...this.orders.values()]
      .filter((o) => o.email === email)
      .map((o) => this.load(email, o.order.id).order)
      .sort(
        (a, b) =>
          b.createdAt.localeCompare(a.createdAt) || b.orderNumber.localeCompare(a.orderNumber),
      );
    const start = cursor ? Number.parseInt(cursor, 10) || 0 : 0;
    const page = mine.slice(start, start + limit);
    const next = start + limit;
    return {
      items: page.map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        currency: o.currency,
        orderStatus: o.orderStatus,
        paymentStatus: o.paymentStatus,
        totalMinor: o.totals.totalMinor,
        itemCount: o.lines.reduce((sum, l) => sum + l.quantity, 0),
        createdAt: o.createdAt,
        expiresAt: o.expiresAt,
      })),
      nextCursor: next < mine.length ? String(next) : null,
    };
  }

  // -------------------------------------------------------------------------------------------
  // Payments and refunds
  // -------------------------------------------------------------------------------------------

  /**
   * Simulated webhooks: a test-card result or a refund result becomes visible once its delay has
   * passed, on the next read (the page polls). No timers, so state can be persisted and reset.
   */
  private applyDueOutcomes(stored: StoredOrder): void {
    const now = this.now().getTime();
    const pending = stored.pendingCard;
    if (pending && now >= pending.dueAt) {
      stored.pendingCard = undefined;
      // The provider refuses card payments after the order's expiry.
      if (pending.dueAt < new Date(stored.order.expiresAt).getTime()) {
        this.completeAttempt(stored, pending.attemptId, pending.card);
      }
    }
    if (stored.refundDueAt !== undefined && now >= stored.refundDueAt) {
      stored.refundDueAt = undefined;
      const { order } = stored;
      if (order.paymentStatus === 'refund_pending' && order.refund?.status === 'pending') {
        const failure = this.refundFailures.shift();
        if (failure) {
          // Permanent failure, like the API: back to paid with the reason; asking again is allowed.
          order.refund = {
            ...order.refund,
            status: 'failed',
            failureReason: failure,
            processedAt: iso(this.now()),
          };
          this.setStatus(stored, 'paid');
        } else {
          order.refund = { ...order.refund, status: 'succeeded', processedAt: iso(this.now()) };
          this.setStatus(stored, 'refunded');
          this.releaseStock(order, true);
          this.releaseCoupon(stored);
        }
      }
    }
  }

  startPayment(
    email: string,
    orderId: string,
    testCard: TestCardShortcut | undefined,
    idempotencyKey: string,
  ): { status: number; body: StartPaymentResponse } {
    return this.replay(
      idempotencyKey,
      `startPayment:${orderId}`,
      { testCard },
      () => this.openCheckout(email, orderId, testCard),
      201,
    );
  }

  private openCheckout(
    email: string,
    orderId: string,
    testCard: TestCardShortcut | undefined,
  ): StartPaymentResponse {
    const stored = this.load(email, orderId);
    const { order } = stored;
    const stateDetails = { orderStatus: order.orderStatus, paymentStatus: order.paymentStatus };
    if (order.paymentStatus === 'expired') {
      throw MockApiError.detailed('ORDER_EXPIRED', 'Order expired', stateDetails);
    }
    if (order.paymentStatus !== 'pending' || order.totals.totalMinor === 0) {
      throw MockApiError.detailed('ORDER_NOT_PAYABLE', 'Order is not payable', stateDetails);
    }
    // There is no hosted page in the mocks: the "checkout" sends the browser straight back the
    // way payment-sim does (?payment_intent=…&redirect_status=…), and the result follows later.
    const checkoutUrl = (attemptId: string) =>
      `${this.options.checkoutOrigin}/orders/${order.id}?payment_intent=mock_${attemptId}&redirect_status=processing${testCard ? `&card=${testCard}` : ''}`;

    const open = order.lastPaymentAttempt;
    if (open && (open.status === 'open' || open.status === 'processing')) {
      return {
        attempt: open,
        checkoutUrl: checkoutUrl(open.id),
        expiresAt: order.expiresAt,
        resumed: true,
      };
    }
    const now = iso(this.now());
    const attempt = {
      id: uuid(),
      status: 'open' as const,
      amountMinor: order.totals.totalMinor,
      failureReason: null,
      createdAt: now,
      updatedAt: now,
    };
    order.lastPaymentAttempt = attempt;
    {
      // Without a test card the customer would pick one on the hosted page: simulate success.
      stored.pendingCard = {
        attemptId: attempt.id,
        card: testCard ?? 'success',
        dueAt: this.now().getTime() + this.options.outcomeDelayMs,
      };
    }
    return {
      attempt,
      checkoutUrl: checkoutUrl(attempt.id),
      expiresAt: order.expiresAt,
      resumed: false,
    };
  }

  /** Simulates the provider webhook for a test card. */
  private completeAttempt(stored: StoredOrder, attemptId: string, card: TestCardShortcut): void {
    const { order } = stored;
    const attempt = order.lastPaymentAttempt;
    if (!attempt || attempt.id !== attemptId || attempt.status !== 'open') return;
    const updatedAt = iso(this.now());
    if (card === 'declined') {
      order.lastPaymentAttempt = {
        ...attempt,
        status: 'failed',
        failureReason: 'card_declined',
        updatedAt,
      };
      return;
    }
    order.lastPaymentAttempt = { ...attempt, status: 'succeeded', updatedAt };
    if (order.paymentStatus === 'pending') {
      this.setStatus(stored, 'paid');
      order.paidAt = updatedAt;
      this.deductStock(order);
    }
  }

  requestRefund(email: string, orderId: string, idempotencyKey: string) {
    return this.replay(
      idempotencyKey,
      `refund:${orderId}`,
      {},
      () => this.startRefund(email, orderId),
      202,
    );
  }

  private startRefund(email: string, orderId: string): RefundResponse {
    const stored = this.load(email, orderId);
    const { order } = stored;
    if (order.paymentStatus === 'refund_pending' && order.refund?.status === 'pending') {
      return { refund: order.refund, order: this.view(order) };
    }
    if (order.paymentStatus !== 'paid') {
      throw MockApiError.detailed('REFUND_NOT_ALLOWED', 'Order cannot be refunded', {
        orderStatus: order.orderStatus,
        paymentStatus: order.paymentStatus,
      });
    }
    const refund = {
      id: uuid(),
      status: 'pending' as const,
      amountMinor: order.totals.totalMinor,
      failureReason: null,
      createdAt: iso(this.now()),
      processedAt: null,
    };
    order.refund = refund;
    this.setStatus(stored, 'refund_pending');
    stored.refundDueAt = this.now().getTime() + this.options.outcomeDelayMs;
    return { refund, order: this.view(order) };
  }
}

/** The mock backend used by the handlers (browser dev and tests); reset between tests. */
export const mockDb = new MockDb();
