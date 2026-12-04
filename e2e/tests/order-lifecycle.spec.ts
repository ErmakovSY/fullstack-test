/**
 * Tab 5, section 4, end-to-end scenario on the full stack:
 * an order with a coupon and a delivery country different from the profile → a declined payment
 * → retry and pay on the hosted checkout → the confirmation email in the email-sim inbox →
 * request a refund → the order is refunded.
 */
import { expect, test } from '@playwright/test';
import { addToCart, signIn, waitForPreview } from './app';
import { env, fixtures } from './env';

const DECLINED_CARD = '4000000000000002';
const SUCCESS_CARD = '4242424242424242';

test('order with a coupon to another country: declined, paid, emailed, refunded', async ({
  page,
}) => {
  // --- Order: GB customer delivering to Ireland, with a coupon ----------------------------
  await signIn(page, fixtures.couponsCustomer);
  await page.getByLabel('Delivery country').selectOption('IE');
  await addToCart(page, fixtures.chair);
  await page.getByRole('link', { name: 'Review order' }).click();

  await expect(page.getByRole('heading', { name: 'Cart and review' })).toBeVisible();
  await expect(page.getByLabel('Delivery country')).toHaveValue('IE');
  await waitForPreview(page);
  const chairLine = page.getByRole('listitem', { name: fixtures.chair });
  // Irish VAT for the delivery country, while the currency stays the customer's GBP.
  await expect(chairLine).toContainText('VAT 23%');
  await expect(chairLine).toContainText('£100.00');

  let couponCode: string | undefined;
  for (const code of fixtures.couponCandidates) {
    const radio = page.getByRole('radio', { name: new RegExp(`\\b${code}\\b`) });
    if ((await radio.count()) === 1 && (await radio.isEnabled())) {
      couponCode = code;
      await radio.check();
      break;
    }
  }
  expect(couponCode, 'one of the fixture coupons should be usable').toBeDefined();
  await waitForPreview(page);
  const summary = page.getByRole('complementary', { name: 'Order summary' });
  await expect(summary).toContainText(`Discount (${couponCode})`);
  const total = (await summary.getByTestId('order-total').innerText()).trim();

  await summary.getByRole('button', { name: `Place order · ${total}` }).click();
  const heading = page.getByRole('heading', { name: /^Order FO-\d+$/ });
  await expect(heading).toBeVisible();
  const orderNumber = (await heading.innerText()).replace('Order ', '').trim();
  const orderUrl = page.url();
  await expect(page.getByTestId('status-badges')).toContainText('Awaiting payment');
  await expect(page.getByText('Delivery to Ireland')).toBeVisible();

  // --- Declined payment on the hosted checkout -------------------------------------------
  await page.getByRole('button', { name: 'Declined card' }).click();
  await page.waitForURL(`${env.paymentSimUrl}/checkout/**`);
  await expect(page.getByRole('heading', { name: `Pay order ${orderNumber}` })).toBeVisible();
  await expect(page.locator(`input[name="card"][value="${DECLINED_CARD}"]`)).toBeChecked();
  await page.getByRole('button', { name: /^Pay / }).click();

  await page.waitForURL(new RegExp(`^${orderUrl}\\?.*redirect_status=`));
  const failed = page.getByRole('alert').filter({ hasText: 'Last payment attempt failed' });
  await expect(failed).toContainText('The card was declined.');
  await expect(page.getByTestId('status-badges')).toContainText('Awaiting payment');

  // --- Retry: pay with the success card ----------------------------------------------------
  await page.getByRole('button', { name: `Pay ${total}` }).click();
  await page.waitForURL(`${env.paymentSimUrl}/checkout/**`);
  await page.locator(`input[name="card"][value="${SUCCESS_CARD}"]`).check();
  await page.getByRole('button', { name: /^Pay / }).click();

  await page.waitForURL(new RegExp(`^${orderUrl}\\?.*redirect_status=`));
  const badges = page.getByTestId('status-badges');
  await expect(badges).toContainText('Confirmed');
  await expect(badges).toContainText('Paid');

  // --- Confirmation email in the email-sim inbox -----------------------------------------
  const inbox = `${env.emailSimUrl}/inbox?account=${encodeURIComponent(env.emailAccount)}`;
  const subject = `Order ${orderNumber} confirmed`;
  await expect(async () => {
    await page.goto(inbox);
    await expect(page.getByRole('link', { name: subject })).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 60_000, intervals: [1_000] });
  await expect(page.getByRole('listitem').filter({ hasText: subject }).first()).toContainText(
    `to ${fixtures.couponsCustomer}`,
  );
  await page.getByRole('link', { name: subject }).first().click();
  const body = page.frameLocator('iframe[title="Message body"]').locator('body');
  await expect(body).toContainText(orderNumber);
  await expect(body).toContainText(total);
  await expect(body).toContainText(couponCode!);

  // --- Refund -------------------------------------------------------------------------------
  await page.goto(orderUrl);
  await expect(page.getByTestId('status-badges')).toContainText('Paid');
  await page.getByRole('button', { name: 'Request a full refund' }).click();
  await page.getByRole('button', { name: 'Confirm refund' }).click();
  await expect(page.getByTestId('status-badges')).toContainText(/Refund pending|Refunded/);
  // The worker calls the provider; the refund webhook completes it; the page polls.
  await expect(page.getByTestId('status-badges')).toContainText('Refunded', { timeout: 90_000 });
  await expect(page.getByText(`${total} was refunded`)).toBeVisible();

  await page
    .getByRole('navigation', { name: 'Main', exact: true })
    .getByRole('link', { name: 'Orders' })
    .click();
  const row = page.getByRole('link').filter({ hasText: orderNumber });
  await expect(row).toContainText('Refunded');
});
