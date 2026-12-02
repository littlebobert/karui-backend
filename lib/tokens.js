import { createHmac, timingSafeEqual } from 'node:crypto';

/// A token is `k2.<payload>.<signature>`: what an iPhone gets once App Attest has shown
/// it is running Karui, and what it and its Mac then send with every sort. The payload
/// names the install, carries the public half of its App Attest key (so a renewal can
/// be checked without looking anything up), and says when it was made and when it
/// ends. The signature is an HMAC with TOKEN_SECRET. An install is revoked by listing
/// its ID in REVOKED_INSTALLS.
export const TOKEN_PREFIX = 'k2';
export const TOKEN_LIFETIME_SECONDS = 30 * 24 * 3600;

function sign(payload, secret) {
  return createHmac('sha256', secret).update(`${TOKEN_PREFIX}.${payload}`).digest('base64url');
}

/// The install's ID: the start of its App Attest key ID, itself a hash of the key.
export function installID(keyId) {
  return Buffer.from(keyId).subarray(0, 9).toString('base64url');
}

export function mintToken({ id, publicKey, secret, now = new Date(), lifetime = TOKEN_LIFETIME_SECONDS }) {
  if (!secret) throw new Error('TOKEN_SECRET is not set.');
  const issued = Math.floor(now.getTime() / 1000);
  const expires = issued + lifetime;
  const payload = Buffer.from(JSON.stringify({ i: id, k: Buffer.from(publicKey).toString('base64url'), t: issued, e: expires })).toString('base64url');
  return { id, expires, token: `${TOKEN_PREFIX}.${payload}.${sign(payload, secret)}` };
}

/// The install's ID, public key and expiry, or an error saying why the token doesn't
/// work. `allowExpired` is for a renewal, where the App Attest key vouches instead.
export function checkToken(token, { secret, revoked = '', now = new Date(), allowExpired = false }) {
  if (!secret) return { error: 'not-configured' };
  const parts = typeof token === 'string' ? token.trim().split('.') : [];
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) return { error: 'invalid' };
  const [, payload, signature] = parts;
  const expected = Buffer.from(sign(payload, secret));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { error: 'invalid' };
  let fields;
  try {
    fields = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return { error: 'invalid' };
  }
  if (typeof fields.i !== 'string' || typeof fields.k !== 'string' || typeof fields.e !== 'number') return { error: 'invalid' };
  const revokedIDs = new Set(revoked.split(',').map((id) => id.trim()).filter(Boolean));
  if (revokedIDs.has(fields.i)) return { error: 'revoked' };
  if (!allowExpired && now.getTime() / 1000 >= fields.e) return { error: 'expired' };
  return { id: fields.i, publicKey: Buffer.from(fields.k, 'base64url'), expires: fields.e };
}

export function isToken(code) {
  return typeof code === 'string' && code.trim().startsWith(`${TOKEN_PREFIX}.`);
}
