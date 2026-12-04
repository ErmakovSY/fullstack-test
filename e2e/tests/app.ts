import { expect, type Page } from '@playwright/test';

/** Start screen: check the customer's email and land on the products. */
export async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Products' })).toBeVisible();
}

/** Adds one unit of a product from the catalogue. */
export async function addToCart(page: Page, productName: string): Promise<void> {
  await page.getByRole('button', { name: `Add ${productName} to cart` }).click();
  await expect(
    page.getByRole('spinbutton', { name: `Quantity of ${productName}`, exact: true }),
  ).toHaveValue('1');
}

/** Waits until the review shows an up-to-date preview (no "Updating" spinner). */
export async function waitForPreview(page: Page): Promise<void> {
  const summary = page.getByRole('complementary', { name: 'Order summary' });
  await expect(summary.getByTestId('order-total')).toBeVisible();
  await expect(summary.getByText('Updating')).toHaveCount(0);
  await expect(summary.getByRole('button', { name: /^Place order/ })).toBeEnabled();
}
