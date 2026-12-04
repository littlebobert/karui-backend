import { authorize, spend } from '../lib/auth.js';
import { decide, MAX_PROMPT_LENGTH } from '../lib/decide.js';
import { storeFrom } from '../lib/store.js';

/// POST /api/sort with `Authorization: Bearer <token or invite code>` and
/// `{ "prompt": "…" }`. Answers `{ category, probabilities }`.
///
/// A token (what /api/register gives an iPhone) is counted: each install gets so many
/// sorts a day, and so does everyone together. An invite is not. Only the status, the
/// install's or invite's ID, and the time taken are logged, never the notification.
export async function POST(request, {
  env = process.env, fetch = globalThis.fetch, store = storeFrom(env, fetch), now = new Date(),
} = {}) {
  const started = Date.now();
  const asker = authorize(request, { env, now });
  const { who, install } = asker;
  if (asker.error) return reply(asker.status, { error: asker.error }, started, who);
  if (!env.AI_GATEWAY_API_KEY) return reply(503, { error: 'not-configured' }, started, who);

  let prompt;
  try {
    ({ prompt } = await request.json());
  } catch {
    return reply(400, { error: 'bad-request' }, started, who);
  }
  if (typeof prompt !== 'string' || !prompt.trim()) return reply(400, { error: 'bad-request' }, started, who);
  if (prompt.length > MAX_PROMPT_LENGTH) return reply(413, { error: 'too-long' }, started, who);

  if (install) {
    const refusal = await spend(install, { env, store, now });
    if (refusal) return reply(refusal.status, refusal.body, started, who);
  }

  let outcome;
  try {
    outcome = await decide(prompt, { key: env.AI_GATEWAY_API_KEY, fetch });
  } catch {
    return reply(504, { error: 'model-unavailable' }, started, who);
  }
  if (outcome.status === 429) return reply(429, { error: 'busy' }, started, who);
  if (outcome.status) return reply(502, { error: 'model-unavailable' }, started, who);
  if (!outcome.result) return reply(502, { error: 'unreadable' }, started, who);
  if (outcome.result.refused) return reply(200, { refused: true }, started, who);
  return reply(200, outcome.result, started, who);
}

function reply(status, body, started, who) {
  console.log(`sort ${status} ${who} ${Date.now() - started}ms`);
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
}
