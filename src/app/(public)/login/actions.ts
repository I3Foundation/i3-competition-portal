'use server';
import { redirect } from 'next/navigation';
import { signIn } from '@/lib/session';

export async function pick(formData: FormData) {
  await signIn(String(formData.get('id')));
  redirect('/');
}
