// Production build of the web app: `pnpm --filter @fena/web build`.
//
// The shared root .env sets NODE_ENV=development for the Node apps, and Vite applies a NODE_ENV
// from .env to `vite build`, which would bundle React's development builds (about 50% larger and
// slower). Setting it here, before Vite starts, keeps every build a production build on every OS.
import { build } from 'vite';

process.env.NODE_ENV = 'production';
await build();
