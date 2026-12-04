import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { createApiClient } from './api/client';
import { AppProviders, type AppDependencies } from './app/AppProviders';
import { createQueryClient } from './app/queryClient';
import { appRoutes } from './app/routes';
import { apiBaseUrl } from './config';
import { createSessionStore } from './session/sessionStore';
import './index.css';

const sessionStore = createSessionStore();
const deps: AppDependencies = {
  sessionStore,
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
