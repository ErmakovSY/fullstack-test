/// <reference types="vite/client" />
/// <reference types="msw/vite/client" />

interface ImportMetaEnv {
  /** API base URL including /api/v1. Unset: same-origin /api/v1 (proxied by Vite in dev). */
  readonly VITE_API_URL?: string;
  /** "true" in development: answer API calls from the MSW mocks in src/mocks. */
  readonly VITE_API_MOCKS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
