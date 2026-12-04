// Hosted checkout HTML. Plain server-rendered pages, mobile-friendly, no scripts needed.
import { type Intent } from './store.js';
import { TEST_CARDS, type TestCard } from './simulator.js';

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function money(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-GB', {
      style: 'currency',
      currency: currency.toUpperCase(),
    }).format(amount / 100);
  } catch {
    return `${(amount / 100).toFixed(2)} ${currency.toUpperCase()}`;
  }
}

function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} · payment-sim</title>
<style>
:root{color-scheme:light dark;--bg:#f6f7f9;--card:#fff;--fg:#1d2330;--muted:#5d6676;--accent:#3a5bd9;--err:#b42318;--ok:#067647;--line:#d9dde4}
@media (prefers-color-scheme:dark){:root{--bg:#12151b;--card:#1b2029;--fg:#e8ebf1;--muted:#a1a9b8;--accent:#8aa2ff;--err:#ff8a80;--ok:#6ee7a8;--line:#2c3340}}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif}
main{max-width:440px;margin:0 auto;padding:24px 16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:20px}
h1{font-size:1.25rem;margin:0 0 4px}.muted{color:var(--muted);font-size:.9rem}
.amount{font-size:2rem;font-weight:700;margin:12px 0}
label.opt{display:flex;gap:10px;align-items:flex-start;padding:10px;border:1px solid var(--line);border-radius:8px;margin:8px 0;cursor:pointer}
code{font-size:.85rem}button{width:100%;padding:12px;border:0;border-radius:8px;background:var(--accent);color:#fff;font-size:1rem;margin-top:12px;cursor:pointer}
button.secondary{background:transparent;color:var(--accent);border:1px solid var(--accent)}
.err{color:var(--err)}.ok{color:var(--ok)}a{color:var(--accent)}
</style></head><body><main><p class="muted">payment-sim · simulated hosted checkout</p><div class="card">${body}</div></main></body></html>`;
}

function header(intent: Intent): string {
  const expires = new Date(intent.expiresAt).toISOString().replace('T', ' ').slice(0, 19);
  return `<h1>Pay order ${escape(intent.metadata.order_number ?? intent.metadata.order_id ?? '')}</h1>
<div class="amount">${escape(money(intent.amount, intent.currency))}</div>
<p class="muted">Checkout ${escape(intent.id)} · expires ${expires} UTC</p>`;
}

export function checkoutPage(
  intent: Intent,
  preselect: TestCard | null,
  now: number,
  error?: string,
): string {
  if (intent.status !== 'requires_payment_method' || now >= intent.expiresAt) {
    return resultPage(intent, now);
  }
  const options = (Object.entries(TEST_CARDS) as [TestCard, (typeof TEST_CARDS)[TestCard]][])
    .map(
      ([name, card]) =>
        `<label class="opt"><input type="radio" name="card" value="${card.number}"${
          name === (preselect ?? 'success') ? ' checked' : ''
        }><span>${escape(card.label)}<br><code>${card.number.replace(/(\d{4})/g, '$1 ').trim()}</code></span></label>`,
    )
    .join('');
  return layout(
    'Checkout',
    `${header(intent)}${error ? `<p class="err">${escape(error)}</p>` : ''}
<form method="post" action="/checkout/${escape(intent.id)}/pay">${options}<button type="submit">Pay ${escape(
      money(intent.amount, intent.currency),
    )}</button></form>`,
  );
}

export function threeDSecurePage(intent: Intent): string {
  return layout(
    '3-D Secure',
    `${header(intent)}<p>Your bank asks you to confirm this payment.</p>
<form method="post" action="/checkout/${escape(intent.id)}/3ds"><input type="hidden" name="result" value="pass"><button type="submit">Complete authentication</button></form>
<form method="post" action="/checkout/${escape(intent.id)}/3ds"><input type="hidden" name="result" value="fail"><button class="secondary" type="submit">Fail authentication</button></form>`,
  );
}

export function resultPage(intent: Intent, now: number): string {
  const back = intent.returnUrl
    ? `<p><a href="${escape(returnLink(intent))}">Return to the shop</a></p>`
    : '';
  let message: string;
  if (intent.status === 'succeeded') message = '<p class="ok">Payment succeeded.</p>';
  else if (intent.status === 'processing')
    message = '<p>Payment is processing. You can return to the shop; the result will follow.</p>';
  else if (intent.status === 'failed')
    message = `<p class="err">Payment failed: ${escape(intent.lastErrorMessage ?? 'declined')}</p>`;
  else if (intent.status === 'canceled')
    message = '<p class="err">This checkout was cancelled.</p>';
  else if (now >= intent.expiresAt)
    message = '<p class="err">This checkout has expired. No payment was taken.</p>';
  else message = '<p>Waiting for payment.</p>';
  return layout('Checkout', `${header(intent)}${message}${back}`);
}

export function returnLink(intent: Intent): string {
  if (!intent.returnUrl) return '';
  const url = new URL(intent.returnUrl);
  url.searchParams.set('payment_intent', intent.id);
  url.searchParams.set('redirect_status', intent.status);
  return url.toString();
}
