import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { msw } from 'msw/vite';
import { defaultClientConditions, defineConfig } from 'vite';

// The API client calls VITE_API_URL when it is set (the Docker image bakes it in at build time),
// otherwise the same-origin path /api/v1. In development that path is proxied to the API on the
// host, so the browser needs no CORS. API_PROXY_TARGET overrides the proxy target.
const apiPort = process.env.API_PORT ?? '3000';
const apiProxyTarget = process.env.API_PROXY_TARGET ?? `http://localhost:${apiPort}`;
const webPort = Number(process.env.WEB_PORT ?? 5173);

export default defineConfig({
  // msw() serves the Mock Service Worker script in development (VITE_API_MOCKS=true, main.tsx).
  plugins: [react(), tailwindcss(), msw()],
  // Read VITE_* variables from the repository root .env, shared with the other apps.
  envDir: '../..',
  resolve: {
    // "@fena/source" makes workspace packages (e.g. @fena/shared) resolve to their TS sources.
    conditions: ['@fena/source', ...defaultClientConditions],
  },
  server: {
    port: webPort,
    strictPort: true,
    proxy: {
      '/api': { target: apiProxyTarget, changeOrigin: true },
    },
  },
  preview: {
    port: webPort,
    proxy: {
      '/api': { target: apiProxyTarget, changeOrigin: true },
    },
  },
});
