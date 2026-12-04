import { useMemo, useRef } from 'react';

/**
 * A random UUID v4 for the Idempotency-Key header.
 *
 * crypto.randomUUID only exists in secure contexts (https or localhost), so opening the dev
 * server from a phone on the LAN (http://192.168.x.x) falls back to getRandomValues.
 */
export function newIdempotencyKey(cryptoImpl: Crypto | undefined = globalThis.crypto): string {
  if (typeof cryptoImpl?.randomUUID === 'function') return cryptoImpl.randomUUID();
  const bytes = new Uint8Array(16);
  if (cryptoImpl && typeof cryptoImpl.getRandomValues === 'function') {
    cryptoImpl.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40; // version 4
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80; // RFC 4122 variant
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export interface IdempotencyKeyHandle {
  /**
   * The key for this request: the same while the request (body, path) stays the same, a new one
   * as soon as it changes. A double click or a retry after a network error therefore reuses the
   * key, while a changed body (a new expectedTotal after PRICE_CHANGED) never reuses it, which
   * the API would reject as IDEMPOTENCY_KEY_REUSED.
   */
  keyFor(request: unknown): string;
  /** Forget the key after success, so the next action (e.g. paying again later) is new. */
  reset(): void;
}

/** One idempotency key per customer action (create order, pay, refund). */
export function useIdempotencyKey(): IdempotencyKeyHandle {
  const current = useRef<{ fingerprint: string; key: string } | null>(null);
  return useMemo(
    () => ({
      keyFor: (request: unknown) => {
        const fingerprint = JSON.stringify(request) ?? '';
        if (current.current?.fingerprint !== fingerprint) {
          current.current = { fingerprint, key: newIdempotencyKey() };
        }
        return current.current.key;
      },
      reset: () => {
        current.current = null;
      },
    }),
    [],
  );
}
