import { mintChallenge } from '../lib/challenge.js';
import { json } from '../lib/limits.js';

/// POST /api/challenge: something for App Attest to sign, good for five minutes and
/// for one use. Karui asks for one before registering and before renewing its token.
export async function POST(request, { env = process.env, now = new Date() } = {}) {
  if (!env.TOKEN_SECRET) return json(503, { error: 'not-configured' });
  return json(200, { challenge: mintChallenge({ secret: env.TOKEN_SECRET, now }) });
}
