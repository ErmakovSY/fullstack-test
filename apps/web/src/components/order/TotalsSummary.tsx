import { type Currency, type OrderTotals } from '@fena/shared';
import { formatMoney } from '../../format/money';

export function TotalsSummary({
  totals,
  currency,
  couponCode,
}: {
  totals: OrderTotals;
  currency: Currency;
  couponCode?: string | null | undefined;
}) {
  return (
    <dl className="space-y-1.5 text-sm" aria-label="Totals">
      <div className="flex justify-between">
        <dt className="text-slate-600">Subtotal (excl. VAT)</dt>
        <dd>{formatMoney(totals.subtotalNetMinor, currency)}</dd>
      </div>
      {totals.discountTotalMinor > 0 && (
        <div className="flex justify-between text-emerald-700">
          <dt>Discount{couponCode ? ` (${couponCode})` : ''}</dt>
          <dd>−{formatMoney(totals.discountTotalMinor, currency)}</dd>
        </div>
      )}
      <div className="flex justify-between">
        <dt className="text-slate-600">VAT</dt>
        <dd>{formatMoney(totals.vatTotalMinor, currency)}</dd>
      </div>
      <div className="flex justify-between border-t border-slate-200 pt-2 text-base font-semibold">
        <dt>Total</dt>
        <dd data-testid="order-total">{formatMoney(totals.totalMinor, currency)}</dd>
      </div>
    </dl>
  );
}
