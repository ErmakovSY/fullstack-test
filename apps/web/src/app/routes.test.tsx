import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { mockDb } from '../mocks/db';
import { SESSION_STORAGE_KEY } from '../session/sessionStore';
import { ALICE, aliceSession, renderApp } from '../test/renderApp';

describe('routing and the start screen', () => {
  it('shows the start screen without navigation when no customer is selected', () => {
    renderApp({ path: '/' });
    expect(screen.getByRole('heading', { name: 'Welcome' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();
  });

  it('redirects customer routes to the start screen, checks the email, then goes back', async () => {
    const { router, user } = renderApp({ path: '/orders' });
    expect(screen.getByRole('heading', { name: 'Welcome' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');

    await user.type(screen.getByLabelText('Email address'), ALICE);
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    expect(await screen.findByRole('heading', { name: 'Your orders' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/orders');
    // The email and lookup result live in session storage only, never in the URL.
    const stored = JSON.parse(window.sessionStorage.getItem(SESSION_STORAGE_KEY) ?? '{}') as {
      email?: string;
      customer?: { customer: { orderCurrency: string } };
    };
    expect(stored.email).toBe(ALICE);
    expect(stored.customer?.customer.orderCurrency).toBe('GBP');
    expect(router.state.location.search).toBe('');
    expect(router.state.location.pathname).not.toContain('@');
  });

  it('rejects an unknown email (exact match, letter case matters) and stays on the start screen', async () => {
    const { router, user } = renderApp({ path: '/' });
    await user.type(screen.getByLabelText('Email address'), ALICE.toUpperCase());
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/no customer has this email/i);
    expect(router.state.location.pathname).toBe('/');
    expect(window.sessionStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it('validates the email format before calling the API', async () => {
    const { user } = renderApp({ path: '/' });
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Please enter your email address.');
    await user.type(screen.getByLabelText('Email address'), 'not-an-email');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/valid email/i);
  });

  it('goes to products after the start screen by default', async () => {
    const { user } = renderApp({ path: '/' });
    await user.type(screen.getByLabelText('Email address'), ALICE);
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('heading', { name: 'Products' })).toBeInTheDocument();
  });

  it('sends a session without a lookup result back to the start screen', () => {
    renderApp({ path: '/orders', session: { email: ALICE, customer: null } });
    expect(screen.getByRole('heading', { name: 'Welcome' })).toBeInTheDocument();
  });

  it.each([
    ['/products', 'Products'],
    ['/cart', 'Cart and review'],
    ['/orders', 'Your orders'],
  ])('renders %s for a customer with the navigation', (path, heading) => {
    renderApp({ path, session: aliceSession() });
    expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Main mobile' });
    for (const label of ['Products', 'Cart', 'Orders']) {
      expect(within(nav).getByRole('link', { name: new RegExp(`^${label}`) })).toBeInTheDocument();
    }
  });

  it('passes the order id from the URL to the detail screen', async () => {
    const order = mockDb.seedOrder(ALICE);
    renderApp({ path: `/orders/${order.id}`, session: aliceSession() });
    expect(
      await screen.findByRole('heading', { name: `Order ${order.orderNumber}` }),
    ).toBeInTheDocument();
  });

  it('navigates between sections with the tab bar', async () => {
    const { user, router } = renderApp({ path: '/products', session: aliceSession() });
    const nav = screen.getByRole('navigation', { name: 'Main mobile' });
    await user.click(within(nav).getByRole('link', { name: 'Orders' }));
    expect(screen.getByRole('heading', { name: 'Your orders' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/orders');
  });

  it('switching customer clears the session and the cart and returns to the start screen', async () => {
    const { user, router, sessionStore, cartStore } = renderApp({
      path: '/orders',
      session: aliceSession(),
      cart: { lines: [{ productId: 'prod-desk', quantity: 2 }] },
    });
    expect(screen.getByTestId('session-email')).toHaveTextContent(ALICE);
    await user.click(screen.getByRole('button', { name: 'Switch customer' }));
    expect(await screen.findByRole('heading', { name: 'Welcome' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
    expect(sessionStore.getSnapshot()).toBeNull();
    expect(cartStore.getSnapshot().lines).toEqual([]);
    expect(window.sessionStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it('shows a not-found page for unknown paths', () => {
    renderApp({ path: '/nope' });
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
  });
});
