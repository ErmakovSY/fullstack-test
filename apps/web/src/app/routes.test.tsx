import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SESSION_STORAGE_KEY } from '../session/sessionStore';
import { renderApp } from '../test/renderApp';

const session = { email: 'Ada@Example.com', customer: null };

describe('routing', () => {
  it('shows the start screen without navigation when no customer is selected', () => {
    renderApp({ path: '/' });
    expect(screen.getByRole('heading', { name: 'Welcome' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();
  });

  it('redirects customer routes to the start screen, then back after the email is entered', async () => {
    const { router, user } = renderApp({ path: '/orders' });
    expect(screen.getByRole('heading', { name: 'Welcome' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');

    await user.type(screen.getByLabelText('Email address'), 'Ada@Example.com');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    expect(await screen.findByRole('heading', { name: 'Your orders' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/orders');
    // The email lives in session storage only, exactly as typed, never in the URL.
    expect(JSON.parse(window.sessionStorage.getItem(SESSION_STORAGE_KEY) ?? '{}')).toMatchObject({
      email: 'Ada@Example.com',
    });
    expect(router.state.location.search).toBe('');
    expect(router.state.location.pathname).not.toContain('@');
  });

  it('asks for an email when the form is submitted empty', async () => {
    const { user } = renderApp({ path: '/' });
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Please enter your email address.');
  });

  it('goes to products after the start screen by default', async () => {
    const { user } = renderApp({ path: '/' });
    await user.type(screen.getByLabelText('Email address'), 'ada@example.com');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('heading', { name: 'Products' })).toBeInTheDocument();
  });

  it.each([
    ['/products', 'Products'],
    ['/cart', 'Cart and review'],
    ['/orders', 'Your orders'],
    ['/orders/abc-123', 'Order details'],
  ])('renders %s for a customer with the navigation', (path, heading) => {
    renderApp({ path, session });
    expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Main mobile' });
    for (const label of ['Products', 'Cart', 'Orders']) {
      expect(within(nav).getByRole('link', { name: label })).toBeInTheDocument();
    }
  });

  it('passes the order id from the URL to the detail screen', () => {
    renderApp({ path: '/orders/abc-123', session });
    expect(screen.getByTestId('order-id')).toHaveTextContent('abc-123');
  });

  it('navigates between sections with the tab bar', async () => {
    const { user, router } = renderApp({ path: '/products', session });
    const nav = screen.getByRole('navigation', { name: 'Main mobile' });
    await user.click(within(nav).getByRole('link', { name: 'Orders' }));
    expect(screen.getByRole('heading', { name: 'Your orders' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/orders');
  });

  it('switching customer clears the session and returns to the start screen', async () => {
    const { user, router, sessionStore } = renderApp({ path: '/orders', session });
    expect(screen.getByTestId('session-email')).toHaveTextContent('Ada@Example.com');
    await user.click(screen.getByRole('button', { name: 'Switch customer' }));
    expect(await screen.findByRole('heading', { name: 'Welcome' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
    expect(sessionStore.getSnapshot()).toBeNull();
    expect(window.sessionStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it('shows a not-found page for unknown paths', () => {
    renderApp({ path: '/nope' });
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
  });
});
