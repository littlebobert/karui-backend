import assert from 'node:assert/strict';
import { test } from 'node:test';
import { POST as proxy } from '../api/tinfoil/proxy/v1/decisions.js';
import { POST as chatProxy } from '../api/tinfoil/proxy/v1/chat/completions.js';
import { GET as routerAttestation } from '../api/tinfoil/router-attestation.js';
import { GET as enclaveAttestation } from '../api/tinfoil/attestation.js';
import { mintInvite } from '../lib/invites.js';
import { memoryStore } from '../lib/store.js';
import { MAX_SEALED_BYTES, ROUTER_ATTESTATION_URL } from '../lib/tinfoil.js';
import { mintToken } from '../lib/tokens.js';

const now = new Date('2026-12-04T10:00:00Z');
const env = { INVITE_SECRET: 's', TOKEN_SECRET: 't', TINFOIL_API_KEY: 'tinfoil-key', REVOKED_INVITES: '', REVOKED_INSTALLS: '' };
const { code: invite } = mintInvite({ name: 'Sam', secret: env.INVITE_SECRET });
const { token } = mintToken({ id: 'install-1', publicKey: 'key', secret: env.TOKEN_SECRET, now });
const router = 'https://router-0.tinfoil.sh';
// Sealed bytes: nothing this service could parse.
const sealed = Uint8Array.from([0, 1, 2, 250, 251, 252, 13, 10, 0, 255]);

function request({ credential = invite, enclave = router, body = sealed, headers = {} } = {}) {
  return new Request('https://example.test/api/tinfoil/proxy/v1/decisions', {
    method: 'POST',
    headers: {
      'content-type': 'application/octet-stream',
      'ehbp-encapsulated-key': 'abc123',
      ...(credential ? { authorization: `Bearer ${credential}` } : {}),
      ...(enclave ? { 'x-tinfoil-enclave-url': enclave } : {}),
      ...headers,
    },
    body,
  });
}

function tinfoil(status = 200, replyHeaders = { 'content-type': 'application/octet-stream', 'ehbp-response-nonce': 'nonce-1' }) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return new Response(Uint8Array.from([9, 8, 7, 200]), { status, headers: replyHeaders });
  };
  return { calls, fetch };
}

