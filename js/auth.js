import { sb, configured, must } from './supabase.js';

export async function signIn(email, password) {
  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw new Error(error.message === 'Invalid login credentials' ? 'Wrong email or password' : error.message);
  return routeForRole();
}

/** New worker: check the invite code (works before sign-in), then sign up with it. */
export async function checkInvite(code) {
  const { data, error } = await sb.rpc('check_invite', { p_code: code });
  if (error) throw new Error(error.message);
  return data;
}

export async function signUpWithInvite(code, email, password) {
  const { data, error } = await sb.auth.signUp({ email, password, options: { data: { invite_code: code.trim().toUpperCase() } } });
  if (error) throw new Error(/database error/i.test(error.message) ? 'Invite code is invalid, expired or already used' : error.message);
  return data.session ? routeForRole() : null;   // null → email confirmation needed
}

export async function signOut() {
  await sb.auth.signOut();
  location.href = 'index.html';
}

export async function getProfile() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return null;
  const profile = await must(sb.from('profiles').select('*').eq('user_id', session.user.id).maybeSingle());
  return profile ? { ...profile, email: session.user.email } : { missing: true, email: session.user.email };
}

export async function routeForRole() {
  const p = await getProfile();
  if (!p) return null;
  if (p.missing) throw new Error('This account is not linked to a business yet. Run supabase/seed.sql or ask the owner.');
  return p.role === 'owner' ? 'owner.html' : 'worker.html';
}

/** Guard for owner.html / worker.html. Redirects if not signed in or wrong role. */
export async function requireRole(role) {
  if (!configured) { location.href = 'index.html'; return null; }
  const p = await getProfile();
  if (!p || p.missing) { location.href = 'index.html'; return null; }
  if (p.role !== role) { location.href = p.role === 'owner' ? 'owner.html' : 'worker.html'; return null; }
  return p;
}
