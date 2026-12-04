// Order pricing: line net, coupon discount, VAT per line, totals. Pure, integer-only.
import {
  type CouponReasonCode,
  type Currency,
  MAX_LINE_QUANTITY,
  MIN_LINE_QUANTITY,
  type OrderTotals,
  type ProductCategory,
  type TaxCategory,
} from '@fena/shared';
import { type CouponRules, type CouponUsage, evaluateCoupon } from './coupon.js';
import { DomainInputError, assertMinorUnits, sumMinor, toSafeNumber } from './money.js';
import { assertRateBps, calculateVat } from './vat.js';

/** A line ready for pricing: the API has resolved the price, tax category and VAT rate. */
export interface PricingLineInput {
  productId: string;
  category: ProductCategory;
  unitNetMinor: number;
  quantity: number;
  taxCategory: TaxCategory;
  vatRateBps: number;
}

export interface LineAmounts {
  lineNetMinor: number;
  discountMinor: number;
  discountedNetMinor: number;
  vatMinor: number;
  lineTotalMinor: number;
}

/** The input line (with any extra snapshot fields the caller added) plus its computed amounts. */
export type PricedLine<L extends PricingLineInput> = L & LineAmounts;

export interface CouponRequest {
  /** The code the customer asked for. */
  code: string;
  /** The customer's coupon with that code, or null when they have none (COUPON_NOT_FOUND). */
  rules: CouponRules | null;
}

export interface CalculateOrderInput<L extends PricingLineInput> {
  currency: Currency;
  /** Already merged: one line per product. */
  lines: readonly L[];
  coupon: CouponRequest | null;
  usage: CouponUsage;
  now: Date;
}

export interface AppliedCouponResult {
  code: string;
  discountTotalMinor: number;
  capped: boolean;
}

export type CalculateOrderResult<L extends PricingLineInput> =
  | {
      ok: true;
      currency: Currency;
      lines: PricedLine<L>[];
      totals: OrderTotals;
      coupon: AppliedCouponResult | null;
    }
  | { ok: false; couponCode: string; reason: CouponReasonCode };

function validateLines(lines: readonly PricingLineInput[]): void {
  if (lines.length === 0) throw new DomainInputError('an order needs at least one line');
  const seen = new Set<string>();
  lines.forEach((line, index) => {
    if (seen.has(line.productId)) {
      throw new DomainInputError(`product ${line.productId} appears twice; merge lines first`);
    }
    seen.add(line.productId);
    if (
      !Number.isInteger(line.quantity) ||
      line.quantity < MIN_LINE_QUANTITY ||
      line.quantity > MAX_LINE_QUANTITY
    ) {
      throw new DomainInputError(`lines[${index}].quantity must be 1 to 99, got ${line.quantity}`);
    }
    assertMinorUnits(line.unitNetMinor, `lines[${index}].unitNetMinor`);
    assertRateBps(line.vatRateBps);
  });
}

/**
 * Prices an order.
 *
 * 1. Line net = unit net × quantity.
 * 2. Evaluate the coupon; if it fails, return its reason code.
 * 3. Allocate the discount across eligible lines (largest remainder).
 * 4. Discounted net = line net − line discount.
 * 5. VAT per line = discounted net × rate_bps / 10 000, half-up.
 * 6. Totals are sums of the lines, so they always add up.
 */
export function calculateOrder<L extends PricingLineInput>(
  input: CalculateOrderInput<L>,
): CalculateOrderResult<L> {
  validateLines(input.lines);

  const lineNets = input.lines.map((line) =>
    toSafeNumber(BigInt(line.unitNetMinor) * BigInt(line.quantity), 'lineNet'),
  );

  let lineDiscounts = lineNets.map(() => 0);
  let coupon: AppliedCouponResult | null = null;
  if (input.coupon !== null) {
    const evaluation = evaluateCoupon(
      input.coupon.rules,
      input.lines.map((line, index) => ({
        category: line.category,
        lineNetMinor: lineNets[index] ?? 0,
      })),
      input.usage,
      input.now,
    );
    if (!evaluation.ok) {
      return { ok: false, couponCode: input.coupon.code, reason: evaluation.reason };
    }
    lineDiscounts = evaluation.lineDiscounts;
    coupon = {
      code: input.coupon.code,
      discountTotalMinor: evaluation.discountTotalMinor,
      capped: evaluation.capped,
    };
  }

  const lines = input.lines.map((line, index): PricedLine<L> => {
    const lineNetMinor = lineNets[index] ?? 0;
    const discountMinor = lineDiscounts[index] ?? 0;
    const discountedNetMinor = lineNetMinor - discountMinor;
    const vatMinor = calculateVat(discountedNetMinor, line.vatRateBps);
    return {
      ...line,
      lineNetMinor,
      discountMinor,
      discountedNetMinor,
      vatMinor,
      lineTotalMinor: discountedNetMinor + vatMinor,
    };
  });

  return {
    ok: true,
    currency: input.currency,
    lines,
    totals: {
      subtotalNetMinor: sumMinor(lines.map((line) => line.lineNetMinor)),
      discountTotalMinor: sumMinor(lines.map((line) => line.discountMinor)),
      vatTotalMinor: sumMinor(lines.map((line) => line.vatMinor)),
      totalMinor: sumMinor(lines.map((line) => line.lineTotalMinor)),
    },
    coupon,
  };
}

/** A product's price list as provided: either price may be missing. */
export interface PriceList {
  gbpMinor?: number | null | undefined;
  eurMinor?: number | null | undefined;
}

/** Net unit price in the customer's currency, or null when the product is not sold in it. */
export function resolveUnitPrice(priceList: PriceList, currency: Currency): number | null {
  const price = currency === 'GBP' ? priceList.gbpMinor : priceList.eurMinor;
  if (price === null || price === undefined) return null;
  assertMinorUnits(price, `${currency} price`);
  return price;
}
