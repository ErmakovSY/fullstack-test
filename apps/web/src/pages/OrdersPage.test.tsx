import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { mockDb } from '../mocks/db';
import { ALICE, aliceSession, renderApp } from '../test/renderApp';

describe('OrdersPage', () => {
  it('shows an empty state', async () => {
    renderApp({ path: '/orders', session: aliceSession() });
    expect(await screen.findByText('You have no orders yet.')).toBeInTheDocument();
  });

  it('lists orders with both status badges and pages with "Load more"', async () => {
    for (let i = 0; i < 12; i += 1) mockDb.seedOrder(ALICE);
    mockDb.seedOrder(ALICE, { paymentStatus: 'paid', paidAt: new Date().toISOString() });
    mockDb.seedOrder('Sean.Murphy@example.ie');

    const { user } = renderApp({ path: '/orders', session: aliceSession() });
    const list = await screen.findByRole('list', { name: 'Orders' });
    expect(within(list).getAllByRole('link')).toHaveLength(10);
    // Newest first: the paid order was created last.
    const first = within(list).getAllByRole('link')[0]!;
    expect(first).toHaveTextContent('Confirmed');
    expect(first).toHaveTextContent('Paid');
    expect(first).toHaveTextContent('£120.00');

    await user.click(screen.getByRole('button', { name: 'Load more orders' }));
    expect(await within(list).findAllByRole('link')).toHaveLength(13);
    expect(screen.queryByRole('button', { name: 'Load more orders' })).not.toBeInTheDocument();
  });
});
