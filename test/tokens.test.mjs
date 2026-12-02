import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkChallenge, mintChallenge } from '../lib/challenge.js';
import { checkInvite, mintInvite } from '../lib/invites.js';
import { checkToken, installID, isToken, mintToken } from '../lib/tokens.js';

const secret = 'token-secret';
const now = new Date('2026-12-02T00:00:00Z');
const publicKey = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]);
const later = (days) => new Date(now.getTime() + days * 24 * 3600 * 1000);

test('a token names its install, carries its key, and lasts 30 days', () => {
  const { token, expires } = mintToken({ id: 'install-1', publicKey, secret, now });
  assert.ok(isToken(token));
  const checked = checkToken(token, { secret, now: later(29) });
  assert.equal(checked.id, 'install-1');
  assert.deepEqual(checked.publicKey, publicKey);
  assert.equal(checked.expires, expires);
  assert.equal(expires, Math.floor(later(30).getTime() / 1000));
});

test('a token past its end works only where a renewal allows it', () => {
  const { token } = mintToken({ id: 'install-1', publicKey, secret, now });
  assert.deepEqual(checkToken(token, { secret, now: later(31) }), { error: 'expired' });
  assert.equal(checkToken(token, { secret, now: later(31), allowExpired: true }).id, 'install-1');
});

test('an altered, foreign, or revoked token does not work', () => {
  const { token } = mintToken({ id: 'install-1', publicKey, secret, now });
  const [prefix, payload, signature] = token.split('.');
  const forged = Buffer.from(JSON.stringify({ i: 'install-2', k: '', t: 0, e: 9e9 })).toString('base64url');
  assert.deepEqual(checkToken(`${prefix}.${forged}.${signature}`, { secret, now }), { error: 'invalid' });
  assert.deepEqual(checkToken(`${prefix}.${payload}.x`, { secret, now }), { error: 'invalid' });
  assert.deepEqual(checkToken(token, { secret: 'another', now }), { error: 'invalid' });
  assert.deepEqual(checkToken(token, { secret, now, revoked: 'install-9, install-1' }), { error: 'revoked' });
  assert.deepEqual(checkToken(token, { secret, now, revoked: 'install-1', allowExpired: true }), { error: 'revoked' });
  assert.deepEqual(checkToken(token, { secret: '', now }), { error: 'not-configured' });
});

test('an invite is not a token, and a token is not an invite', () => {
  const { code } = mintInvite({ name: 'Sam', secret });
  const { token } = mintToken({ id: 'install-1', publicKey, secret, now });
  assert.equal(isToken(code), false);
  assert.deepEqual(checkToken(code, { secret, now }), { error: 'invalid' });
  assert.deepEqual(checkInvite(token, { secret }), { error: 'invalid' });
});

test('an install is named after the start of its key ID', () => {
  const keyId = Buffer.from('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f', 'hex');
  assert.equal(installID(keyId), Buffer.from('000102030405060708', 'hex').toString('base64url'));
});

test('a challenge is good for five minutes and only as it was made', () => {
  const challenge = mintChallenge({ secret, now });
  const minutes = (count) => new Date(now.getTime() + count * 60_000);
  assert.equal(checkChallenge(challenge, { secret, now: minutes(4) }).secondsLeft, 60);
  assert.deepEqual(checkChallenge(challenge, { secret, now: minutes(5) }), { error: 'expired' });
  assert.deepEqual(checkChallenge(challenge, { secret: 'another', now }), { error: 'invalid' });
  const [prefix, , random, signature] = challenge.split('.');
  assert.deepEqual(checkChallenge(`${prefix}.9999999999.${random}.${signature}`, { secret, now }), { error: 'invalid' });
  assert.deepEqual(checkChallenge('nonsense', { secret, now }), { error: 'invalid' });
  assert.notEqual(checkChallenge(mintChallenge({ secret, now }), { secret, now }).id, checkChallenge(challenge, { secret, now }).id);
});
