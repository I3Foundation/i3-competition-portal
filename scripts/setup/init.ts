import { MongoClient } from 'mongodb';
import { COLLECTIONS, COLLECTION_NAMES, validatorFor, type CollectionDef } from '../../src/lib/schema';

/**
 * What the app's database user may do, per collection. This is the one rule
 * enforced by MongoDB itself rather than src/lib/authz.ts: the contact
 * timeline is append-only and suppressions can never be deleted, no matter
 * what the application code tries.
 */
export const APP_ACTIONS: Record<string, string[]> = Object.fromEntries(
  COLLECTION_NAMES.map((n) => [n, ({
    contact_events: ['find', 'insert'],
    suppressions: ['find', 'insert', 'update'],
    webhook_deliveries: ['find', 'insert', 'update'],
    // Expired rows are removed by the TTL index, not by the app.
    login_tokens: ['find', 'insert', 'update'],
  } as Record<string, string[]>)[n] ?? ['find', 'insert', 'update', 'remove']]),
);

/**
 * Creates every collection with its validator, collation and indexes, from
 * src/lib/schema.ts. Safe to re-run: existing collections get their validator
 * updated and missing indexes added. scripts/mongo-init.ts is the CLI.
 */
export async function initDatabase(uri: string, dbName: string, opts: { appUser?: boolean; appPassword?: string } = {}) {
  const client = await new MongoClient(uri).connect();
  const db = client.db(dbName);
  const existing = new Map((await db.listCollections().toArray()).map((c) => [c.name, c]));

  for (const name of COLLECTION_NAMES) {
    const def: CollectionDef = COLLECTIONS[name];
    const validator = validatorFor(name);
    const found = existing.get(name);
    if (!found) {
      await db.createCollection(name, {
        validator, validationLevel: 'strict', validationAction: 'error',
        ...(def.collation ? { collation: def.collation } : {}),
      });
    } else {
      await db.command({ collMod: name, validator, validationLevel: 'strict', validationAction: 'error' });
      const hasCollation = Boolean((found as { options?: { collation?: unknown } }).options?.collation);
      if (def.collation && !hasCollation) {
        console.warn(`  ! ${name} exists without its case-insensitive collation; it can only be set at creation`);
      }
    }
    for (const ix of def.indexes ?? []) {
      await db.collection(name).createIndex(ix.key, ix.opts ?? {});
    }
  }

  if (opts.appUser) {
    const privileges = Object.entries(APP_ACTIONS).map(([collection, actions]) =>
      ({ resource: { db: dbName, collection }, actions }));
    const roles = await db.command({ rolesInfo: 'i3_app' });
    await db.command(roles.roles.length
      ? { updateRole: 'i3_app', privileges, roles: [] }
      : { createRole: 'i3_app', privileges, roles: [] });
    const users = await db.command({ usersInfo: 'i3_app' });
    if (!users.users.length) {
      await db.command({ createUser: 'i3_app', pwd: opts.appPassword ?? 'apppw', roles: ['i3_app'] });
    }
  }

  await client.close();
}
