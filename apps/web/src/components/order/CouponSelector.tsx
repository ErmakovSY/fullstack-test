import { type Currency } from '@fena/shared';
import {
  type ClientCoupon as Coupon,
  type ClientCouponApplication as CouponApplication,
  type ClientCouponOption as CouponOption,
} from '../../api/contract';
import { couponReasonMessage } from '../../format/labels';
import { formatMoney, formatPercentage } from '../../format/money';

function describe(coupon: Coupon, currency: Currency): string {
  const scope = coupon.category ? `${coupon.category} items` : 'everything';
  const parts = [`${formatPercentage(coupon.discountPercentage)} off ${scope}`];
  if (coupon.minSubtotalMinor !== null) {
    parts.push(`min. ${formatMoney(coupon.minSubtotalMinor, currency)}`);
  }
  if (coupon.maxDiscountMinor !== null) {
    parts.push(`up to ${formatMoney(coupon.maxDiscountMinor, currency)}`);
  }
  return parts.join(' · ');
}

/**
 * One coupon per order. Eligibility, reason and discount come from the preview's couponOptions
 * (how each coupon would apply to this basket); before the first preview, the lookup's
 * basket-independent unavailableReason is used.
 */
export function CouponSelector({
  coupons,
  options,
  applied,
  selected,
  currency,
  onSelect,
}: {
  coupons: readonly Coupon[];
  options: readonly CouponOption[] | undefined;
  applied: CouponApplication | null | undefined;
  selected: string | null;
  currency: Currency;
  onSelect: (code: string | null) => void;
}) {
  if (coupons.length === 0) {
    return <p className="text-sm text-slate-500">You have no coupons.</p>;
  }
  const radio = 'mt-0.5 h-4 w-4 accent-indigo-600';
  return (
    <fieldset>
      <legend className="sr-only">Coupon</legend>
      <div className="space-y-2">
        <label className="flex cursor-pointer items-start gap-3 rounded-md border border-slate-200 p-3 has-checked:border-indigo-400 has-checked:bg-indigo-50/50">
          <input
            type="radio"
            name="coupon"
            className={radio}
            checked={selected === null}
            onChange={() => onSelect(null)}
          />
          <span className="text-sm font-medium">No coupon</span>
        </label>
        {coupons.map((coupon) => {
          const option = options?.find((o) => o.code === coupon.code);
          const eligible = option ? option.eligible : coupon.unavailableReason === null;
          const reason = option ? option.reason : coupon.unavailableReason;
          const isSelected = selected === coupon.code;
          const rejectedNow = isSelected && applied?.status === 'rejected';
          return (
            <label
              key={coupon.code}
              className={`flex items-start gap-3 rounded-md border p-3 ${
                eligible ? 'cursor-pointer border-slate-200' : 'border-slate-200 bg-slate-50'
              } has-checked:border-indigo-400 has-checked:bg-indigo-50/50`}
            >
              <input
                type="radio"
                name="coupon"
                className={radio}
                checked={isSelected}
                // A coupon that cannot apply stays visible with its reason; once selected it
                // stays selectable so the customer can see why and switch away.
                disabled={!eligible && !isSelected}
                onChange={() => onSelect(coupon.code)}
                aria-describedby={`coupon-${coupon.code}-info`}
              />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span className="font-mono text-sm font-semibold">{coupon.code}</span>
                  {eligible && option && option.discountMinor > 0 && (
                    <span className="text-sm font-medium text-emerald-700">
                      Saves {formatMoney(option.discountMinor, currency)}
                    </span>
                  )}
                </span>
                <span id={`coupon-${coupon.code}-info`} className="block text-xs text-slate-600">
                  {describe(coupon, currency)}
                  {!eligible && reason && (
                    <span
                      className={`mt-0.5 block ${rejectedNow ? 'font-medium text-red-700' : 'text-slate-500'}`}
                      data-testid={`coupon-reason-${coupon.code}`}
                    >
                      {couponReasonMessage(reason, coupon, currency)}
                    </span>
                  )}
                </span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
