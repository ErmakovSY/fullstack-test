import { describe, expect, it } from 'vitest';
import { allocateLargestRemainder } from '../src/allocation.js';
import { DomainInputError, divideRoundHalfUp } from '../src/money.js';
import { prng, randomInt } from './helpers.js';

describe('allocateLargestRemainder', () => {
  it('splits exactly when the shares are whole', () => {
    expect(allocateLargestRemainder(10, [3, 3, 4])).toEqual([3, 3, 4]);
  });

  it('gives leftover units to the largest remainders', () => {
    // 10 × [1,2,4] / 7 = 1.43, 2.86, 5.71 → floors 1,2,5 (8); +1 to .86 and .71
    expect(allocateLargestRemainder(10, [1, 2, 4])).toEqual([1, 3, 6]);
  });

  it('breaks ties by line order, so the result is deterministic', () => {
    expect(allocateLargestRemainder(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocateLargestRemainder(2, [1, 1, 1])).toEqual([1, 1, 0]);
  });

  it('never gives anything to a zero weight', () => {
    expect(allocateLargestRemainder(5, [0, 5, 0])).toEqual([0, 5, 0]);
    expect(allocateLargestRemainder(7, [0, 1, 1])).toEqual([0, 4, 3]);
  });

  it('returns zeros for a zero total, and refuses a total over zero weights', () => {
    expect(allocateLargestRemainder(0, [0, 0])).toEqual([0, 0]);
    expect(() => allocateLargestRemainder(1, [0, 0])).toThrow(DomainInputError);
  });

  it('rejects negative or fractional input', () => {
    expect(() => allocateLargestRemainder(-1, [1])).toThrow(DomainInputError);
    expect(() => allocateLargestRemainder(1.5, [1])).toThrow(DomainInputError);
    expect(() => allocateLargestRemainder(1, [0.5])).toThrow(DomainInputError);
  });

  it('handles amounts whose products overflow a double without losing precision', () => {
    const parts = allocateLargestRemainder(999_999_999, [999_999_999, 1, 999_999_999]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(999_999_999);
    expect(parts[1]).toBe(1); // 999_999_999 × 1 / 1_999_999_999 = 0.5000000 → largest remainder
  });

  it('always sums to the total and stays within one unit of the exact share (500 random cases)', () => {
    const random = prng(42);
    for (let run = 0; run < 500; run += 1) {
      const weights = Array.from({ length: randomInt(random, 1, 8) }, () =>
        randomInt(random, 0, 50_000),
      );
      const weightSum = weights.reduce((a, b) => a + b, 0);
      const total = weightSum === 0 ? 0 : randomInt(random, 0, weightSum);
      const parts = allocateLargestRemainder(total, weights);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
      parts.forEach((part, index) => {
        const exact = weightSum === 0 ? 0 : (total * (weights[index] ?? 0)) / weightSum;
        expect(Math.abs(part - exact)).toBeLessThan(1);
      });
    }
  });
});

describe('divideRoundHalfUp', () => {
  it('rounds halves up and everything else to nearest', () => {
    expect(divideRoundHalfUp(5n, 10n)).toBe(1n);
    expect(divideRoundHalfUp(4n, 10n)).toBe(0n);
    expect(divideRoundHalfUp(15n, 10n)).toBe(2n);
    expect(divideRoundHalfUp(149n, 100n)).toBe(1n);
    expect(divideRoundHalfUp(0n, 7n)).toBe(0n);
  });

  it('refuses negative numerators and non-positive denominators', () => {
    expect(() => divideRoundHalfUp(-1n, 10n)).toThrow(DomainInputError);
    expect(() => divideRoundHalfUp(1n, 0n)).toThrow(DomainInputError);
  });
});
