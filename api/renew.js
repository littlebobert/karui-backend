import { AttestError, challengeHash, verifyAssertion } from '../lib/attest.js';
import { checkChallenge } from '../lib/challenge.js';
import { inviteFromRequest } from '../lib/invites.js';
import { json, limits } from '../lib/limits.js';
import { storeFrom } from '../lib/store.js';
import { checkToken, mintToken } from '../lib/tokens.js';

/// POST /api/renew with `Authorization: Bearer <token>`, even one that has run out,
/// and `{ challenge, assertion }`: the install's App Attest key signing a challenge
/// from /api/challenge. Answers a fresh `{ token, expires, dailyLimit }` for the same
/// install. The old token works until its own end, so the Mac never goes without.
export async function POST(request, {
  env = process.env, fetch = globalThis.fetch, store = storeFrom(env, fetch), now = new Date(),
} = {}) {
  if (!env.TOKEN_SECRET || !env.APP_ID || !store) return reply(503, { error: 'not-configured' });
  const held = checkToken(inviteFromRequest(request), { secret: env.TOKEN_SECRET, revoked: env.REVOKED_INSTALLS, now, allowExpired: true });
  if (held.error) return reply(held.error === 'revoked' ? 403 : 401, { error: held.error });

  let body;
  try {
    body = await request.json();
  } catch {
    return reply(400, { error: 'bad-request' }, held.id);
  }
  const { challenge, assertion } = body ?? {};
  if (typeof challenge !== 'string' || typeof assertion !== 'string' || assertion.length > 4_000) return reply(400, { error: 'bad-request' }, held.id);

  const asked = checkChallenge(challenge, { secret: env.TOKEN_SECRET, now });
  if (asked.error) return reply(401, { error: 'bad-challenge' }, held.id);

  let counter;
  try {
    ({ counter } = verifyAssertion({
      assertion: Buffer.from(assertion, 'base64'), clientDataHash: challengeHash(challenge),
      publicKey: held.publicKey, appID: env.APP_ID,
    }));
  } catch (error) {
    return reply(401, { error: 'assertion-failed' }, held.id, error instanceof AttestError ? error.message : 'unexpected error');
  }
  try {
    if (!(await store.claimChallenge(asked.id, asked.secondsLeft))) return reply(401, { error: 'bad-challenge' }, held.id);
    if (!(await store.advanceCounter(held.id, counter))) return reply(401, { error: 'assertion-failed' }, held.id, 'counter went back');
  } catch {
    return reply(503, { error: 'store-unavailable' }, held.id);
  }
  const { token, expires } = mintToken({ id: held.id, publicKey: held.publicKey, secret: env.TOKEN_SECRET, now });
  return reply(200, { token, expires, dailyLimit: limits(env).perInstall }, held.id);
}

function reply(status, body, install = '-', why) {
  console.log(`renew ${status} install=${install}${why ? ` (${why})` : ''}`);
  return json(status, body);
}
