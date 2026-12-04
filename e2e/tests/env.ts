/** Stack addresses and simulator keys; scripts/test-e2e.mjs sets the E2E_* URLs. */
export const env = {
  baseUrl: process.env.E2E_BASE_URL ?? 'http://localhost:5173',
  apiUrl: process.env.E2E_API_URL ?? 'http://localhost:3000',
  paymentSimUrl: process.env.E2E_PAYMENT_SIM_URL ?? 'http://localhost:4001',
  emailSimUrl: process.env.E2E_EMAIL_SIM_URL ?? 'http://localhost:4002',
  /** The development email-sim account (the API's key); its inbox holds the app's emails. */
  emailAccount: process.env.EMAIL_PROVIDER_API_KEY ?? 'em_test_fena_dev',
};

/** Fixture customers from infra/seed/fixtures.json (seeded with SEED_FIXTURES=1). */
export const fixtures = {
  /** GB / GBP, many coupons. */
  couponsCustomer: 'coupons@fixtures.test',
  /** GB / GBP, no coupons. */
  basicCustomer: 'gb.basic@fixtures.test',
  /** Furniture, GBP 100.00 net, 50 in stock. */
  chair: 'Fixture Chair',
  /** No category, GBP 10.50 net, 100 in stock. */
  mug: 'Fixture Mug',
  /**
   * Coupons that apply to the chair, in order of preference. Single-use coupons come back when the
   * refund at the end of the scenario completes; trying several keeps a re-run green after an
   * interrupted run left one reserved until its order expires.
   */
  couponCandidates: ['PLAIN10', 'SHARED10', 'CAP50', 'FURN15', 'MULTI2'],
};
