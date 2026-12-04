import { QueryClient } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { createApiClient, type ApiClient } from '../api/client';
import { AppProviders } from '../app/AppProviders';
import { appRoutes } from '../app/routes';
import { createSessionStore, type Session } from '../session/sessionStore';

export interface RenderAppOptions {
  path?: string;
  session?: Session;
  apiClient?: ApiClient;
}

/** Renders the full route table in a memory router with fresh providers. */
export function renderApp({ path = '/', session, apiClient }: RenderAppOptions = {}) {
  const sessionStore = createSessionStore(window.sessionStorage);
  if (session) sessionStore.setSession(session);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const client =
    apiClient ??
    createApiClient({
      baseUrl: '/api/v1',
      getCustomerEmail: () => sessionStore.getSnapshot()?.email ?? null,
      fetch: () => Promise.reject(new Error('No API in component tests')),
    });
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  const user = userEvent.setup();
  const utils = render(
    <AppProviders deps={{ apiClient: client, queryClient, sessionStore }}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return { ...utils, router, sessionStore, queryClient, user };
}
