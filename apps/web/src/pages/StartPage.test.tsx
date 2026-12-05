import { type CustomerLookupResponse } from '@fena/shared';
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { mockDb } from '../mocks/db';
import { server } from '../test/server';
import { ALICE, renderApp } from '../test/renderApp';

/** Answers the lookup with Alice's real lookup result, changed by `edit`. */
function lookupAnswers(edit: (body: CustomerLookupResponse) => unknown) {
  server.use(
    http.post('*/api/v1/customers/lookup', () =>
      HttpResponse.json(edit(structuredClone(mockDb.lookupCustomer(ALICE))) as object),
    ),
  );
}

async function signIn() {
  const app = renderApp({ path: '/' });
  await app.user.type(screen.getByLabelText('Email address'), ALICE);
  await app.user.click(screen.getByRole('button', { name: 'Continue' }));
  return app;
}

describe('StartPage', () => {
  it('signs in and opens the products', async () => {
    const { router, sessionStore } = await signIn();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/products'));
    expect(sessionStore.getSnapshot()?.email).toBe(ALICE);
  });

  it('shows a visible error with a reload button when the answer does not match the contract', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    lookupAnswers((body) => ({ ...body, customer: { name: 'No id or currency' } }));
    const { router, sessionStore } = await signIn();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Something went wrong. Please reload the page: a new version of the app may be available.',
    );
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
    expect(sessionStore.getSnapshot()).toBeNull();
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('signs in when a coupon has a reason code newer than this app', async () => {
    lookupAnswers((body) => {
      body.coupons.forEach((c) => Object.assign(c, { unavailableReason: 'SOME_FUTURE_REASON' }));
      return body;
    });
    const { router, sessionStore } = await signIn();

    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/products'));
    const coupons = sessionStore.getSnapshot()?.customer?.coupons ?? [];
    expect(coupons.length).toBeGreaterThan(0);
    expect(coupons.every((c) => c.unavailableReason === 'UNKNOWN')).toBe(true);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
