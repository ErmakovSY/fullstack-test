// `pnpm db:seed` and the compose `migrate` service: idempotent import of the provided data,
// the VAT rates and (development and tests) the fixtures. Safe to re-run.
import { createDatabase } from './db/client.js';
import { fixturesEnabled, importSeedData, loadSeedData } from './db/seed.js';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('seed: DATABASE_URL is not set');
  process.exit(1);
}

const handle = createDatabase(url, { max: 2 });
try {
  const fixtures = fixturesEnabled();
  const counts = await importSeedData(handle.db, loadSeedData({ fixtures }));
  console.log(
    `seed: upserted ${counts.customers} customers, ${counts.coupons} coupons, ${counts.products} products, ${counts.vatRates} VAT rates (fixtures ${fixtures ? 'included' : 'skipped'})`,
  );
} catch (error) {
  console.error('seed: failed', error);
  process.exitCode = 1;
} finally {
  await handle.close();
}
