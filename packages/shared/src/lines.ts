// Order line requests: repeated lines for the same product are merged, and the merged quantity
// must still be within 1 to 99 (tab 2, section 7).
import { MAX_LINE_QUANTITY } from './primitives.js';

export interface LineRequest {
  productId: string;
  quantity: number;
}

/** Merges lines with the same product id, keeping the order in which products first appear. */
export function mergeOrderLines<T extends LineRequest>(lines: readonly T[]): LineRequest[] {
  const merged = new Map<string, number>();
  for (const line of lines) {
    merged.set(line.productId, (merged.get(line.productId) ?? 0) + line.quantity);
  }
  return [...merged].map(([productId, quantity]) => ({ productId, quantity }));
}

/** Product ids whose merged quantity is above the per-line maximum. */
export function overQuantityProducts(lines: readonly LineRequest[]): string[] {
  return mergeOrderLines(lines)
    .filter((line) => line.quantity > MAX_LINE_QUANTITY)
    .map((line) => line.productId);
}
