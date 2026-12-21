// Who may call a function. Allowed: a logged-in user (once login is on), the setup password
// (while testing without login), or the service-role key (the scheduled worker).
// Needed because the new "publishable" Supabase keys are not JWTs, so functions are deployed with --no-verify-jwt.
import { db } from './db.ts';

export async function allowed(req: Request): Promise<boolean> {
  const setup = Deno.env.get('SETUP_TOKEN') ?? '';
  if (setup && req.headers.get('x-setup-token') === setup) return true;
  const bearer = req.headers.get('Authorization')?.replace(/^Bearer /i, '') ?? '';
  if (!bearer) return false;
  if (bearer === Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')) return true;
  const { data } = await db.auth.getUser(bearer);
  return !!data.user;
}
