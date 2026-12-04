import { MAX_LINE_QUANTITY } from '@fena/shared';
import { useState } from 'react';

/**
 * − / number / + control. Typing is allowed; the value is committed on blur or Enter and clamped
 * to min–99 (the API limit per line).
 */
export function QuantityStepper({
  value,
  onChange,
  label,
  min = 0,
  max = MAX_LINE_QUANTITY,
  disabled = false,
}: {
  value: number;
  onChange: (value: number) => void;
  /** Product name, used in the accessible labels. */
  label: string;
  min?: number;
  max?: number;
  disabled?: boolean;
}) {
  // Text being typed, tied to the value it started from: a new value from outside wins.
  const [draft, setDraft] = useState<{ base: number; text: string } | null>(null);
  const text = draft && draft.base === value ? draft.text : String(value);

  function commit(raw: string) {
    const parsed = Number.parseInt(raw, 10);
    const next = Number.isNaN(parsed) ? value : Math.min(max, Math.max(min, parsed));
    setDraft(null);
    if (next !== value) onChange(next);
  }

  const button =
    'flex h-10 w-10 items-center justify-center text-lg text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:text-slate-300';
  return (
    <div className="inline-flex items-stretch overflow-hidden rounded-md border border-slate-300 bg-white">
      <button
        type="button"
        className={button}
        aria-label={`Decrease quantity of ${label}`}
        disabled={disabled || value <= min}
        onClick={() => onChange(Math.max(min, value - 1))}
      >
        −
      </button>
      <input
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        aria-label={`Quantity of ${label}`}
        className="w-12 border-x border-slate-300 text-center text-base [appearance:textfield] focus:outline-none sm:text-sm [&::-webkit-inner-spin-button]:appearance-none"
        value={text}
        disabled={disabled}
        onChange={(e) => setDraft({ base: value, text: e.target.value })}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit(e.currentTarget.value);
        }}
      />
      <button
        type="button"
        className={button}
        aria-label={`Increase quantity of ${label}`}
        disabled={disabled || value >= max}
        onClick={() => onChange(Math.min(max, value + 1))}
      >
        +
      </button>
    </div>
  );
}
