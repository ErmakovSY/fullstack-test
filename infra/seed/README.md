# Seed data

| File                  | What it is                                                                                     | Loaded                                                  |
| --------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `data/customers.json` | **Stand-in** for the provided customer data, in the brief's exact shape (section 6.1).         | always                                                  |
| `data/products.json`  | **Stand-in** for the provided product data, in the brief's exact shape (section 6.2).          | always                                                  |
| `vat-rates.json`      | Standard VAT rates (GB 20%, IE 23%).                                                           | always                                                  |
| `fixtures.json`       | Edge-case fixtures from tab 5, section 3 (coupon rules, last item, backorder, zero rate, ...). | development and tests only (`SEED_FIXTURES`, see below) |

**The two `data/*.json` files are stand-ins.** The brief says customers and products are provided as
initial data, but no files came with it, so these are a realistic small set written by hand. Drop
the real files in their place unchanged (same names, same shape: `discountCoupons` nested in each
customer, `priceList.gbpMinor` / `priceList.eurMinor` optional); the importer accepts them as
they are and ignores any extra fields.

## Import rules (`pnpm db:seed`)

- Idempotent upsert, safe to re-run. Customers and products are matched by `id`, coupons by
  `(customer id, code)` (codes are unique per customer, not globally).
- On a re-run only descriptive fields are updated (name, email, country, currency, description,
  category, prices, backorder flag, coupon fields). Live state the Orders module changes
  (`in_stock`, `completed_orders_count`, `abandoned_orders_count`) is only set on first insert.
- New columns take their defaults: `stock_reserved` 0, coupon `max_uses` 1 (single-use).
- Coupon percentages are imported as provided, even outside 1–100; such a coupon is rejected at
  order time with `INVALID_COUPON`, never applied.
- Fixtures are loaded when `SEED_FIXTURES=1`, or by default when `NODE_ENV` is not `production`.
  Integration tests reset to provided data + fixtures between tests.
