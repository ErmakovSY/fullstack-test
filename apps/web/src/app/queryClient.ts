import { QueryClient } from '@tanstack/react-query';
import { isApiError } from '../api/errors';

/**
 * Queries retry network errors, timeouts and 5xx answers twice; a 4xx answer (unknown customer,
 * someone else's order, validation) will not change on retry. Mutations never retry on their own:
 * create, pay and refund are retried by the customer, with the same idempotency key.
 */
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (failureCount >= 2) return false;
  if (isApiError(error) && error.isClientError) return false;
  return true;
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: shouldRetryQuery,
        staleTime: 10_000,
        refetchOnWindowFocus: true,
      },
      mutations: { retry: false },
    },
  });
}
