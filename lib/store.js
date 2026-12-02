/// What this service remembers, in Upstash Redis over its REST API: how many sorts
/// each install and everyone together have asked for today, which installs have
/// registered, which challenges were used, and each install's App Attest counter.
/// Never a notification, a prompt or an answer.
///
/// `memoryStore()` is the same thing in memory, for tests and for running locally.

const COUNT_TTL_SECONDS = 2 * 24 * 3600;
const COUNTER_TTL_SECONDS = 120 * 24 * 3600;

/// The store this deployment is set up with, or null when it has none.
export function storeFrom(env, fetch = globalThis.fetch) {
  const url = env.UPSTASH_REDIS_REST_URL ?? env.KV_REST_API_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN ?? env.KV_REST_API_TOKEN;
  return url && token ? upstashStore({ url, token, fetch }) : null;
}

/// The UTC day a moment falls in, and when that day ends.
export function day(now = new Date()) {
  const key = now.toISOString().slice(0, 10);
  const resets = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return { key, resets };
}

export function upstashStore({ url, token, fetch = globalThis.fetch, timeout = 3_000 }) {
  const base = url.replace(/\/+$/, '');
  async function post(path, body) {
    const response = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) throw new Error(`store answered ${response.status}`);
    return response.json();
  }
  async function command(...parts) {
    const reply = await post('', parts);
    if (reply.error) throw new Error('store refused a command');
    return reply.result;
  }
  async function pipeline(commands) {
    const replies = await post('/pipeline', commands);
    if (!Array.isArray(replies) || replies.some((reply) => reply.error)) throw new Error('store refused a command');
    return replies.map((reply) => reply.result);
  }

  return {
    /// Counts one sort for the install and for everyone. A sort past the install's
    /// own limit isn't held against everyone else.
    async countSort({ install, dayKey, installLimit }) {
      const installKey = `sorts:${dayKey}:${install}`;
      const totalKey = `sorts:${dayKey}:all`;
      const [installCount, , totalCount] = await pipeline([
        ['INCR', installKey], ['EXPIRE', installKey, COUNT_TTL_SECONDS],
        ['INCR', totalKey], ['EXPIRE', totalKey, COUNT_TTL_SECONDS],
      ]);
      if (installCount > installLimit) {
        await command('DECR', totalKey).catch(() => {});
        return { install: installCount, total: totalCount - 1 };
      }
      return { install: installCount, total: totalCount };
    },

    /// True the first time a challenge is used, false after.
    async claimChallenge(id, ttlSeconds) {
      return (await command('SET', `challenge:${id}`, '1', 'NX', 'EX', Math.max(1, Math.ceil(ttlSeconds)))) === 'OK';
    },

    /// Whether the install is registered: already, or now, while there is room.
    async registerInstall(id, maxInstalls) {
      const [added, count] = await pipeline([['SADD', 'installs', id], ['SCARD', 'installs']]);
      if (added === 1 && count > maxInstalls) {
        await command('SREM', 'installs', id);
        return false;
      }
      return true;
    },

    /// Whether an App Attest counter is higher than the last one seen for the install;
    /// when it is, it becomes the last one seen.
    async advanceCounter(id, counter) {
      const key = `counter:${id}`;
      const last = await command('GET', key);
      if (last !== null && counter <= Number(last)) return false;
      await command('SET', key, String(counter), 'EX', COUNTER_TTL_SECONDS);
      return true;
    },
  };
}

export function memoryStore() {
  const counts = new Map();
  const challenges = new Set();
  const installs = new Set();
  const counters = new Map();
  return {
    counts, installs,
    async countSort({ install, dayKey, installLimit }) {
      const bump = (key) => counts.set(key, (counts.get(key) ?? 0) + 1).get(key);
      const installCount = bump(`${dayKey}:${install}`);
      if (installCount > installLimit) return { install: installCount, total: counts.get(`${dayKey}:all`) ?? 0 };
      return { install: installCount, total: bump(`${dayKey}:all`) };
    },
    async claimChallenge(id) {
      if (challenges.has(id)) return false;
      challenges.add(id);
      return true;
    },
    async registerInstall(id, maxInstalls) {
      if (installs.has(id)) return true;
      if (installs.size >= maxInstalls) return false;
      installs.add(id);
      return true;
    },
    async advanceCounter(id, counter) {
      if (counters.has(id) && counter <= counters.get(id)) return false;
      counters.set(id, counter);
      return true;
    },
  };
}
