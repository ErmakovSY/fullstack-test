import { type Currency, type OrderLine } from '@fena/shared';
import { type ReactNode } from 'react';
import { formatMoney, formatRate } from '../../format/money';

/**
 * Priced lines (preview or order snapshot): quantity × unit net, coupon discount, VAT rate and
 * amount, line total. `controls` adds per-line controls (quantity, remove) on the review screen.
 */
export function OrderLines({
  lines,
  currency,
  controls,
  notes,
}: {
  lines: readonly OrderLine[];
  currency: Currency;
  controls?: (line: OrderLine) => ReactNode;
  notes?: (line: OrderLine) => ReactNode;
}) {
  return (
    <ul className="divide-y divide-slate-200" aria-label="Order lines">
      {lines.map((line) => (
        <li key={line.productId} className="py-4" aria-label={line.name}>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="font-medium">{line.name}</p>
              <p className="text-sm text-slate-600">
                {line.quantity} × {formatMoney(line.unitNetMinor, currency)}{' '}
                <span className="text-slate-400">excl. VAT</span>
              </p>
            </div>
            <p className="shrink-0 font-semibold" data-testid="line-total">
              {formatMoney(line.lineTotalMinor, currency)}
            </p>
          </div>
          <dl className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-slate-500">
            {line.discountMinor > 0 && (
              <div className="text-emerald-700">
                <dt className="inline">Coupon </dt>
                <dd className="inline">−{formatMoney(line.discountMinor, currency)}</dd>
              </div>
            )}
            <div>
              <dt className="inline">VAT {formatRate(line.vatRateBps)} </dt>
              <dd className="inline">{formatMoney(line.vatMinor, currency)}</dd>
            </div>
          </dl>
          {notes?.(line)}
          {controls && <div className="mt-3">{controls(line)}</div>}
        </li>
      ))}
    </ul>
  );
}
