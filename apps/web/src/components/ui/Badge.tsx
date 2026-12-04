import { type OrderStatus, type PaymentStatus } from '@fena/shared';
import {
  ORDER_STATUS_LABELS,
  ORDER_STATUS_TONES,
  PAYMENT_STATUS_LABELS,
  PAYMENT_STATUS_TONES,
  type Tone,
} from '../../format/labels';

const TONES: Record<Tone, string> = {
  neutral: 'bg-slate-100 text-slate-700 ring-slate-200',
  info: 'bg-sky-50 text-sky-800 ring-sky-200',
  success: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
  warning: 'bg-amber-50 text-amber-800 ring-amber-200',
  danger: 'bg-red-50 text-red-800 ring-red-200',
};

export function Badge({ tone, children }: { tone: Tone; children: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-inset ${TONES[tone]}`}
    >
      {children}
    </span>
  );
}

/** Both statuses: the customer-facing order status and the payment status. */
export function StatusBadges({
  orderStatus,
  paymentStatus,
}: {
  orderStatus: OrderStatus;
  paymentStatus: PaymentStatus;
}) {
  return (
    <span className="inline-flex flex-wrap gap-1.5" data-testid="status-badges">
      <Badge tone={ORDER_STATUS_TONES[orderStatus]}>{ORDER_STATUS_LABELS[orderStatus]}</Badge>
      <Badge tone={PAYMENT_STATUS_TONES[paymentStatus]}>
        {PAYMENT_STATUS_LABELS[paymentStatus]}
      </Badge>
    </span>
  );
}
