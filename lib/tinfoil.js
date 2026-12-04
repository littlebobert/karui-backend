/// Tinfoil runs open decision models inside enclaves. Karui's apps verify the enclave
/// themselves and seal each request to its key, so this service only passes bytes
/// along: it adds the Tinfoil API key and counts the sort, and has no means to read
/// the notification or the answer.

/// Where a client asks which router to use, and for that router's attestation.
export const ROUTER_ATTESTATION_URL = 'https://atc.tinfoil.sh/router-attestation';

/// The largest sealed request passed on: the longest prompt /api/sort takes
/// (40,000 characters, up to three bytes each), with room for the JSON around it.
export const MAX_SEALED_BYTES = 160_000;

/// How long Tinfoil gets to answer.
export const TIMEOUT = 10_000;

/// Only Tinfoil's own routers. The Tinfoil key, and a client's requests, must never
/// follow a host the client made up.
export function isTinfoilHost(host) {
  return /^(inference|router-\d+)\.tinfoil\.sh$/.test(host ?? '');
}

/// The origin of the router a client verified, from its `X-Tinfoil-Enclave-Url`
/// header. Null unless it's https to one of Tinfoil's routers.
export function enclaveOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  return url.protocol === 'https:' && isTinfoilHost(url.host) ? url.origin : null;
}

/// What a relay passes back from Tinfoil: the status, the bytes, and the headers named.
export async function relayed(upstream, headerNames = []) {
  const headers = {
    'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream',
    'cache-control': 'no-store',
  };
  for (const name of headerNames) {
    const value = upstream.headers.get(name);
    if (value) headers[name] = value;
  }
  return new Response(await upstream.arrayBuffer(), { status: upstream.status, headers });
}
