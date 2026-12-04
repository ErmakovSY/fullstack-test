import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterAll, afterEach, beforeAll } from 'vitest';
import { mockDb } from '../mocks/db';
import { server } from './server';

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));

// Vitest globals are off, so Testing Library cannot register its own cleanup.
afterEach(() => {
  cleanup();
  server.resetHandlers();
  mockDb.reset();
  window.sessionStorage.clear();
});

afterAll(() => server.close());
