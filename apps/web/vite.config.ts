import { defaultClientConditions, defineConfig } from 'vite';

// Placeholder Vite config from the DevOps scaffold. The frontend builder adds React, Tailwind, etc.
// "@fena/source" makes workspace packages (e.g. @fena/shared) resolve to their TypeScript sources.
export default defineConfig({
  resolve: {
    conditions: ['@fena/source', ...defaultClientConditions],
  },
  server: {
    port: Number(process.env.WEB_PORT ?? 5173),
    strictPort: true,
  },
  preview: {
    port: Number(process.env.WEB_PORT ?? 5173),
  },
});
