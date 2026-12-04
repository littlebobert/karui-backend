import { json } from '../../lib/limits.js';
import { isTinfoilHost, relayed, TIMEOUT } from '../../lib/tinfoil.js';

/// GET /api/tinfoil/.well-known/tinfoil-attestation?nonce=…&enclave=… (vercel.json
/// routes it here): passes on one Tinfoil enclave's attestation for the app to check.
/// Only Tinfoil's routers are asked, so this can't be pointed anywhere else.
export async function GET(request, { fetch = globalThis.fetch } = {}) {
  const { searchParams } = new URL(request.url);
  const enclave = searchParams.get('enclave');
  const nonce = searchParams.get('nonce') ?? '';
  if (!isTinfoilHost(enclave) || !/^[0-9a-f]{1,128}$/i.test(nonce)) return json(400, { error: 'bad-request' });
  let upstream;
  try {
    upstream = await fetch(`https://${enclave}/.well-known/tinfoil-attestation?nonce=${nonce}`, { signal: AbortSignal.timeout(TIMEOUT) });
  } catch {
    return json(504, { error: 'model-unavailable' });
  }
  return relayed(upstream);
}
