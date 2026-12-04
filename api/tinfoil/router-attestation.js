import { json } from '../../lib/limits.js';
import { relayed, ROUTER_ATTESTATION_URL, TIMEOUT } from '../../lib/tinfoil.js';

/// GET /api/tinfoil/router-attestation?nonce=…: passes on Tinfoil's answer to "which
/// router, and what does its hardware attest to", so Karui's apps talk only to this
/// service. The app checks the attestation itself; nothing here is trusted for it.
export async function GET(request, { fetch = globalThis.fetch } = {}) {
  const { search } = new URL(request.url);
  let upstream;
  try {
    upstream = await fetch(`${ROUTER_ATTESTATION_URL}${search}`, { signal: AbortSignal.timeout(TIMEOUT) });
  } catch {
    return json(504, { error: 'model-unavailable' });
  }
  return relayed(upstream, ['tinfoil-router-host']);
}
