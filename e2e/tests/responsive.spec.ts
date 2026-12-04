/**
 * Responsive check: every main screen at phone, tablet and desktop widths. Fails when a page
 * scrolls sideways or the navigation for that width is missing; full-page screenshots are attached
 * to the HTML report (e2e/playwright-report) for a visual check.
 */
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { addToCart, signIn, waitForPreview } from './app';
import { fixtures } from './env';

const VIEWPORTS = [
  { name: 'phone', width: 375, height: 812 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1280, height: 900 },
] as const;

async function checkLayout(page: Page, testInfo: TestInfo, screen: string, wide: boolean) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${screen} must not scroll sideways`).toBeLessThanOrEqual(0);
  // Bottom tab bar below md (768 px), header navigation from md up.
  const tabs = page.getByRole('navigation', { name: 'Main mobile', exact: true });
  const header = page.getByRole('navigation', { name: 'Main', exact: true });
  if (screen !== 'start') {
    await expect(wide ? header : tabs).toBeVisible();
    await expect(wide ? tabs : header).toBeHidden();
  }
  await testInfo.attach(`${screen}.png`, {
    body: await page.screenshot({ fullPage: true }),
    contentType: 'image/png',
  });
}

for (const viewport of VIEWPORTS) {
  test(`screens fit at ${viewport.name} width (${viewport.width}px)`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const wide = viewport.width >= 768;

    await page.goto('/');
    await checkLayout(page, testInfo, 'start', wide);

    await signIn(page, fixtures.basicCustomer);
    await checkLayout(page, testInfo, 'products', wide);

    await addToCart(page, fixtures.mug);
    await page.getByRole('link', { name: 'Review order' }).click();
    await waitForPreview(page);
    await checkLayout(page, testInfo, 'cart', wide);

    // An order to look at; it is never paid and expires on its own.
    await page.getByRole('button', { name: /^Place order/ }).click();
    await expect(page.getByRole('heading', { name: /^Order FO-\d+$/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Pay / })).toBeVisible();
    await checkLayout(page, testInfo, 'order', wide);

    await page.goto('/orders');
    await expect(page.getByRole('list', { name: 'Orders' })).toBeVisible();
    await checkLayout(page, testInfo, 'orders', wide);
  });
}
