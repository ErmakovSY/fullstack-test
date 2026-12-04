import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/errors';
import { shouldRetryQuery } from './queryClient';

describe('shouldRetryQuery', () => {
  it('retries network errors and 5xx answers at most twice', () => {
    const network = new ApiError({ status: 0, code: 'NETWORK_ERROR' });
    const unavailable = new ApiError({ status: 503, code: 'SERVICE_UNAVAILABLE' });
    expect(shouldRetryQuery(0, network)).toBe(true);
    expect(shouldRetryQuery(1, unavailable)).toBe(true);
    expect(shouldRetryQuery(2, unavailable)).toBe(false);
  });

  it('never retries 4xx answers', () => {
    expect(shouldRetryQuery(0, new ApiError({ status: 404, code: 'ORDER_NOT_FOUND' }))).toBe(false);
    expect(shouldRetryQuery(0, new ApiError({ status: 429, code: 'RATE_LIMITED' }))).toBe(false);
  });
});
