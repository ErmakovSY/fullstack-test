// Prices a basket for the preview and for order creation: products from the database (never the
// cache), the price in the customer's currency, the VAT rate per line from the VatRateProvider,
// the coupon, then calculateOrder from @fena/domain.
import {
  type CalculateOrderResult,
  type PricingLineInput,
  type StockState,
  calculateOrder,
  canReserve,
  resolveUnitPrice,
  taxCategoryOrDefault,
} from '@fena/domain';
import {
  type CouponOption,
  type Country,
  type Currency,
  type LineRejectionReason,
  type LineRequest,
  type OrderPreviewResponse,
  type ProductCategory,
  type TaxCategory,
  type VatRateSource,
  mergeOrderLines,
} from '@fena/shared';
import { eq, inArray } from 'drizzle-orm';
import { type Executor } from '../db/client.js';
import { productTaxCategories, products } from '../db/schema.js';
import { AppError } from '../errors.js';
import {
  type CouponWithUsage,
  type CustomerRow,
  findCustomerCoupon,
  loadCustomerCoupons,
  toCouponRules,
} from './customers.js';
import { type VatRateProvider } from './vat.js';

export interface BasketLine extends PricingLineInput {
  name: string;
  vatRateSource: VatRateSource;
  stock: StockState;
}

export interface Basket {
  currency: Currency;
  deliveryCountry: Country;
  lines: BasketLine[];
}

export interface BasketRequest {
  lines: LineRequest[];
  couponCode?: string | null | undefined;
  deliveryCountry?: Country | undefined;
}

/** Resolves products, prices and VAT rates; 422 PRODUCT_NOT_PURCHASABLE lists every bad line. */
export async function loadBasket(
  exec: Executor,
  vat: VatRateProvider,
  customer: CustomerRow,
  request: BasketRequest,
  now: Date,
): Promise<Basket> {
  const currency = customer.orderCurrency as Currency;
  const deliveryCountry = request.deliveryCountry ?? (customer.deliveryCountry as Country);
  const merged = mergeOrderLines(request.lines);
  const rows = await exec
    .select({ product: products, taxCategory: productTaxCategories.taxCategory })
    .from(products)
    .leftJoin(productTaxCategories, eq(productTaxCategories.productId, products.id))
    .where(
      inArray(
        products.id,
        merged.map((l) => l.productId),
      ),
    );
  const byId = new Map(rows.map((r) => [r.product.id, r]));

  const rejected: { productId: string; reason: LineRejectionReason }[] = [];
  const lines: BasketLine[] = [];
  for (const line of merged) {
    const row = byId.get(line.productId);
    if (!row) {
      rejected.push({ productId: line.productId, reason: 'UNKNOWN_PRODUCT' });
      continue;
    }
    const unitNetMinor = resolveUnitPrice(
      { gbpMinor: row.product.priceGbpMinor, eurMinor: row.product.priceEurMinor },
      currency,
    );
    if (unitNetMinor === null) {
      rejected.push({ productId: line.productId, reason: 'NO_PRICE_IN_CURRENCY' });
      continue;
    }
    const taxCategory = taxCategoryOrDefault(row.taxCategory as TaxCategory | null);
    const rate = await vat.rateFor({ country: deliveryCountry, taxCategory, at: now });
    lines.push({
      productId: line.productId,
      name: row.product.name,
      category: row.product.category as ProductCategory,
      unitNetMinor,
      quantity: line.quantity,
      taxCategory,
      vatRateBps: rate.rateBps,
      vatRateSource: rate.source,
      stock: {
        inStock: row.product.inStock,
        stockReserved: row.product.stockReserved,
        allowSellingWhenOutOfStock: row.product.allowSellingWhenOutOfStock,
      },
    });
  }
  if (rejected.length > 0) {
    throw AppError.detailed(
      'PRODUCT_NOT_PURCHASABLE',
      'Some products cannot be bought by this customer',
      {
        products: rejected,
      },
    );
  }
  return { currency, deliveryCountry, lines };
}

/** A coupon code from the request, with its row and usage; row is null when not this customer's. */
export interface RequestedCoupon {
  code: string;
  row: CouponWithUsage | null;
}

export function priceWith(
  basket: Basket,
  coupon: RequestedCoupon | null,
  now: Date,
): CalculateOrderResult<BasketLine> {
  return calculateOrder({
    currency: basket.currency,
    lines: basket.lines,
    coupon: coupon
      ? { code: coupon.code, rules: coupon.row ? toCouponRules(coupon.row) : null }
      : null,
    usage: { used: coupon?.row?.used ?? 0, redeemed: coupon?.row?.redeemed ?? 0 },
    now,
  });
}

/** The requested coupon, optionally row-locked (order creation). */
export async function loadRequestedCoupon(
  exec: Executor,
  customer: CustomerRow,
  code: string | null | undefined,
  lock: boolean,
): Promise<RequestedCoupon | null> {
  if (!code) return null;
  const row = await findCustomerCoupon(exec, customer.id, code, lock);
  return { code, row };
}

/** POST /orders/preview: no locks, no writes. */
export async function buildPreview(
  exec: Executor,
  vat: VatRateProvider,
  customer: CustomerRow,
  request: BasketRequest,
  now: Date,
): Promise<OrderPreviewResponse> {
  const basket = await loadBasket(exec, vat, customer, request, now);
  const requested = await loadRequestedCoupon(exec, customer, request.couponCode, false);
  let result = priceWith(basket, requested, now);
  let couponView: OrderPreviewResponse['coupon'] = null;
  if (requested) {
    if (result.ok) {
      couponView = {
        code: requested.code,
        status: 'applied',
        reason: null,
        discountMinor: result.totals.discountTotalMinor,
      };
    } else {
      couponView = {
        code: requested.code,
        status: 'rejected',
        reason: result.reason,
        discountMinor: 0,
      };
      result = priceWith(basket, null, now);
    }
  }
  if (!result.ok) throw new Error('pricing without a coupon cannot fail');

  const couponOptions: CouponOption[] = (await loadCustomerCoupons(exec, customer.id)).map(
    (row) => {
      const option = priceWith(basket, { code: row.code, row }, now);
      return option.ok
        ? {
            code: row.code,
            eligible: true,
            reason: null,
            discountMinor: option.totals.discountTotalMinor,
          }
        : { code: row.code, eligible: false, reason: option.reason, discountMinor: 0 };
    },
  );

  return {
    currency: basket.currency,
    deliveryCountry: basket.deliveryCountry,
    lines: result.lines.map((line) => ({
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
      insufficientStock: !canReserve(line.stock, line.quantity),
    })),
    totals: result.totals,
    coupon: couponView,
    couponOptions,
    expectedTotal: result.totals.totalMinor,
  };
}
