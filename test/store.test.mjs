import assert from 'node:assert/strict';
import { test } from 'node:test';
import { day, memoryStore, storeFrom, upstashStore } from '../lib/store.js';

/// A stand-in for Upstash's REST API: answers each command from `answers`, in order.
function upstash(answers) {
  const calls = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, authorization: init.headers.authorization, body });
    const answer = answers.shift();
    if (answer instanceof Response) return answer;
    return new Response(JSON.stringify(Array.isArray(answer) ? answer.map((result) => ({ result })) : { result: answer }));
  };
  return { calls, store: upstashStore({ url: 'https://store.example/', token: 'store-token', fetch }) };
}

test('a sort is counted for the install and for everyone in one round trip', async () => {
  const { calls, store } = upstash([[3, 1, 40, 1]]);
  assert.deepEqual(await store.countSort({ install: 'abc', dayKey: '2026-12-02', installLimit: 300 }), { install: 3, total: 40 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://store.example/pipeline');
  assert.equal(calls[0].authorization, 'Bearer store-token');
  assert.deepEqual(calls[0].body.map((command) => command.slice(0, 2)), [
    ['INCR', 'sorts:2026-12-02:abc'], ['EXPIRE', 'sorts:2026-12-02:abc'], ['INCR', 'sorts:2026-12-02:all'], ['EXPIRE', 'sorts:2026-12-02:all'],
  ]);
});

test('a sort past the install’s limit is taken back off everyone’s count', async () => {
  const { calls, store } = upstash([[301, 1, 41, 1], 40]);
  assert.deepEqual(await store.countSort({ install: 'abc', dayKey: '2026-12-02', installLimit: 300 }), { install: 301, total: 40 });
  assert.deepEqual(calls[1].body, ['DECR', 'sorts:2026-12-02:all']);
  assert.equal(calls[1].url, 'https://store.example');
});

test('a challenge is claimed once', async () => {
  const { calls, store } = upstash(['OK', null]);
  assert.equal(await store.claimChallenge('random', 59.2), true);
  assert.equal(await store.claimChallenge('random', 59.2), false);
  assert.deepEqual(calls[0].body, ['SET', 'challenge:random', '1', 'NX', 'EX', 60]);
});

test('an install registers while there is room, and again whenever it likes', async () => {
  const { calls, store } = upstash([[1, 10], [0, 10], [1, 11], 1]);
  assert.equal(await store.registerInstall('new', 10), true);
  assert.equal(await store.registerInstall('known', 10), true);
  assert.equal(await store.registerInstall('late', 10), false);
  assert.deepEqual(calls[3].body, ['SREM', 'installs', 'late']);
});

test('an App Attest counter only goes up', async () => {
  const { store } = upstash([null, 'OK', '4', '4', 'OK']);
  assert.equal(await store.advanceCounter('abc', 4), true);
  assert.equal(await store.advanceCounter('abc', 4), false);
  assert.equal(await store.advanceCounter('abc', 5), true);
});

test('a store that fails says so by throwing', async () => {
  await assert.rejects(upstash([new Response('no', { status: 500 })]).store.claimChallenge('x', 60));
  await assert.rejects(upstash([new Response(JSON.stringify({ error: 'ERR' }))]).store.claimChallenge('x', 60));
  await assert.rejects(upstash([new Response(JSON.stringify([{ result: 1 }, { error: 'ERR' }]))]).store.registerInstall('x', 1));
});

test('the store comes from the environment, under either pair of names', () => {
  assert.equal(storeFrom({}), null);
  assert.ok(storeFrom({ UPSTASH_REDIS_REST_URL: 'https://a', UPSTASH_REDIS_REST_TOKEN: 't' }));
  assert.ok(storeFrom({ KV_REST_API_URL: 'https://a', KV_REST_API_TOKEN: 't' }));
});

test('a day is a UTC day', () => {
  const { key, resets } = day(new Date('2026-12-31T23:59:59Z'));
  assert.equal(key, '2026-12-31');
  assert.equal(resets.toISOString(), '2027-01-01T00:00:00.000Z');
});

test('the in-memory store behaves the same way', async () => {
  const store = memoryStore();
  assert.deepEqual(await store.countSort({ install: 'a', dayKey: 'd', installLimit: 1 }), { install: 1, total: 1 });
  assert.deepEqual(await store.countSort({ install: 'a', dayKey: 'd', installLimit: 1 }), { install: 2, total: 1 });
  assert.deepEqual(await store.countSort({ install: 'b', dayKey: 'd', installLimit: 1 }), { install: 1, total: 2 });
  assert.equal(await store.claimChallenge('c'), true);
  assert.equal(await store.claimChallenge('c'), false);
  assert.equal(await store.registerInstall('a', 1), true);
  assert.equal(await store.registerInstall('a', 1), true);
  assert.equal(await store.registerInstall('b', 1), false);
  assert.equal(await store.advanceCounter('a', 2), true);
  assert.equal(await store.advanceCounter('a', 2), false);
});
