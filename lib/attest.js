import { X509Certificate, createHash, createPublicKey, verify } from 'node:crypto';
import { APPLE_APP_ATTEST_ROOT } from './apple-app-attest-root.js';

/// Checks what Apple's App Attest hands an iPhone, following Apple's "Validating apps
/// that connect to your server": an attestation shows a key was made in the Secure
/// Enclave of a real device by this app, and an assertion shows a later request was
/// signed with that key. Nothing here talks to Apple; the proof is the certificate
/// chain up to Apple's root.

export class AttestError extends Error {}

function fail(reason) {
  throw new AttestError(reason);
}

const sha256 = (...parts) => parts.reduce((hash, part) => hash.update(part), createHash('sha256')).digest();

/// What Karui on the iPhone hands App Attest as its client data hash.
export const challengeHash = (challenge) => sha256(Buffer.from(String(challenge), 'utf8'));

// MARK: CBOR, as far as App Attest uses it

/// Decodes one CBOR item: integers, byte and text strings, arrays, maps with text or
/// integer keys, true, false and null, all with definite lengths.
export function decodeCBOR(bytes) {
  const [value, end] = item(Buffer.from(bytes), 0, 0);
  if (end !== bytes.length) fail('cbor: trailing bytes');
  return value;
}

function item(buffer, at, depth) {
  if (depth > 6 || at >= buffer.length) fail('cbor: truncated');
  const major = buffer[at] >> 5;
  const info = buffer[at] & 31;
  let length = info;
  let next = at + 1;
  if (info === 24) { length = buffer.readUInt8(next); next += 1; }
  else if (info === 25) { length = buffer.readUInt16BE(next); next += 2; }
  else if (info === 26) { length = buffer.readUInt32BE(next); next += 4; }
  else if (info > 26) fail('cbor: unsupported length');
  switch (major) {
    case 0: return [length, next];
    case 1: return [-1 - length, next];
    case 2:
    case 3: {
      if (next + length > buffer.length) fail('cbor: truncated');
      const slice = buffer.subarray(next, next + length);
      return [major === 2 ? slice : slice.toString('utf8'), next + length];
    }
    case 4: {
      const values = [];
      for (let index = 0; index < length; index += 1) {
        const [value, end] = item(buffer, next, depth + 1);
        values.push(value);
        next = end;
      }
      return [values, next];
    }
    case 5: {
      const map = {};
      for (let index = 0; index < length; index += 1) {
        const [key, afterKey] = item(buffer, next, depth + 1);
        if (typeof key !== 'string' && typeof key !== 'number') fail('cbor: unsupported key');
        const [value, end] = item(buffer, afterKey, depth + 1);
        map[key] = value;
        next = end;
      }
      return [map, next];
    }
    case 7:
      if (info === 20) return [false, next];
      if (info === 21) return [true, next];
      if (info === 22) return [null, next];
      return fail('cbor: unsupported value');
    default:
      return fail('cbor: unsupported type');
  }
}

// MARK: DER, as far as the nonce extension needs

/// The tag, content and end of the DER element at `at`.
function element(buffer, at) {
  if (at + 2 > buffer.length) fail('der: truncated');
  const tag = buffer[at];
  let length = buffer[at + 1];
  let start = at + 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count === 0 || count > 3 || start + count > buffer.length) fail('der: unsupported length');
    length = buffer.readUIntBE(start, count);
    start += count;
  }
  if (start + length > buffer.length) fail('der: truncated');
  return { tag, content: buffer.subarray(start, start + length), end: start + length };
}

/// OID 1.2.840.113635.100.8.2, as it is encoded in a certificate.
const NONCE_EXTENSION_OID = Buffer.from('06092a864886f763640802', 'hex');

/// The nonce Apple put in the key's certificate: the extension's value is a sequence
/// holding one tagged octet string.
function certificateNonce(certificate) {
  const raw = certificate.raw;
  const at = raw.indexOf(NONCE_EXTENSION_OID);
  if (at < 0) fail('certificate has no nonce');
  let value = element(raw, at + NONCE_EXTENSION_OID.length);
  // An extension may say whether it is critical before its value.
  if (value.tag === 0x01) value = element(raw, value.end);
  if (value.tag !== 0x04) fail('certificate nonce is malformed');
  const sequence = element(value.content, 0);
  if (sequence.tag !== 0x30) fail('certificate nonce is malformed');
  const tagged = element(sequence.content, 0);
  if (tagged.tag !== 0xa1) fail('certificate nonce is malformed');
  const octets = element(tagged.content, 0);
  if (octets.tag !== 0x04) fail('certificate nonce is malformed');
  return octets.content;
}

// MARK: Keys and certificates

/// A P-256 public key as App Attest identifies it: 04, then X, then Y.
function rawPoint(publicKey) {
  const jwk = publicKey.export({ format: 'jwk' });
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') fail('key is not P-256');
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  if (point.length !== 65) fail('key is malformed');
  return point;
}

