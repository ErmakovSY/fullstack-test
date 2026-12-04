import { describe, expect, it } from 'vitest';
import { computeSignature, verifyWebhookSignature } from '../src/providers/webhook-signature.js';
import { ProviderError, classifyStatus } from '../src/providers/payment-provider.js';

const secret = 'whsec_test';
const payload = '{"id":"evt_1","type":"payment_intent.succeeded"}';
const now = 1_800_000_000;
const header = (t: number, body = payload, key = secret) =>
  `t=${t},v1=${computeSignature(key, t, body)}`;

describe('verifyWebhookSignature', () => {
  it('accepts a valid signature within the tolerance', () => {
    expect(
      verifyWebhookSignature({ payload, header: header(now), secret, nowSeconds: now }),
    ).toEqual({
      ok: true,
      timestamp: now,
    });
    expect(
      verifyWebhookSignature({ payload, header: header(now - 299), secret, nowSeconds: now }).ok,
    ).toBe(true);
  });

  it('accepts when any of several v1 signatures matches (secret rotation)', () => {
    const value = `t=${now},v1=${'0'.repeat(64)},v1=${computeSignature(secret, now, payload)}`;
    expect(verifyWebhookSignature({ payload, header: value, secret, nowSeconds: now }).ok).toBe(
      true,
    );
  });

  it.each([
    ['missing', undefined],
    ['malformed', 'garbage'],
    ['malformed', `t=abc,v1=${'a'.repeat(64)}`],
    ['timestamp_out_of_tolerance', header(now - 301)],
    ['timestamp_out_of_tolerance', header(now + 301)],
    ['mismatch', header(now, payload, 'whsec_other')],
    ['mismatch', header(now, `${payload} `)],
    ['mismatch', `t=${now},v1=abcd`],
  ])('rejects: %s', (reason, value) => {
    expect(verifyWebhookSignature({ payload, header: value, secret, nowSeconds: now })).toEqual({
      ok: false,
      reason,
    });
  });
});

describe('provider error classification', () => {
  it('treats 429 and 5xx as transient, other 4xx as permanent', () => {
    expect([429, 500, 502, 503].map(classifyStatus)).toEqual([
      'transient',
      'transient',
      'transient',
      'transient',
    ]);
    expect([400, 401, 404, 409, 422].map(classifyStatus)).toEqual([
      'permanent',
      'permanent',
      'permanent',
      'permanent',
      'permanent',
    ]);
    expect(new ProviderError('transient', 'x', 503).kind).toBe('transient');
  });
});
