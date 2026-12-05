import { relaySealed } from '../../../../../lib/sealed.js';

/// POST /api/tinfoil/proxy/v1/chat/completions: the same as the decisions route, for
/// the questions Karui asks a chat model on Tinfoil (is this what you're expecting,
/// is it worth waking you, is there a deadline). Each one counts against the same
/// day's allowance as a sort. See relaySealed for what this service sees and counts.
export function POST(request, deps) {
  return relaySealed(request, '/v1/chat/completions', 'tinfoil-chat', deps);
}
