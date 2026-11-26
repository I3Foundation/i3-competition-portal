import { redirect } from 'next/navigation';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { peopleWithTeams } from '@/lib/queries';
import { signIn } from '@/lib/session';

export const dynamic = 'force-dynamic';

type Row = { id: string; full_name: string; email: string; role: string; team_name: string | null };

export default async function LoginPage() {
  // Read with no session: the profiles read policy allows everyone, so the
  // picker works while signed out. Nothing private is reachable here.
  const people = await withUser(null, (c) => table(c, 'profiles').aggregate<Row>(peopleWithTeams()));

  async function pick(formData: FormData) {
    'use server';
    await signIn(String(formData.get('id')));
    redirect('/');
  }

  return (
    <>
      <h1>Sign in</h1>
      <p className="hint">
        Development sign-in — pick any account to see the portal as they see it.
        Real magic-link auth replaces this before launch; it is stubbed so you can
        review functionality without email round-trips.
      </p>
      <table>
        <thead><tr><th>Name</th><th>Role</th><th>Team</th><th /></tr></thead>
        <tbody>
          {people.map((p) => (
            <tr key={p.id}>
              <td>{p.full_name}<br /><span className="hint">{p.email}</span></td>
              <td>{p.role}</td>
              <td>{p.team_name ?? <span className="empty">—</span>}</td>
              <td>
                <form action={pick}>
                  <input type="hidden" name="id" value={p.id} />
                  <button>Sign in</button>
                </form>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
