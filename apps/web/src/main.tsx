import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { createApiClient } from './api/client';
import { AppProviders, type AppDependencies } from './app/AppProviders';
import { createQueryClient } from './app/queryClient';
import { appRoutes } from './app/routes';
import { createCartStore } from './cart/cartStore';
import { apiBaseUrl } from './config';
import { createSessionStore } from './session/sessionStore';
import './index.css';

/**
 * Development on mocks: `VITE_API_MOCKS=true pnpm --filter @fena/web dev` answers every API call
 * from the Mock Service Worker handlers in src/mocks (built from the @fena/shared contract).
 * The guard on import.meta.env.DEV keeps MSW and the mocks out of production builds.
 */
async function enableMocks(): Promise<void> {
  if (import.meta.env.DEV && import.meta.env.VITE_API_MOCKS === 'true') {
    const { network } = await import('virtual:msw');
    const { handlers } = await import('./mocks/handlers');
    const { mockDb } = await import('./mocks/db');
    mockDb.persistTo(window.sessionStorage);
    network.configure({ handlers });
    await network.enable();
    console.info('[mocks] API answered by Mock Service Worker');
  }
}

function render(): void {
  const sessionStore = createSessionStore();
  const deps: AppDependencies = {
    sessionStore,
    cartStore: createCartStore(),
    queryClient: createQueryClient(),
    apiClient: createApiClient({
      baseUrl: apiBaseUrl,
      getCustomerEmail: () => sessionStore.getSnapshot()?.email ?? null,
    }),
  };
  const router = createBrowserRouter(appRoutes);

  const container = document.getElementById('root');
  if (!container) throw new Error('Missing #root element');

  createRoot(container).render(
    <StrictMode>
      <AppProviders deps={deps}>
        <RouterProvider router={router} />
      </AppProviders>
    </StrictMode>,
  );
}

void enableMocks().finally(render);
