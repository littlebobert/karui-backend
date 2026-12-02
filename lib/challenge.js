import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/// A challenge is `c1.<expiry>.<random>.<signature>`: what an iPhone has App Attest
/// sign, so an attestation or assertion can't be one made earlier. Signed with
/// TOKEN_SECRET, so making one stores nothing; using one is noted in the store, so it
/// works once.
const PREFIX = 'c1';
export const CHALLENGE_LIFETIME_SECONDS = 5 * 60;

function sign(body, secret) {
  return createHmac('sha256', secret).update(body).digest('base64url');
}

export function mintChallenge({ secret, now = new Date(), random = randomBytes(16).toString('base64url') }) {
  if (!secret) throw new Error('TOKEN_SECRET is not set.');
  const body = `${PREFIX}.${Math.floor(now.getTime() / 1000) + CHALLENGE_LIFETIME_SECONDS}.${random}`;
  return `${body}.${sign(body, secret)}`;
}

/// The challenge's own ID and how long it has left, or an error.
export function checkChallenge(challenge, { secret, now = new Date() }) {
  if (!secret) return { error: 'not-configured' };
  const parts = typeof challenge === 'string' ? challenge.split('.') : [];
  if (parts.length !== 4 || parts[0] !== PREFIX) return { error: 'invalid' };
  const [, expiry, random, signature] = parts;
  const expected = Buffer.from(sign(`${PREFIX}.${expiry}.${random}`, secret));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { error: 'invalid' };
  const secondsLeft = Number(expiry) - Math.floor(now.getTime() / 1000);
  if (!(secondsLeft > 0)) return { error: 'expired' };
  return { id: random, secondsLeft };
}
