import { exampleCustomerLookup } from '@fena/shared';
import { QueryClient } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { createApiClient, type ApiClient } from '../api/client';
import { AppProviders } from '../app/AppProviders';
import { appRoutes as routes } from '../app/routes';
import { createCartStore, type Cart } from '../cart/cartStore';
import { mockDb } from '../mocks/db';
import { createSessionStore, type Session } from '../session/sessionStore';

/** Base URL for tests: absolute, because Node's fetch has no document base URL. */
export const TEST_API_BASE_URL = 'http://localhost/api/v1';

export const ALICE = exampleCustomerLookup.customer.email;

/** Alice's session with her lookup result as the mock backend returns it. */
export function aliceSession(): Session {
  return { email: ALICE, customer: mockDb.lookupCustomer(ALICE) };
}

export interface RenderAppOptions {
  path?: string;
  session?: Session;
  cart?: Partial<Cart>;
  apiClient?: ApiClient;
}

/** Renders the full route table in a memory router with fresh providers and the MSW mocks. */
export function renderApp({ path = '/', session, cart, apiClient }: RenderAppOptions = {}) {
  const sessionStore = createSessionStore(window.sessionStorage);
  if (session) sessionStore.setSession(session);
  const cartStore = createCartStore(window.sessionStorage);
  if (cart?.deliveryCountry !== undefined) cartStore.setDeliveryCountry(cart.deliveryCountry);
  if (cart?.couponCode !== undefined) cartStore.setCouponCode(cart.couponCode);
  for (const line of cart?.lines ?? []) cartStore.setQuantity(line.productId, line.quantity);

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const client =
    apiClient ??
    createApiClient({
      baseUrl: TEST_API_BASE_URL,
      getCustomerEmail: () => sessionStore.getSnapshot()?.email ?? null,
    });
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const user = userEvent.setup();
  const utils = render(
    <AppProviders deps={{ apiClient: client, queryClient, sessionStore, cartStore }}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return { ...utils, router, sessionStore, cartStore, queryClient, user };
}
