#!/usr/bin/env node
// Writes test/fixtures/attest.json: attestations shaped like App Attest's, under a
// made-up root, so the checks in lib/attest.js can be tested without an iPhone.
// Needs `openssl` on the PATH. Run again only to change the fixture's shape:
//   node scripts/make-attest-fixture.mjs
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mintChallenge } from '../lib/challenge.js';
import { DEVELOPMENT, PRODUCTION, attestationAuthData, encodeCBOR, sha256 } from './attest-fixture-kit.mjs';

const APP_ID = 'TESTTEAM00.example.karui';
const SECRET = 'test-secret';
const work = mkdtempSync(join(tmpdir(), 'attest-fixture-'));
const at = (name) => join(work, name);
const openssl = (...args) => execFileSync('openssl', args, { stdio: ['ignore', 'pipe', 'pipe'] });
const der = (pemPath) => openssl('x509', '-in', pemPath, '-outform', 'DER');

// A moment after the certificates begin, which the tests pass as "now".
const now = new Date(Date.now() + 60_000);

// The made-up root and the authority under it.
openssl('ecparam', '-name', 'secp384r1', '-genkey', '-noout', '-out', at('root.key'));
writeFileSync(at('ca.cnf'), '[req]\ndistinguished_name=dn\n[dn]\n[ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign\nsubjectKeyIdentifier=hash\n');
openssl('req', '-x509', '-new', '-key', at('root.key'), '-sha384', '-days', '36500', '-subj', '/CN=Test App Attestation Root CA',
  '-config', at('ca.cnf'), '-extensions', 'ca', '-out', at('root.pem'));
openssl('ecparam', '-name', 'secp384r1', '-genkey', '-noout', '-out', at('ca.key'));
openssl('req', '-new', '-key', at('ca.key'), '-subj', '/CN=Test App Attestation CA 1', '-config', at('ca.cnf'), '-out', at('ca.csr'));
openssl('x509', '-req', '-in', at('ca.csr'), '-CA', at('root.pem'), '-CAkey', at('root.key'), '-CAcreateserial', '-sha384',
  '-days', '36500', '-extfile', at('ca.cnf'), '-extensions', 'ca', '-out', at('ca.pem'));

function device(name, environment) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  const keyId = sha256(point);
  const challenge = mintChallenge({ secret: SECRET, now, random: `fixture-${name}` });
  const authData = attestationAuthData({ appID: APP_ID, keyId, publicKey: point, environment });
  const nonce = sha256(authData, sha256(Buffer.from(challenge)));

  const privateKeyPEM = privateKey.export({ type: 'pkcs8', format: 'pem' });
  writeFileSync(at(`${name}.key`), privateKeyPEM);
  // The nonce goes in the certificate as Apple puts it: a sequence holding one tagged octet string.
  writeFileSync(at(`${name}.cnf`), `[leaf]\n1.2.840.113635.100.8.2=DER:3024a1220420${nonce.toString('hex')}\n`);
  openssl('req', '-new', '-key', at(`${name}.key`), '-subj', `/CN=${keyId.toString('hex')}`, '-config', at('ca.cnf'), '-out', at(`${name}.csr`));
  openssl('x509', '-req', '-in', at(`${name}.csr`), '-CA', at('ca.pem'), '-CAkey', at('ca.key'), '-CAcreateserial', '-sha256',
    '-days', '36500', '-extfile', at(`${name}.cnf`), '-extensions', 'leaf', '-out', at(`${name}.pem`));

  const attestation = encodeCBOR({
    fmt: 'apple-appattest',
    attStmt: { x5c: [der(at(`${name}.pem`)), der(at('ca.pem'))], receipt: Buffer.from('receipt') },
    authData,
  });
  return { keyId: keyId.toString('base64'), challenge, attestation: attestation.toString('base64'), privateKey: privateKeyPEM };
}

const fixture = {
  about: 'Made by scripts/make-attest-fixture.mjs under a made-up root. Not from any device.',
  appID: APP_ID,
  secret: SECRET,
  now: now.toISOString(),
  root: readFileSync(at('root.pem'), 'utf8'),
  production: device('production', PRODUCTION),
  development: device('development', DEVELOPMENT),
};
mkdirSync(new URL('../test/fixtures/', import.meta.url), { recursive: true });
writeFileSync(new URL('../test/fixtures/attest.json', import.meta.url), `${JSON.stringify(fixture, null, 2)}\n`);
rmSync(work, { recursive: true, force: true });
console.log('Wrote test/fixtures/attest.json');
