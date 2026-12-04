import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { type ReactNode } from 'react';
import { ApiClientProvider } from '../api/ApiClientProvider';
import { type ApiClient } from '../api/client';
import { CartProvider } from '../cart/CartProvider';
import { type CartStore } from '../cart/cartStore';
import { SessionProvider } from '../session/SessionProvider';
import { type SessionStore } from '../session/sessionStore';

export interface AppDependencies {
  apiClient: ApiClient;
  queryClient: QueryClient;
  sessionStore: SessionStore;
  cartStore: CartStore;
}

/** Everything the screens need from context; tests pass their own instances. */
export function AppProviders({ deps, children }: { deps: AppDependencies; children: ReactNode }) {
  return (
    <SessionProvider store={deps.sessionStore}>
      <CartProvider store={deps.cartStore}>
        <ApiClientProvider client={deps.apiClient}>
          <QueryClientProvider client={deps.queryClient}>{children}</QueryClientProvider>
        </ApiClientProvider>
      </CartProvider>
    </SessionProvider>
  );
}
