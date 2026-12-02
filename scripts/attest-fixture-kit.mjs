// Stands in for an iPhone's App Attest in tests: encodes CBOR and signs assertions
// with the made-up device key in test/fixtures/attest.json. Not used by the service.
import { createHash, createPrivateKey, sign } from 'node:crypto';

export const sha256 = (...parts) => parts.reduce((hash, part) => hash.update(part), createHash('sha256')).digest();

function head(major, length) {
  if (length < 24) return Buffer.from([(major << 5) | length]);
  if (length < 0x100) return Buffer.from([(major << 5) | 24, length]);
  if (length < 0x10000) { const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(length, 1); return b; }
  const b = Buffer.alloc(5); b[0] = (major << 5) | 26; b.writeUInt32BE(length, 1); return b;
}

/// Integers, Buffers, strings, arrays, and Maps or plain objects.
export function encodeCBOR(value) {
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  if (typeof value === 'string') { const text = Buffer.from(value, 'utf8'); return Buffer.concat([head(3, text.length), text]); }
  if (Array.isArray(value)) return Buffer.concat([head(4, value.length), ...value.map(encodeCBOR)]);
  const entries = value instanceof Map ? [...value] : Object.entries(value);
  return Buffer.concat([head(5, entries.length), ...entries.flatMap(([key, item]) => [encodeCBOR(key), encodeCBOR(item)])]);
}

export const PRODUCTION = Buffer.concat([Buffer.from('appattest'), Buffer.alloc(7)]);
export const DEVELOPMENT = Buffer.from('appattestdevelop');

/// Authenticator data as an attestation carries it: the app, a counter of zero, the
/// environment, and the key.
export function attestationAuthData({ appID, keyId, publicKey, environment = PRODUCTION }) {
  const coseKey = encodeCBOR(new Map([[1, 2], [3, -7], [-1, 1], [-2, publicKey.subarray(1, 33)], [-3, publicKey.subarray(33)]]));
  const length = Buffer.alloc(2);
  length.writeUInt16BE(keyId.length);
  return Buffer.concat([sha256(appID), Buffer.from([0x40]), Buffer.alloc(4), environment, length, keyId, coseKey]);
}

/// An assertion as `generateAssertion` returns it, base64.
export function makeAssertion({ privateKeyPEM, appID, challenge, counter = 1 }) {
  const count = Buffer.alloc(4);
  count.writeUInt32BE(counter);
  const authenticatorData = Buffer.concat([sha256(appID), Buffer.from([0x01]), count]);
  const nonce = sha256(authenticatorData, sha256(Buffer.from(challenge)));
  const signature = sign('sha256', nonce, { key: createPrivateKey(privateKeyPEM), dsaEncoding: 'der' });
  return encodeCBOR({ signature, authenticatorData }).toString('base64');
}