test('passes the sealed bytes to the router the app verified, with the Tinfoil key in place of the credential', async () => {
  const { calls, fetch } = tinfoil();
  const response = await proxy(request(), { env, fetch, now });
  assert.equal(response.status, 200);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), Uint8Array.from([9, 8, 7, 200]));
  assert.equal(response.headers.get('ehbp-response-nonce'), 'nonce-1');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${router}/v1/decisions`);
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(new Uint8Array(calls[0].init.body), sealed);
  assert.deepEqual(calls[0].init.headers, {
    authorization: 'Bearer tinfoil-key',
    'content-type': 'application/octet-stream',
    'ehbp-encapsulated-key': 'abc123',
  });
  assert.ok(!JSON.stringify(calls[0].init.headers).includes(invite));
});

test('asks nothing of Tinfoil without a credential that passes', async () => {
  const { calls, fetch } = tinfoil();
  for (const credential of [null, 'k1.made.up', 'k2.made.up']) {
    const response = await proxy(request({ credential }), { env, fetch, now });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('karui-error'), 'invalid');
    assert.deepEqual(await response.json(), { error: 'invalid' });
  }
  const revoked = await proxy(request({ credential: token }), { env: { ...env, REVOKED_INSTALLS: 'install-1' }, fetch, store: memoryStore(), now });
  assert.equal(revoked.status, 403);
  assert.equal(revoked.headers.get('karui-error'), 'revoked');
  assert.equal(calls.length, 0);
});

test('sends the key only to Tinfoil’s routers', async () => {
  const { calls, fetch } = tinfoil();
  const elsewhere = [
    null, 'not a url', 'https://example.com', 'http://router-0.tinfoil.sh', 'https://router-0.tinfoil.sh.example.com',
    'https://evil.tinfoil.sh', 'https://router-0.tinfoil.sh:8443', 'https://user@example.com/router-0.tinfoil.sh',
  ];
  for (const enclave of elsewhere) {
    const response = await proxy(request({ enclave }), { env, fetch, now });
    assert.equal(response.status, 400, String(enclave));
    assert.equal(response.headers.get('karui-error'), 'bad-request');
  }
  assert.equal(calls.length, 0);
  // A path on the header is dropped: the request always goes to /v1/decisions.
  await proxy(request({ enclave: 'https://inference.tinfoil.sh/v1/chat/completions?x=1' }), { env, fetch, now });
  assert.equal(calls[0].url, 'https://inference.tinfoil.sh/v1/decisions');
});

test('counts a token’s sorts against the same day as /api/sort, and refuses past the limit', async () => {
  const { calls, fetch } = tinfoil();
  const store = memoryStore();
  const limited = { ...env, DAILY_LIMIT_PER_INSTALL: '2' };
  for (let i = 0; i < 2; i += 1) {
    assert.equal((await proxy(request({ credential: token }), { env: limited, fetch, store, now })).status, 200);
  }
  assert.equal(store.counts.get('2026-12-04:install-1'), 2);
  assert.equal(store.counts.get('2026-12-04:all'), 2);
  const over = await proxy(request({ credential: token }), { env: limited, fetch, store, now });
  assert.equal(over.status, 429);
  assert.equal(over.headers.get('karui-error'), 'daily-limit');
  assert.equal(over.headers.get('karui-resets'), '2026-12-05T00:00:00.000Z');
  assert.deepEqual(await over.json(), { error: 'daily-limit', resets: '2026-12-05T00:00:00.000Z' });
  assert.equal(calls.length, 2);

  const busy = await proxy(request({ credential: token }), { env: { ...env, DAILY_LIMIT_TOTAL: '2' }, fetch, store, now });
  assert.equal(busy.status, 429);
  assert.equal(busy.headers.get('karui-error'), 'busy-today');
  assert.equal(calls.length, 2);
});

test('an invite is not counted, and a token needs the store', async () => {
  const { fetch } = tinfoil();
  const store = memoryStore();
  assert.equal((await proxy(request(), { env, fetch, store, now })).status, 200);
  assert.equal(store.counts.size, 0);
  const noStore = await proxy(request({ credential: token }), { env, fetch, store: null, now });
  assert.equal(noStore.status, 503);
  assert.equal(noStore.headers.get('karui-error'), 'not-configured');
  const down = await proxy(request({ credential: token }), { env, fetch, store: { countSort: async () => { throw new Error('down'); } }, now });
  assert.equal(down.status, 503);
  assert.equal(down.headers.get('karui-error'), 'store-unavailable');
});

test('refuses an empty or oversized body before counting it', async () => {
  const { calls, fetch } = tinfoil();
  const store = memoryStore();
  const big = await proxy(request({ credential: token, body: new Uint8Array(MAX_SEALED_BYTES + 1) }), { env, fetch, store, now });
  assert.equal(big.status, 413);
  assert.equal(big.headers.get('karui-error'), 'too-long');
  const empty = await proxy(request({ credential: token, body: new Uint8Array(0) }), { env, fetch, store, now });
  assert.equal(empty.status, 400);
  assert.equal(store.counts.size, 0);
  assert.equal(calls.length, 0);
});

test('says so when it has no Tinfoil key or Tinfoil can’t be reached, and passes Tinfoil’s own errors through', async () => {
  const { calls, fetch } = tinfoil();
  const unconfigured = await proxy(request(), { env: { ...env, TINFOIL_API_KEY: '' }, fetch, now });
  assert.equal(unconfigured.status, 503);
  assert.equal(unconfigured.headers.get('karui-error'), 'not-configured');
  assert.equal(calls.length, 0);

  const unreachable = await proxy(request(), { env, fetch: async () => { throw new Error('timeout'); }, now });
  assert.equal(unreachable.status, 504);
  assert.equal(unreachable.headers.get('karui-error'), 'model-unavailable');

  const upstream = await proxy(request(), { env, fetch: tinfoil(429).fetch, now });
  assert.equal(upstream.status, 429);
  assert.equal(upstream.headers.get('karui-error'), null);
});

test('the chat route passes sealed bytes to the router’s chat completions, counted like a sort', async () => {
  const store = memoryStore();
  const { calls, fetch } = tinfoil();
  const response = await chatProxy(request({ credential: token }), { env, fetch, store, now });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('ehbp-response-nonce'), 'nonce-1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${router}/v1/chat/completions`);
  assert.deepEqual(new Uint8Array(calls[0].init.body), sealed);
  assert.equal(calls[0].init.headers.authorization, 'Bearer tinfoil-key');

  const limited = { ...env, DAILY_LIMIT_PER_INSTALL: '1' };
  const refused = await chatProxy(request({ credential: token }), { env: limited, fetch, store, now });
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get('karui-error'), 'daily-limit');
  assert.equal(calls.length, 1);

  const elsewhere = await chatProxy(request({ enclave: 'https://evil.example/v1' }), { env, fetch, now });
  assert.equal(elsewhere.status, 400);
  assert.equal(calls.length, 1);
});

test('relays the router attestation with the router’s name', async () => {
  const { calls, fetch } = tinfoil(200, { 'content-type': 'application/json', 'tinfoil-router-host': 'router-3.tinfoil.sh' });
  const response = await routerAttestation(new Request('https://example.test/api/tinfoil/router-attestation?nonce=ab12&exclude=router-1.tinfoil.sh'), { fetch });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('tinfoil-router-host'), 'router-3.tinfoil.sh');
  assert.equal(response.headers.get('content-type'), 'application/json');
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), Uint8Array.from([9, 8, 7, 200]));
  assert.equal(calls[0].url, `${ROUTER_ATTESTATION_URL}?nonce=ab12&exclude=router-1.tinfoil.sh`);
});

test('relays one enclave’s attestation, and only from Tinfoil’s routers', async () => {
  const { calls, fetch } = tinfoil();
  const ask = (query) => enclaveAttestation(new Request(`https://example.test/api/tinfoil/.well-known/tinfoil-attestation?${query}`), { fetch });
  const response = await ask('nonce=ab12&enclave=router-3.tinfoil.sh');
  assert.equal(response.status, 200);
  assert.equal(calls[0].url, 'https://router-3.tinfoil.sh/.well-known/tinfoil-attestation?nonce=ab12');
  for (const query of ['nonce=ab12&enclave=example.com', 'nonce=ab12', 'nonce=ab12%26x&enclave=router-3.tinfoil.sh', 'enclave=router-3.tinfoil.sh', 'nonce=ab12&enclave=router-3.tinfoil.sh/x']) {
    assert.equal((await ask(query)).status, 400, query);
  }
  assert.equal(calls.length, 1);
});
