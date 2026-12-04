import { type Currency } from '@fena/shared';

const LOCALE_BY_CURRENCY: Record<Currency, string> = { GBP: 'en-GB', EUR: 'en-IE' };
const formatters = new Map<Currency, Intl.NumberFormat>();

/** Formats integer minor units (pence, cents) for display; money is never stored as a float. */
export function formatMoney(minor: number, currency: Currency): string {
  let formatter = formatters.get(currency);
  if (!formatter) {
    formatter = new Intl.NumberFormat(LOCALE_BY_CURRENCY[currency], {
      style: 'currency',
      currency,
    });
    formatters.set(currency, formatter);
  }
  return formatter.format(minor / 100);
}

/** VAT rate from basis points: 2000 → "20%", 1350 → "13.5%". */
export function formatRate(bps: number): string {
  return `${Number((bps / 100).toFixed(2))}%`;
}

/** Coupon percentage: 10 → "10%", 12.5 → "12.5%". */
export function formatPercentage(percentage: number): string {
  return `${Number(percentage.toFixed(2))}%`;
}

const dateTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

export function formatDateTime(iso: string): string {
  return dateTime.format(new Date(iso));
}

/** mm:ss (or h:mm:ss) for a countdown; never negative. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${ss}` : `${minutes}:${ss}`;
}
