import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { aliceSession, renderApp } from '../test/renderApp';

describe('ProductsPage', () => {
  it('shows the net price and the VAT-inclusive estimate in the customer currency', async () => {
    renderApp({ path: '/products', session: aliceSession() });
    const desk = await screen.findByRole('article', { name: 'Oak desk' });
    expect(within(desk).getByText(/£100\.00/)).toBeInTheDocument();
    expect(within(desk).getByText(/≈ £120\.00 incl\. VAT \(20%\)/)).toBeInTheDocument();
    expect(within(desk).getByText('In stock')).toBeInTheDocument();
  });

  it('recalculates the estimate for the other delivery country', async () => {
    const { user } = renderApp({ path: '/products', session: aliceSession() });
    await screen.findByRole('article', { name: 'Oak desk' });
    await user.selectOptions(screen.getByLabelText('Delivery country'), 'IE');
    const desk = await screen.findByRole('article', { name: 'Oak desk' });
    expect(await within(desk).findByText(/£123\.00 incl\. VAT \(23%\)/)).toBeInTheDocument();
  });

  it('marks products that cannot be bought and offers no quantity control for them', async () => {
    renderApp({ path: '/products', session: aliceSession() });
    const lamp = await screen.findByRole('article', { name: 'Lamp (IE only)' });
    expect(within(lamp).getByText('Not sold in GBP')).toBeInTheDocument();
    expect(within(lamp).queryByRole('button')).not.toBeInTheDocument();

    const monitor = screen.getByRole('article', { name: '27" monitor' });
    expect(within(monitor).getAllByText('Out of stock')).toHaveLength(2);
    expect(within(monitor).queryByRole('button')).not.toBeInTheDocument();

    const chair = screen.getByRole('article', { name: 'Desk chair' });
    expect(within(chair).getByText('Available on backorder')).toBeInTheDocument();
    expect(within(chair).getByRole('button', { name: 'Add Desk chair to cart' })).toBeEnabled();
  });

  it('adds to the cart and caps the quantity at 99', async () => {
    const { user, cartStore } = renderApp({ path: '/products', session: aliceSession() });
    await user.click(await screen.findByRole('button', { name: 'Add Oak desk to cart' }));
    expect(cartStore.getSnapshot().lines).toEqual([{ productId: 'prod-desk', quantity: 1 }]);

    const input = screen.getByLabelText('Quantity of Oak desk');
    await user.clear(input);
    await user.type(input, '150{Enter}');
    expect(cartStore.getSnapshot().lines[0]?.quantity).toBe(99);
    expect(screen.getByRole('button', { name: 'Increase quantity of Oak desk' })).toBeDisabled();
    expect(screen.getByTestId('cart-bar')).toHaveTextContent('99 items in your cart');

    await user.click(screen.getByRole('button', { name: 'Decrease quantity of Oak desk' }));
    expect(cartStore.getSnapshot().lines[0]?.quantity).toBe(98);
  });
});
