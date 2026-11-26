import { MongoClient, type ClientSession, type Db } from 'mongodb';

declare global { var _mongo: MongoClient | undefined; }

// Reused across hot reloads so dev doesn't exhaust connections. The driver
// connects lazily on first use.
const client = global._mongo
  ?? new MongoClient(process.env.MONGODB_URI ?? 'mongodb://localhost:57017/?directConnection=true', {
    maxPoolSize: 10,
  });
if (process.env.NODE_ENV !== 'production') global._mongo = client;

export const dbName = () => process.env.MONGODB_DB ?? 'i3';

export type Role = 'student' | 'mentor' | 'admin';

/** Who the request is acting as. null = no session (signed out, webhooks). */
export type Actor = { id: string; role: Role; teamId: string | null } | null;

export type Ctx = { db: Db; session: ClientSession; user: Actor };

/**
 * Runs `fn` in one transaction as `userId`.
 *
 * This replaces the Postgres version, which set app.user_id so row-level
 * security could read it. MongoDB has no row-level security, so `fn` gets the
 * resolved user in `ctx` and src/lib/authz.ts applies the policies. Pages must
 * reach collections through `table()` in that file, never `ctx.db` directly --
 * `ctx.db` bypasses every policy, which is what src/lib/system.ts is for.
 *
 * Two things to know:
 *  - The driver retries the whole callback on a transient transaction error,
 *    so `fn` must only touch the database. Network side effects (sending mail)
 *    belong outside, as src/lib/outreach.ts does.
 *  - A write error such as a duplicate key aborts the transaction, exactly as
 *    it did in Postgres. Catch it outside withUser, not inside.
 */
export async function withUser<T>(
  userId: string | null,
  fn: (ctx: Ctx) => Promise<T>,
): Promise<T> {
  const db = client.db(dbName());
  const session = client.startSession();
  try {
    let result!: T;
    await session.withTransaction(async () => {
      const user = await resolveActor(db, session, userId);
      result = await fn({ db, session, user });
    }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
    return result;
  } finally {
    await session.endSession();
  }
}

/**
 * The equivalents of app.current_user_id(), app.is_admin() and
 * app.my_team_id(): role from profiles, team from the active season only.
 * An id with no profile behaves as signed out.
 */
async function resolveActor(db: Db, session: ClientSession, userId: string | null): Promise<Actor> {
  if (!userId) return null;
  const profile = await db.collection<{ _id: string; role: Role }>('profiles')
    .findOne({ _id: userId }, { session, projection: { role: 1 } });
  if (!profile) return null;
  const season = await db.collection<{ _id: string }>('seasons')
    .findOne({ is_active: true }, { session, projection: { _id: 1 } });
  const member = season
    ? await db.collection<{ team_id: string }>('team_members')
      .findOne({ profile_id: userId, season_id: season._id }, { session, projection: { team_id: 1 } })
    : null;
  return { id: userId, role: profile.role, teamId: member?.team_id ?? null };
}

/** For scripts and tests: close the shared client so the process can exit. */
export async function closeDb() {
  await client.close();
  global._mongo = undefined;
}
