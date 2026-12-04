/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** API base URL including /api/v1. Unset: same-origin /api/v1 (proxied by Vite in dev). */
  readonly VITE_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
