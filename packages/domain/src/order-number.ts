// Short order reference for the UI and the email, from a database sequence value.
import { DomainInputError } from './money.js';

export const ORDER_NUMBER_PREFIX = 'FO-';

/** formatOrderNumber(100042) → "FO-100042"; at least 6 digits. */
export function formatOrderNumber(sequenceValue: number): string {
  if (!Number.isSafeInteger(sequenceValue) || sequenceValue < 1) {
    throw new DomainInputError(
      `order sequence value must be a positive integer, got ${sequenceValue}`,
    );
  }
  return `${ORDER_NUMBER_PREFIX}${String(sequenceValue).padStart(6, '0')}`;
}
