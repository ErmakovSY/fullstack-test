import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { newIdempotencyKey, useIdempotencyKey } from './idempotency';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('newIdempotencyKey', () => {
  it('returns distinct UUID v4 values', () => {
    const a = newIdempotencyKey();
    const b = newIdempotencyKey();
    expect(a).toMatch(UUID_V4);
    expect(b).toMatch(UUID_V4);
    expect(a).not.toBe(b);
  });

  it('falls back to getRandomValues outside secure contexts (no randomUUID)', () => {
    const insecure = {
      getRandomValues: <T extends ArrayBufferView | null>(array: T) =>
        globalThis.crypto.getRandomValues(array as Uint8Array) as unknown as T,
    } as unknown as Crypto;
    expect(newIdempotencyKey(insecure)).toMatch(UUID_V4);
  });
});

describe('useIdempotencyKey', () => {
  it('reuses the key for the same request across re-renders and retries', () => {
    const { result, rerender } = renderHook(() => useIdempotencyKey());
    const body = { lines: [{ productId: 'p', quantity: 1 }], expectedTotal: 100 };
    const first = result.current.keyFor(body);
    rerender();
    expect(result.current.keyFor({ ...body })).toBe(first);
  });

  it('uses a new key when the request changes (new expectedTotal after PRICE_CHANGED)', () => {
    const { result } = renderHook(() => useIdempotencyKey());
    const first = result.current.keyFor({ expectedTotal: 100 });
    const second = result.current.keyFor({ expectedTotal: 120 });
    expect(second).not.toBe(first);
    expect(second).toMatch(UUID_V4);
  });

  it('starts a new action after reset', () => {
    const { result } = renderHook(() => useIdempotencyKey());
    const first = result.current.keyFor({ orderId: 'o-1' });
    result.current.reset();
    expect(result.current.keyFor({ orderId: 'o-1' })).not.toBe(first);
  });
});
