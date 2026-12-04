/** Same-origin default. In development Vite proxies /api to the API on port 3000. */
export const DEFAULT_API_BASE_URL = '/api/v1';

/**
 * Normalises the configured API base URL (VITE_API_URL): blank means the same-origin default,
 * and a trailing slash is dropped so paths can always start with "/".
 */
export function resolveApiBaseUrl(raw: string | undefined): string {
  const value = raw?.trim();
  if (!value) return DEFAULT_API_BASE_URL;
  return value.replace(/\/+$/, '');
}

export const apiBaseUrl = resolveApiBaseUrl(import.meta.env.VITE_API_URL);
