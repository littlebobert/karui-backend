import { checkInvite, inviteFromRequest } from './invites.js';
import { limits } from './limits.js';
import { day } from './store.js';
import { checkToken, isToken } from './tokens.js';

/// Who is asking, from `Authorization: Bearer <token or invite code>`: an install
/// (a token from /api/register, counted) or an invite (not counted). `who` is what
/// the log line names. On a credential that doesn't pass, `status` and `error` say why.
export function authorize(request, { env, now }) {
  const credential = inviteFromRequest(request);
  const status = (error) => (error === 'not-configured' ? 503 : error === 'revoked' ? 403 : 401);
  if (isToken(credential)) {
    const token = checkToken(credential, { secret: env.TOKEN_SECRET, revoked: env.REVOKED_INSTALLS, now });
    if (token.error) return { status: status(token.error), error: token.error, who: 'install=-' };
    return { install: token.id, who: `install=${token.id}` };
  }
  const invite = checkInvite(credential, { secret: env.INVITE_SECRET, revoked: env.REVOKED_INVITES });
  if (invite.error) return { status: status(invite.error), error: invite.error, who: 'invite=-' };
  return { install: null, who: `invite=${invite.id}` };
}

/// Counts one sort against an install's day and everyone's, whichever model answers
/// it. Null when it may go ahead, or the `{ status, body }` to refuse it with.
export async function spend(install, { env, store, now }) {
  if (!store) return { status: 503, body: { error: 'not-configured' } };
  const { perInstall, total } = limits(env);
  const today = day(now);
  let counts;
  try {
    counts = await store.countSort({ install, dayKey: today.key, installLimit: perInstall });
  } catch {
    // Nothing is asked of a model that couldn't be counted.
    return { status: 503, body: { error: 'store-unavailable' } };
  }
  const resets = today.resets.toISOString();
  if (counts.install > perInstall) return { status: 429, body: { error: 'daily-limit', resets } };
  if (counts.total > total) return { status: 429, body: { error: 'busy-today', resets } };
  return null;
}
