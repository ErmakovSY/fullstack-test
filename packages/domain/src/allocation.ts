// Largest-remainder (Hamilton) allocation: splits an integer total across weights so the parts are
// proportional and add up exactly to the total.
import { DomainInputError, assertMinorUnits, toSafeNumber } from './money.js';

/**
 * Allocates `total` minor units in proportion to `weights`.
 *
 * Each part starts at floor(total × weight / sum). The units still missing go one each to the
 * parts with the largest remainders; ties go to the earlier index, so the result is
 * deterministic. A zero weight always gets 0. The parts always sum to `total`.
 */
export function allocateLargestRemainder(total: number, weights: readonly number[]): number[] {
  assertMinorUnits(total, 'total');
  weights.forEach((weight, index) => assertMinorUnits(weight, `weights[${index}]`));
  const weightSum = weights.reduce((sum, weight) => sum + BigInt(weight), 0n);
  if (total === 0) return weights.map(() => 0);
  if (weightSum === 0n) {
    throw new DomainInputError('cannot allocate a non-zero total over zero weights');
  }

  const bigTotal = BigInt(total);
  const parts = weights.map((weight) => {
    const scaled = bigTotal * BigInt(weight);
    return { floor: scaled / weightSum, remainder: scaled % weightSum };
  });
  let missing = bigTotal - parts.reduce((sum, part) => sum + part.floor, 0n);

  const order = parts
    .map((part, index) => ({ index, remainder: part.remainder }))
    .filter(({ index }) => weights[index] !== 0)
    .sort((a, b) =>
      a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
    );
  const result = parts.map((part) => part.floor);
  for (const { index } of order) {
    if (missing === 0n) break;
    result[index] = (result[index] ?? 0n) + 1n;
    missing -= 1n;
  }
  return result.map((value, index) => toSafeNumber(value, `part ${index}`));
}
