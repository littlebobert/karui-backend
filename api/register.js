import { AttestError, challengeHash, verifyAttestation } from '../lib/attest.js';
import { checkChallenge } from '../lib/challenge.js';
import { json, limits } from '../lib/limits.js';
import { storeFrom } from '../lib/store.js';
import { installID, mintToken } from '../lib/tokens.js';

/// A sixth of what an attestation runs to; anything longer isn't one.
const MAX_ATTESTATION_LENGTH = 40_000;

/// POST /api/register with `{ keyId, attestation, challenge }`, the first two as
/// base64: what App Attest gave an iPhone for a challenge from /api/challenge. When
/// the attestation shows a real device running Karui, answers `{ token, expires,
/// dailyLimit }`. The token is what the iPhone and its Mac then sort with.
export async function POST(request, {
  env = process.env, fetch = globalThis.fetch, store = storeFrom(env, fetch), now = new Date(), root,
} = {}) {
  if (!env.TOKEN_SECRET || !env.APP_ID || !store) return reply(503, { error: 'not-configured' });

  let body;
  try {
    body = await request.json();
  } catch {
    return reply(400, { error: 'bad-request' });
  }
  const { keyId, attestation, challenge } = body ?? {};
  if (typeof keyId !== 'string' || typeof attestation !== 'string' || typeof challenge !== 'string'
    || attestation.length > MAX_ATTESTATION_LENGTH) return reply(400, { error: 'bad-request' });
  const key = Buffer.from(keyId, 'base64');
  if (key.length !== 32) return reply(400, { error: 'bad-request' });

  const asked = checkChallenge(challenge, { secret: env.TOKEN_SECRET, now });
  if (asked.error) return reply(401, { error: 'bad-challenge' });

  let publicKey;
  try {
    ({ publicKey } = verifyAttestation({
      attestation: Buffer.from(attestation, 'base64'), keyId: key, clientDataHash: challengeHash(challenge),
      appID: env.APP_ID, now, root, allowDevelopment: env.ALLOW_DEVELOPMENT_ATTEST === '1',
    }));
  } catch (error) {
    return reply(401, { error: 'attestation-failed' }, '-', error instanceof AttestError ? error.message : 'unexpected error');
  }

  const id = installID(key);
  if ((env.REVOKED_INSTALLS ?? '').split(',').map((entry) => entry.trim()).includes(id)) return reply(403, { error: 'revoked' }, id);
  const { perInstall, maxInstalls } = limits(env);
  try {
    if (!(await store.claimChallenge(asked.id, asked.secondsLeft))) return reply(401, { error: 'bad-challenge' }, id);
    if (!(await store.registerInstall(id, maxInstalls))) return reply(403, { error: 'full' }, id);
  } catch {
    return reply(503, { error: 'store-unavailable' }, id);
  }
  const { token, expires } = mintToken({ id, publicKey, secret: env.TOKEN_SECRET, now });
  return reply(200, { token, expires, dailyLimit: perInstall }, id);
}

/// The log has the status, the install's ID, and why an attestation failed, in words
/// from this service's own list.
function reply(status, body, install = '-', why) {
  console.log(`register ${status} install=${install}${why ? ` (${why})` : ''}`);
  return json(status, body);
}
