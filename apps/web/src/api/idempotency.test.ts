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
  it('keeps one key per action across re-renders until reset', () => {
    const { result, rerender } = renderHook(() => useIdempotencyKey());
    const first = result.current.get();
    rerender();
    expect(result.current.get()).toBe(first);

    result.current.reset();
    const second = result.current.get();
    expect(second).not.toBe(first);
    expect(second).toMatch(UUID_V4);
  });
});
