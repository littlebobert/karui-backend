import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AttestError, challengeHash, decodeCBOR, verifyAssertion, verifyAttestation } from '../lib/attest.js';
import { encodeCBOR, makeAssertion } from '../scripts/attest-fixture-kit.mjs';

// Attestations shaped like App Attest's under a made-up root; see scripts/make-attest-fixture.mjs.
const fixture = JSON.parse(readFileSync(new URL('./fixtures/attest.json', import.meta.url), 'utf8'));
const now = new Date(fixture.now);

function attestation(device = fixture.production, changes = {}) {
  return {
    attestation: Buffer.from(device.attestation, 'base64'), keyId: Buffer.from(device.keyId, 'base64'),
    clientDataHash: challengeHash(device.challenge), appID: fixture.appID, root: fixture.root, now, ...changes,
  };
}
const refused = (changes, device) => {
  try {
    verifyAttestation(attestation(device, changes));
  } catch (error) {
    assert.ok(error instanceof AttestError, String(error));
    return error.message;
  }
  return 'accepted';
};

test('an attestation for this app, key and challenge gives the key', () => {
  const { publicKey } = verifyAttestation(attestation());
  assert.equal(publicKey.length, 65);
  assert.equal(publicKey[0], 4);
});

test('an attestation for anything else is refused', () => {
  assert.equal(refused({ clientDataHash: challengeHash('another challenge') }), 'made for a different challenge');
  assert.equal(refused({ appID: 'TESTTEAM00.example.other' }), 'made by a different app');
  assert.equal(refused({ keyId: Buffer.alloc(32, 1) }), 'made for a different key');
  assert.equal(refused({ now: new Date('2300-01-01') }), 'certificate is outside its dates');
  assert.equal(refused({ now: new Date('2020-01-01') }), 'certificate is outside its dates');
});

test('a certificate chain that does not reach the root is refused', () => {
  // Left to its default, the root is Apple's, which never signed the made-up chain.
  assert.equal(refused({ root: undefined }), 'certificate chain does not reach the root');
  // Another device's certificate with this device's data.
  const mine = decodeCBOR(Buffer.from(fixture.production.attestation, 'base64'));
  const theirs = decodeCBOR(Buffer.from(fixture.development.attestation, 'base64'));
  const swapped = encodeCBOR({ fmt: mine.fmt, attStmt: { x5c: theirs.attStmt.x5c, receipt: mine.attStmt.receipt }, authData: mine.authData });
  assert.equal(refused({ attestation: swapped }), 'made for a different challenge');
  // The authority's certificate alone, with no key certificate under it.
  const short = encodeCBOR({ fmt: mine.fmt, attStmt: { x5c: [mine.attStmt.x5c[1]] }, authData: mine.authData });
  assert.equal(refused({ attestation: short }), 'certificate chain is missing');
});

test('a development build is refused unless the deployment allows it', () => {
  assert.equal(refused({}, fixture.development), 'made by a development build');
  assert.equal(verifyAttestation(attestation(fixture.development, { allowDevelopment: true })).publicKey.length, 65);
});

test('what is not an attestation is refused, not crashed on', () => {
  for (const junk of [Buffer.from('not cbor at all'), Buffer.alloc(0), Buffer.from([0xbf, 0xff]), Buffer.from([0x5a, 0xff, 0xff, 0xff, 0xff, 1])]) {
    assert.notEqual(refused({ attestation: junk }), 'accepted');
  }
  assert.equal(refused({ attestation: encodeCBOR({ fmt: 'packed', attStmt: {}, authData: Buffer.alloc(40) }) }), 'not an App Attest attestation');
  assert.equal(refused({ attestation: encodeCBOR({ fmt: 'apple-appattest', attStmt: { x5c: [Buffer.from('a'), Buffer.from('b')] }, authData: Buffer.alloc(40) }) }), 'certificate chain is unreadable');
});

test('an assertion signed by the install for this challenge gives its counter', () => {
  const { publicKey } = verifyAttestation(attestation());
  const signed = (changes = {}) => Buffer.from(makeAssertion({
    privateKeyPEM: fixture.production.privateKey, appID: fixture.appID, challenge: 'renew-1', counter: 5, ...changes,
  }), 'base64');
  const check = (assertion, changes = {}) => verifyAssertion({ assertion, clientDataHash: challengeHash('renew-1'), publicKey, appID: fixture.appID, ...changes });

  assert.deepEqual(check(signed()), { counter: 5 });
  assert.throws(() => check(signed({ challenge: 'renew-2' })), /not signed by this install/);
  assert.throws(() => check(signed({ privateKeyPEM: fixture.development.privateKey })), /not signed by this install/);
  assert.throws(() => check(signed({ appID: 'TESTTEAM00.example.other' })), /made by a different app/);
  assert.throws(() => check(Buffer.from('junk')), AttestError);
  assert.throws(() => check(signed(), { publicKey: Buffer.alloc(65) }), AttestError);
});
