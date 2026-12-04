// Integer money arithmetic. Amounts are integer minor units held in `number`; intermediate products
// (amount × rate) use BigInt so they can never lose precision, and nothing uses floating point.

export class DomainInputError extends Error {
  override readonly name = 'DomainInputError';
}

/** Throws unless `value` is a safe, non-negative integer (a valid amount in minor units). */
export function assertMinorUnits(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new DomainInputError(`${label} must be a non-negative safe integer, got ${value}`);
  }
}

/** round(numerator / denominator), half-up, for non-negative integers. */
export function divideRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new DomainInputError('denominator must be positive');
  if (numerator < 0n) throw new DomainInputError('numerator must not be negative');
  return (numerator * 2n + denominator) / (denominator * 2n);
}

/** Converts back to number, refusing anything outside the safe-integer range. */
export function toSafeNumber(value: bigint, label: string): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new DomainInputError(`${label} is outside the safe integer range`);
  }
  return Number(value);
}

export function sumMinor(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
