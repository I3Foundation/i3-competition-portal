/**
 * Creates every collection with its validator, collation and indexes, from
 * src/lib/schema.ts. Safe to re-run: existing collections get their validator
 * updated and missing indexes added.
 *
 *   MONGODB_ADMIN_URI=... pnpm tsx scripts/mongo-init.ts             # Atlas
 *   MONGODB_ADMIN_URI=... pnpm tsx scripts/mongo-init.ts --app-user  # local Docker
 *
 * --app-user also creates the restricted `i3_app` role and user. Atlas does not
 * accept createRole from a connection, so there you create the same role in the
 * Atlas UI instead (docs/deploy/README.md lists the privileges).
 */
import { initDatabase } from './setup/init';

const uri = process.env.MONGODB_ADMIN_URI ?? process.env.MONGODB_URI;
if (!uri) { console.error('set MONGODB_ADMIN_URI'); process.exit(1); }

initDatabase(uri, process.env.MONGODB_DB ?? 'i3', {
  appUser: process.argv.includes('--app-user'), appPassword: process.env.APP_DB_PASSWORD,
}).then(() => console.log('  collections, validators and indexes ready'))
  .catch((e) => { console.error(e); process.exit(1); });
