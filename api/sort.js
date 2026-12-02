import { checkInvite, inviteFromRequest } from '../lib/invites.js';
import { decide, MAX_PROMPT_LENGTH } from '../lib/decide.js';
import { limits } from '../lib/limits.js';
import { day, storeFrom } from '../lib/store.js';
import { checkToken, isToken } from '../lib/tokens.js';

/// POST /api/sort with `Authorization: Bearer <token or invite code>` and
/// `{ "prompt": "…" }`. Answers `{ category, probabilities }`.
///
/// A token (what /api/register gives an iPhone) is counted: each install gets so many
/// sorts a day, and so does everyone together. An invite is not. Only the status, the
/// install's or invite's ID, and the time taken are logged, never the notification.
export async function POST(request, {
  env = process.env, fetch = globalThis.fetch, store = storeFrom(env, fetch), now = new Date(),
} = {}) {
  const started = Date.now();
  const credential = inviteFromRequest(request);
  let who = 'invite=-';
  let install = null;
  if (isToken(credential)) {
    const token = checkToken(credential, { secret: env.TOKEN_SECRET, revoked: env.REVOKED_INSTALLS, now });
    if (token.error) {
      const status = token.error === 'not-configured' ? 503 : token.error === 'revoked' ? 403 : 401;
      return reply(status, { error: token.error }, started, 'install=-');
    }
    install = token.id;
    who = `install=${install}`;
  } else {
    const invite = checkInvite(credential, { secret: env.INVITE_SECRET, revoked: env.REVOKED_INVITES });
    if (invite.error) {
      const status = invite.error === 'not-configured' ? 503 : invite.error === 'revoked' ? 403 : 401;
      return reply(status, { error: invite.error }, started, who);
    }
    who = `invite=${invite.id}`;
  }
  if (!env.AI_GATEWAY_API_KEY) return reply(503, { error: 'not-configured' }, started, who);

  let prompt;
  try {
    ({ prompt } = await request.json());
  } catch {
    return reply(400, { error: 'bad-request' }, started, who);
  }
  if (typeof prompt !== 'string' || !prompt.trim()) return reply(400, { error: 'bad-request' }, started, who);
  if (prompt.length > MAX_PROMPT_LENGTH) return reply(413, { error: 'too-long' }, started, who);

  if (install) {
    if (!store) return reply(503, { error: 'not-configured' }, started, who);
    const { perInstall, total } = limits(env);
    const today = day(now);
    let counts;
    try {
      counts = await store.countSort({ install, dayKey: today.key, installLimit: perInstall });
    } catch {
      // Nothing is asked of the model that couldn't be counted.
      return reply(503, { error: 'store-unavailable' }, started, who);
    }
    const resets = today.resets.toISOString();
    if (counts.install > perInstall) return reply(429, { error: 'daily-limit', resets }, started, who);
    if (counts.total > total) return reply(429, { error: 'busy-today', resets }, started, who);
  }

  let outcome;
  try {
    outcome = await decide(prompt, { key: env.AI_GATEWAY_API_KEY, fetch });
  } catch {
    return reply(504, { error: 'model-unavailable' }, started, who);
  }
  if (outcome.status === 429) return reply(429, { error: 'busy' }, started, who);
  if (outcome.status) return reply(502, { error: 'model-unavailable' }, started, who);
  if (!outcome.result) return reply(502, { error: 'unreadable' }, started, who);
  if (outcome.result.refused) return reply(200, { refused: true }, started, who);
  return reply(200, outcome.result, started, who);
}

function reply(status, body, started, who) {
  console.log(`sort ${status} ${who} ${Date.now() - started}ms`);
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
}
