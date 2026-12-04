import { authorize, spend } from '../../../../lib/auth.js';
import { storeFrom } from '../../../../lib/store.js';
import { enclaveOrigin, MAX_SEALED_BYTES, relayed, TIMEOUT } from '../../../../lib/tinfoil.js';

/// POST /api/tinfoil/proxy/v1/decisions with `Authorization: Bearer <token or invite
/// code>`, `X-Tinfoil-Enclave-Url` naming the Tinfoil router the app verified, and a
/// body the app sealed to that router's key. Karui Cloud's private route.
///
/// The credential is checked and the sort counted exactly as /api/sort does, against
/// the same day's allowance. Then the install's credential is swapped for the Tinfoil
/// key and the bytes go on as they came. This service can't read them, or the answer:
/// it sees their sizes, the time, and whose they are. Refusals of its own also carry
/// `Karui-Error` (and `Karui-Resets`), for a client that only reads sealed bodies.
export async function POST(request, {
  env = process.env, fetch = globalThis.fetch, store = storeFrom(env, fetch), now = new Date(),
} = {}) {
  const started = Date.now();
  const asker = authorize(request, { env, now });
  const { who } = asker;
  if (asker.error) return refuse(asker.status, { error: asker.error }, started, who);
  if (!env.TINFOIL_API_KEY) return refuse(503, { error: 'not-configured' }, started, who);

  const origin = enclaveOrigin(request.headers.get('x-tinfoil-enclave-url'));
  if (!origin) return refuse(400, { error: 'bad-request' }, started, who);
  if (Number(request.headers.get('content-length')) > MAX_SEALED_BYTES) return refuse(413, { error: 'too-long' }, started, who);
  let body;
  try {
    body = await request.arrayBuffer();
  } catch {
    return refuse(400, { error: 'bad-request' }, started, who);
  }
  if (body.byteLength === 0) return refuse(400, { error: 'bad-request' }, started, who);
  if (body.byteLength > MAX_SEALED_BYTES) return refuse(413, { error: 'too-long' }, started, who);

  if (asker.install) {
    const refusal = await spend(asker.install, { env, store, now });
    if (refusal) return refuse(refusal.status, refusal.body, started, who);
  }

  const headers = { authorization: `Bearer ${env.TINFOIL_API_KEY}` };
  for (const name of ['content-type', 'accept', 'ehbp-encapsulated-key']) {
    const value = request.headers.get(name);
    if (value) headers[name] = value;
  }
  let upstream;
  try {
    upstream = await fetch(`${origin}/v1/decisions`, { method: 'POST', headers, body, signal: AbortSignal.timeout(TIMEOUT) });
  } catch {
    return refuse(504, { error: 'model-unavailable' }, started, who);
  }
  log(upstream.status, started, who);
  return relayed(upstream, ['ehbp-response-nonce']);
}

function refuse(status, body, started, who) {
  log(status, started, who);
  const headers = { 'cache-control': 'no-store', 'karui-error': body.error };
  if (body.resets) headers['karui-resets'] = body.resets;
  return Response.json(body, { status, headers });
}

function log(status, started, who) {
  console.log(`tinfoil ${status} ${who} ${Date.now() - started}ms`);
}
