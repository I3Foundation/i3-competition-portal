import { MongoClient, type ClientSession, type Db } from 'mongodb';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { initDatabase } from '../scripts/setup/init';
import { seedDatabase } from '../scripts/setup/seed';

/**
 * A throwaway MongoDB per test file: a one-node replica set (transactions need
 * one) with auth on, so tests run as the restricted i3_app user exactly as the
 * app does. Schema and seed come from the same code as `pnpm db:reset`.
 *
 * The first run downloads a mongod binary into ~/.cache/mongodb-binaries.
 */
export async function startTestDb() {
  const rs = await MongoMemoryReplSet.create({
    replSet: { count: 1, auth: { enable: true, customRootName: 'root', customRootPwd: 'pw' } },
  });
  const host = new URL(rs.getUri()).host;
  const name = rs.replSetOpts.name;
  const adminUri = `mongodb://root:pw@${host}/?authSource=admin&replicaSet=${name}`;
  const appUri = `mongodb://i3_app:apppw@${host}/i3?authSource=i3&replicaSet=${name}`;

  await initDatabase(adminUri, 'i3', { appUser: true });
  await seedDatabase(adminUri, 'i3');

  // src/lib/db.ts reads these when first imported, so set them before any
  // test imports it (tests import it dynamically, after this).
  process.env.MONGODB_URI = appUri;
  process.env.MONGODB_DB = 'i3';

  const admin = await new MongoClient(adminUri).connect();
  return {
    /** Superuser connection: bypasses the app role, like the postgres user did. */
    admin: admin.db('i3'),
    /** Runs `fn` as the superuser with a Ctx, for maintenance helpers such as removeBypassingPolicy. */
    async asSuperuser<T>(fn: (c: { db: Db; session: ClientSession; user: null }) => Promise<T>) {
      const session = admin.startSession();
      try { return await fn({ db: admin.db('i3'), session, user: null }); } finally { await session.endSession(); }
    },
    appUri,
    async stop() {
      await admin.close();
      const { closeDb } = await import('../src/lib/db');
      await closeDb();
      await rs.stop();
    },
  };
}

export const ID = {
  season: '5ea50000-0000-0000-0000-000000000001',
  admin: 'a0000000-0000-0000-0000-000000000001',
  sam: 'a0000000-0000-0000-0000-000000000002',      // mentor
  jordan: 'a0000000-0000-0000-0000-000000000005',   // Northside student
  priya: 'a0000000-0000-0000-0000-000000000008',    // Lincoln student
  devon: 'a0000000-0000-0000-0000-00000000000b',    // Eastview student
  northside: '7ea50000-0000-0000-0000-000000000001',
  lincoln: '7ea50000-0000-0000-0000-000000000002',
  eastview: '7ea50000-0000-0000-0000-000000000003',
  rosas: '0b000000-0000-0000-0000-000000000001',
  southsideBooks: '0b000000-0000-0000-0000-000000000006',
  brookfield: '0c000000-0000-0000-0000-000000000001',
  carverton: '0c000000-0000-0000-0000-000000000002',
  rosa: 'cb000000-0000-0000-0000-000000000001',
  alvarez: 'cc000000-0000-0000-0000-000000000001',
  mrP: 'cc000000-0000-0000-0000-000000000004',
  ramos: 'cc000000-0000-0000-0000-000000000005',
  byrne: 'cc000000-0000-0000-0000-000000000008',
  northsideThread: 'c0000000-0000-0000-0000-000000000001',
};