function keyFromRawPoint(point) {
  const bytes = Buffer.from(point);
  if (bytes.length !== 65 || bytes[0] !== 4) fail('key is malformed');
  return createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x: bytes.subarray(1, 33).toString('base64url'), y: bytes.subarray(33).toString('base64url') },
    format: 'jwk',
  });
}

function isValidAt(certificate, now) {
  return new Date(certificate.validFrom) <= now && now <= new Date(certificate.validTo);
}

/// The key's own certificate, once each certificate is shown to be signed by the next
/// and the last by the root.
function verifiedLeaf(x5c, rootPEM, now) {
  if (!Array.isArray(x5c) || x5c.length < 2 || x5c.length > 4 || !x5c.every(Buffer.isBuffer)) fail('certificate chain is missing');
  let chain;
  let root;
  try {
    chain = x5c.map((der) => new X509Certificate(der));
    root = new X509Certificate(rootPEM);
  } catch {
    return fail('certificate chain is unreadable');
  }
  chain.forEach((certificate, index) => {
    const issuer = chain[index + 1] ?? root;
    if (!isValidAt(certificate, now)) fail('certificate is outside its dates');
    if (index > 0 && !certificate.ca) fail('certificate chain has a non-authority');
    if (!certificate.checkIssued(issuer) || !certificate.verify(issuer.publicKey)) fail('certificate chain does not reach the root');
  });
  if (!isValidAt(root, now)) fail('certificate is outside its dates');
  return chain[0];
}

// MARK: Authenticator data

const PRODUCTION = Buffer.concat([Buffer.from('appattest'), Buffer.alloc(7)]);
const DEVELOPMENT = Buffer.from('appattestdevelop');

function header(authData, appID) {
  if (!Buffer.isBuffer(authData) || authData.length < 37) fail('authenticator data is too short');
  if (!authData.subarray(0, 32).equals(sha256(appID))) fail('made by a different app');
  return { counter: authData.readUInt32BE(33) };
}

// MARK: Attestation

/// The public key (04, X, Y) of an App Attest key, once its attestation is shown to be
/// Apple's, for this app, this key and this challenge. Throws `AttestError` otherwise.
///
/// `keyId` and `attestation` are the bytes the iPhone got from `generateKey` and
/// `attestKey`, and `clientDataHash` is what it passed to `attestKey`: for Karui, the
/// SHA-256 of the challenge (`challengeHash`).
export function verifyAttestation({
  attestation, keyId, clientDataHash, appID,
  root = APPLE_APP_ATTEST_ROOT, now = new Date(), allowDevelopment = false,
}) {
  let object;
  try {
    object = decodeCBOR(attestation);
  } catch (error) {
    if (error instanceof AttestError) throw error;
    return fail('attestation is unreadable');
  }
  if (object?.fmt !== 'apple-appattest') fail('not an App Attest attestation');
  const authData = object.authData;
  const leaf = verifiedLeaf(object.attStmt?.x5c, root, now);

  const { counter } = header(authData, appID);
  const nonce = sha256(authData, Buffer.from(clientDataHash));
  if (!certificateNonce(leaf).equals(nonce)) fail('made for a different challenge');

  const publicKey = rawPoint(leaf.publicKey);
  const id = Buffer.from(keyId);
  if (!sha256(publicKey).equals(id)) fail('made for a different key');
  if (counter !== 0) fail('key was already used');

  if (authData.length < 55) fail('authenticator data is too short');
  const environment = authData.subarray(37, 53);
  if (!(environment.equals(PRODUCTION) || (allowDevelopment && environment.equals(DEVELOPMENT)))) fail('made by a development build');
  const credentialLength = authData.readUInt16BE(53);
  if (!authData.subarray(55, 55 + credentialLength).equals(id)) fail('made for a different key');

  return { publicKey };
}

// MARK: Assertion

/// The counter of an assertion, once it is shown to be signed by the install's key for
/// this app and this challenge. The caller checks the counter only ever goes up.
export function verifyAssertion({ assertion, clientDataHash, publicKey, appID }) {
  let object;
  try {
    object = decodeCBOR(assertion);
  } catch (error) {
    if (error instanceof AttestError) throw error;
    return fail('assertion is unreadable');
  }
  const { signature, authenticatorData } = object ?? {};
  if (!Buffer.isBuffer(signature) || !Buffer.isBuffer(authenticatorData)) fail('assertion is unreadable');
  const { counter } = header(authenticatorData, appID);
  // The Secure Enclave signs the nonce as a message, hashing it once more.
  const nonce = sha256(authenticatorData, Buffer.from(clientDataHash));
  let signed = false;
  try {
    signed = verify('sha256', nonce, { key: keyFromRawPoint(publicKey), dsaEncoding: 'der' }, signature);
  } catch (error) {
    if (error instanceof AttestError) throw error;
  }
  if (!signed) fail('not signed by this install');
  return { counter };
}
