import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { POST as challengeRoute } from '../api/challenge.js';
import { POST as register } from '../api/register.js';
import { POST as renew } from '../api/renew.js';
import { POST as sort } from '../api/sort.js';
import { checkChallenge, mintChallenge } from '../lib/challenge.js';
import { mintInvite } from '../lib/invites.js';
import { memoryStore } from '../lib/store.js';
import { checkToken } from '../lib/tokens.js';
import { makeAssertion } from '../scripts/attest-fixture-kit.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/attest.json', import.meta.url), 'utf8'));
const now = new Date(fixture.now);
const env = {
  TOKEN_SECRET: fixture.secret, APP_ID: fixture.appID, INVITE_SECRET: 'invite-secret', AI_GATEWAY_API_KEY: 'gateway-key',
  DAILY_LIMIT_PER_INSTALL: '3', DAILY_LIMIT_TOTAL: '5', MAX_INSTALLS: '2',
};
const answer = { answers: [{ type: 'choice', choice: 'Neutral', probabilities: [{ value: 'Neutral', probability: 1 }] }] };

function post(path, body, bearer) {
  return new Request(`https://example.test/api/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify(body),
  });
}
function gateway() {
  const calls = [];
  return { calls, fetch: async (url) => { calls.push(url); return new Response(JSON.stringify(answer)); } };
}
const registration = (device = fixture.production) => ({ keyId: device.keyId, attestation: device.attestation, challenge: device.challenge });
const options = (store, more = {}) => ({ env, store, now, root: fixture.root, ...more });

async function registered(store = memoryStore(), more = {}) {
  const response = await register(post('register', registration()), options(store, more));
  assert.equal(response.status, 200);
  return { store, ...(await response.json()) };
}

test('a challenge comes signed and good for five minutes', async () => {
  const response = await challengeRoute(post('challenge', {}), { env, now });
  assert.equal(response.status, 200);
  assert.equal(checkChallenge((await response.json()).challenge, { secret: env.TOKEN_SECRET, now }).secondsLeft, 300);
  assert.equal((await challengeRoute(post('challenge', {}), { env: {}, now })).status, 503);
});

test('an attested iPhone gets a token for 30 days and its daily limit', async () => {
  const { token, expires, dailyLimit, store } = await registered();
  const checked = checkToken(token, { secret: env.TOKEN_SECRET, now });
  assert.equal(checked.expires, expires);
  assert.equal(expires, Math.floor(now.getTime() / 1000) + 30 * 24 * 3600);
  assert.equal(dailyLimit, 3);
  assert.deepEqual([...store.installs], [checked.id]);
});

test('registering is refused without a real attestation, a fresh challenge, or room', async () => {
  const status = async (body, store = memoryStore(), more = {}) => {
    const response = await register(post('register', body), options(store, more));
    return `${response.status} ${(await response.json()).error}`;
  };
  assert.equal(await status({ ...registration(), challenge: mintChallenge({ secret: env.TOKEN_SECRET, now }) }), '401 attestation-failed');
  assert.equal(await status(registration(fixture.development)), '401 attestation-failed');
  assert.equal(await status(registration(), memoryStore(), { root: undefined }), '401 attestation-failed');
  assert.equal(await status(registration(), memoryStore(), { now: new Date(now.getTime() + 6 * 60_000) }), '401 bad-challenge');
  assert.equal(await status({ ...registration(), challenge: 'made-up' }), '401 bad-challenge');
  assert.equal(await status({ keyId: 'short', attestation: 'x', challenge: 'y' }), '400 bad-request');
  assert.equal(await status({}), '400 bad-request');

  // The same attestation again: its challenge was used.
  const { store } = await registered();
  assert.equal(await status(registration(), store), '401 bad-challenge');

  // No room: two installs are registered already.
  const full = memoryStore();
  full.installs.add('one').add('two');
  assert.equal(await status(registration(), full), '403 full');

  const broken = { ...memoryStore(), claimChallenge: async () => { throw new Error('down'); } };
  assert.equal(await status(registration(), broken), '503 store-unavailable');
  assert.equal((await register(post('register', registration()), { env: { ...env, APP_ID: '' }, store: memoryStore(), now })).status, 503);
  assert.equal((await register(post('register', registration()), { env, store: null, now })).status, 503);
});

test('a development build registers where the deployment allows it', async () => {
  const response = await register(post('register', registration(fixture.development)),
    { ...options(memoryStore()), env: { ...env, ALLOW_DEVELOPMENT_ATTEST: '1' } });
  assert.equal(response.status, 200);
});

test('a token sorts up to the install’s daily limit, then waits for tomorrow', async () => {
  const { token, store } = await registered();
  const { calls, fetch } = gateway();
  for (let count = 0; count < 3; count += 1) {
    const response = await sort(post('sort', { prompt: 'p' }, token), { env, fetch, store, now });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).category, 'Neutral');
  }
  const over = await sort(post('sort', { prompt: 'p' }, token), { env, fetch, store, now });
  assert.equal(over.status, 429);
  assert.deepEqual(await over.json(), { error: 'daily-limit', resets: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString() });
  assert.equal(calls.length, 3);

  const tomorrow = new Date(now.getTime() + 24 * 3600 * 1000);
  assert.equal((await sort(post('sort', { prompt: 'p' }, token), { env, fetch, store, now: tomorrow })).status, 200);
});

test('everyone together has a daily limit too', async () => {
  const { token, store } = await registered();
  const { calls, fetch } = gateway();
  store.counts.set(`${now.toISOString().slice(0, 10)}:all`, 5);
  const response = await sort(post('sort', { prompt: 'p' }, token), { env, fetch, store, now });
  assert.equal(response.status, 429);
  assert.equal((await response.json()).error, 'busy-today');
  assert.equal(calls.length, 0);
});

test('a token that is expired, revoked, or uncountable never reaches the model', async () => {
  const { token, store } = await registered();
  const { id } = checkToken(token, { secret: env.TOKEN_SECRET, now });
  const { calls, fetch } = gateway();
  const status = async (more) => {
    const response = await sort(post('sort', { prompt: 'p' }, token), { env, fetch, store, now, ...more });
    return `${response.status} ${(await response.json()).error}`;
  };
  assert.equal(await status({ now: new Date(now.getTime() + 31 * 24 * 3600 * 1000) }), '401 expired');
  assert.equal(await status({ env: { ...env, REVOKED_INSTALLS: id } }), '403 revoked');
  assert.equal(await status({ env: { ...env, TOKEN_SECRET: 'rotated' } }), '401 invalid');
  assert.equal(await status({ env: { ...env, TOKEN_SECRET: '' } }), '503 not-configured');
  assert.equal(await status({ store: null }), '503 not-configured');
  assert.equal(await status({ store: { countSort: async () => { throw new Error('down'); } } }), '503 store-unavailable');
  assert.equal(calls.length, 0);
  // A prompt that is turned away isn't counted.
  assert.equal((await sort(post('sort', { prompt: ' ' }, token), { env, fetch, store, now })).status, 400);
  assert.equal(store.counts.size, 0);
});

test('an invite still sorts, uncounted and with no store at all', async () => {
  const { code } = mintInvite({ name: 'Sam', secret: env.INVITE_SECRET });
  const { calls, fetch } = gateway();
  for (let count = 0; count < 6; count += 1) {
    assert.equal((await sort(post('sort', { prompt: 'p' }, code), { env, fetch, store: null, now })).status, 200);
  }
  assert.equal(calls.length, 6);
});

test('the install’s key renews its token, even after the token ran out', async () => {
  const { token, store } = await registered();
  const later = new Date(now.getTime() + 40 * 24 * 3600 * 1000);
  const challenge = mintChallenge({ secret: env.TOKEN_SECRET, now: later });
  const assertion = (changes = {}) => makeAssertion({ privateKeyPEM: fixture.production.privateKey, appID: fixture.appID, challenge, counter: 1, ...changes });
  const call = async (body, bearer = token, more = {}) => {
    const response = await renew(post('renew', body, bearer), { env, store, now: later, ...more });
    return { status: response.status, ...(await response.json()) };
  };

  assert.deepEqual(await call({ challenge, assertion: assertion({ privateKeyPEM: fixture.development.privateKey }) }), { status: 401, error: 'assertion-failed' });
  assert.deepEqual(await call({ challenge, assertion: assertion({ challenge: 'another' }) }), { status: 401, error: 'assertion-failed' });
  assert.deepEqual(await call({ challenge, assertion: assertion() }, 'k2.a.b'), { status: 401, error: 'invalid' });
  assert.deepEqual(await call({ challenge }), { status: 400, error: 'bad-request' });

  const renewed = await call({ challenge, assertion: assertion() });
  assert.equal(renewed.status, 200);
  const before = checkToken(token, { secret: env.TOKEN_SECRET, now: later, allowExpired: true });
  const after = checkToken(renewed.token, { secret: env.TOKEN_SECRET, now: later });
  assert.equal(after.id, before.id);
  assert.deepEqual(after.publicKey, before.publicKey);
  assert.equal(after.expires, Math.floor(later.getTime() / 1000) + 30 * 24 * 3600);

  // The same challenge again, then a fresh one with a counter that didn't move.
  assert.deepEqual(await call({ challenge, assertion: assertion() }), { status: 401, error: 'bad-challenge' });
  const second = mintChallenge({ secret: env.TOKEN_SECRET, now: later });
  assert.deepEqual(await call({ challenge: second, assertion: assertion({ challenge: second, counter: 1 }) }), { status: 401, error: 'assertion-failed' });
  assert.equal((await call({ challenge: mintChallenge({ secret: env.TOKEN_SECRET, now: later }), assertion: '' })).status, 401);

  const third = mintChallenge({ secret: env.TOKEN_SECRET, now: later });
  const { id } = before;
  assert.deepEqual(await call({ challenge: third, assertion: assertion({ challenge: third, counter: 2 }) }, token, { env: { ...env, REVOKED_INSTALLS: id } }), { status: 403, error: 'revoked' });
  assert.equal((await call({ challenge: third, assertion: assertion({ challenge: third, counter: 2 }) })).status, 200);
});
