# Architecture

Slow and unreliable work runs in workers, not in the request path. The API stays stateless and
quick; the worker process does everything that waits on time or on an external provider. Both
providers are separate services: the API creates payment intents there, and the payment provider
calls back with signed webhooks.

## Production architecture

```mermaid
flowchart TB
    browser["Browser<br/>React single-page app"]
    lb["Load balancer<br/>spreads requests over instances"]
    api["API, N stateless instances<br/>validates, prices, creates orders<br/>starts payments, verifies webhooks<br/>queues the delayed expiry job<br/>never sends email or runs timers"]
    pg[("PostgreSQL<br/>source of truth: orders,<br/>payments, outbox, stock")]
    cache[("Redis cache<br/>product list and details,<br/>VAT rates; TTL 30-60 s")]
    queue[("Redis queue (BullMQ)<br/>expiry, email, refund jobs;<br/>retries with backoff")]

    subgraph workers["Workers, scaled separately from the API"]
        relay["Outbox relay<br/>outbox to queue"]
        expiry["Expiry worker<br/>delayed job + sweeper"]
        email["Email worker<br/>retry + backoff"]
        refund["Refund worker<br/>calls provider"]
        recon["Reconciler<br/>checks pending"]
    end

    pay["payment-sim (simulated provider)<br/>intents, hosted checkout, signed webhooks,<br/>refunds, idempotency keys, fault injection"]
    mail["email-sim (simulated vendor)<br/>send API, rate limits, bounces,<br/>web inbox, fault injection"]

    browser --> lb --> api
    api --> pg
    api --> cache
    api --> queue
    pg <-- "state, outbox" --> workers
    queue -- jobs --> workers
    workers -- "refunds, status checks" --> pay
    workers -- "confirmation emails" --> mail
    api <-- "intents and webhooks" --> pay
    browser -. "hosted checkout" .-> pay

    classDef sim stroke-dasharray: 5 4
    class pay,mail sim
```

Dashed boxes are simulated. In production they are a real payment provider (Stripe-style) and a
transactional email vendor; only base URLs and keys change, because the code talks to them through
`PaymentProvider` and `EmailProvider` adapters.

## Components

| Component     | Responsibility                                                                                                                                                                            |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| React SPA     | Customer lookup, catalogue, cart and review with live preview, hosted-checkout redirect, order list and detail with polling, refund request.                                              |
| Load balancer | Spreads requests over API instances (production only; locally the browser calls the API directly).                                                                                        |
| API           | Validation (shared Zod contract), pricing, order creation with stock and coupon reservation, payment start, webhook intake, refund requests, queries, rate limiting, `/health`, `/ready`. |
| PostgreSQL    | Source of truth: orders and lines (price snapshots), payment attempts, refunds, outbox, notifications, webhook events, VAT rates, and the seeded customers, products and coupons.         |
| Redis cache   | Product list and details, VAT rates, rate-limit counters. Safe to lose: reads fall back to Postgres.                                                                                      |
| Redis queue   | BullMQ: delayed expiry jobs, checkout cancellation, email and refund jobs, schedulers for the sweeper and reconciler. `noeviction` and append-only, so jobs are never dropped.            |
| Outbox relay  | Publishes events written in the payment transaction (for example "order paid") to the queue, so an email is never lost between commit and enqueue.                                        |
| Expiry worker | Expires an unpaid order at its `expires_at` (delayed job), with a sweeper that catches orders whose job was lost; then cancels the provider checkout.                                     |
| Email worker  | Sends the confirmation email once per order (provider idempotency key), retries transient failures with backoff, never retries hard bounces, never touches the order.                     |
| Refund worker | Calls the provider's refund API; customer refunds and automatic refunds of late or duplicate payments.                                                                                    |
| Reconciler    | Asks the provider about attempts and refunds still open, to recover lost webhooks.                                                                                                        |
| payment-sim   | Payment intents with expiry, hosted checkout with test cards, signed webhooks with retries, refunds, cancel, fault injection; one isolated account per API key.                           |
| email-sim     | Send API with idempotency, 429/5xx/hard-bounce modes, web inbox; one isolated account per API key.                                                                                        |

## Main data flows

1. **Create order.** Browser → API: one transaction locks stock rows in product-id order and the
   coupon row, checks the total the customer reviewed (`PRICE_CHANGED` otherwise), reserves stock
   and the coupon, and writes the order with price, discount and VAT snapshots. After commit the
   API queues a delayed `expire-order` job. An `Idempotency-Key` makes double submits safe.
2. **Pay.** Browser → API → payment-sim: the API creates (or resumes) the only open payment
   attempt and an intent that expires with the order, then redirects the browser to the hosted
   checkout. The redirect back is informational.
3. **Webhook.** payment-sim → API: the signature is checked on the raw body; the event id is
   recorded and the state change applied in one transaction (stock deducted, coupon redeemed,
   counter +1, outbox event). The API answers 200 only after commit, so failures are redelivered.
   A success on an expired or already paid order becomes an automatic refund.
4. **Confirmation email.** Outbox relay → queue → email worker → email-sim, with retries; the
   result is stored on the notification, never on the order.
5. **Expiry.** Delayed job (or the sweeper) → conditional update `pending → expired` in Postgres,
   release of stock and coupon, abandoned counter +1; then the provider checkout is cancelled.
   The same conditional update arbitrates a race with a payment.
6. **Refund.** Browser → API (refund `pending`, order `refund_pending`) → queue → refund worker →
   payment-sim → webhook → API: order refunded, stock restocked, coupon released, completed
   counter −1; a permanent failure returns the order to paid.
7. **Catalogue read.** Browser → API → Redis cache (cache-aside with jittered TTL and a
   single-flight refill) → Postgres on a miss; `Cache-Control` lets a CDN absorb most hits.

## Implemented, simulated and needed for production

| Status                    | Components                                                                                                                                                                                                                                                                                           |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Implemented**           | API, worker (outbox relay, expiry with sweeper, email and refund workers, reconciler), web app, Postgres, both Redis instances, catalogue cache, rate limiting, retries, health checks, graceful shutdown, Docker images, Compose stack, CI.                                                         |
| **Simulated**             | Payment provider (payment-sim) and email vendor (email-sim). VAT rates come from the database through the `VatRateProvider` adapter; a real tax service is not simulated.                                                                                                                            |
| **Needed for production** | Authentication, a load balancer and CDN, managed Postgres with backups and a replica, managed Redis (or SQS) with a dead-letter queue, real providers and webhook secrets, secrets management, CD, monitoring and alerting, edge rate limiting. See [production readiness](production-readiness.md). |

## Local setup compared with production

Locally everything runs from one `docker-compose.yml`: one Postgres container hosts the
development and test databases, the two Redis containers are separate (cache with
`allkeys-lru` and no persistence; queue with `noeviction` and append-only persistence), and the
simulators are shared by development and tests, with one account per test worker. During
development the api, worker and web run on the host; the full stack runs in containers for the
end-to-end tests and the final check. There is no load balancer, and one instance of each
process runs.
