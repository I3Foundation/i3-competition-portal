/**
 * Loads the demo data. Not for production.
 *
 *   MONGODB_ADMIN_URI=... pnpm tsx scripts/seed.ts
 */
import { seedDatabase } from './setup/seed';

const uri = process.env.MONGODB_ADMIN_URI ?? process.env.MONGODB_URI;
if (!uri) { console.error('set MONGODB_ADMIN_URI'); process.exit(1); }

seedDatabase(uri, process.env.MONGODB_DB ?? 'i3')
  .then((slots) => console.log(`  seeded (${slots} slots)`))
  .catch((e) => { console.error(e); process.exit(1); });
