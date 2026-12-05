import { relaySealed } from '../../../../lib/sealed.js';

/// POST /api/tinfoil/proxy/v1/decisions with `Authorization: Bearer <token or invite
/// code>`, `X-Tinfoil-Enclave-Url` naming the Tinfoil router the app verified, and a
/// body the app sealed to that router's key. Karui Cloud's private route for
/// categorization. See relaySealed for what this service sees and counts.
export function POST(request, deps) {
  return relaySealed(request, '/v1/decisions', 'tinfoil', deps);
}
