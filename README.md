# karui-backend

Karui Cloud Sorting: a service that sorts a notification for [Karui](https://karui.jp) with OpenAI's decision model, GPT-6 Luna Decisions, through Vercel's AI Gateway.

Karui normally sorts with Apple's on-device model and, with Private Cloud Sorting on, Apple's Private Cloud Compute. On the author's own graded notifications the decision model was more accurate than either ([KN006](https://karui.jp/technotes/kn006)), so anyone can turn this on in Karui's settings. It is free, with a daily limit.

## What it does with a notification

- Karui builds the same prompt it sends Private Cloud Compute (the notification and the person's sorting settings) and posts it here with its token.
- This service adds one question, "Important, Neutral, or Spam?", and passes it to the AI Gateway with zero data retention asked for on every request. The gateway refuses a request it can't serve that way rather than sending it on.
- It answers with the category and each category's probability. Karui decides with those.
- No notification, prompt or answer is stored or logged. The logs have the status, the install's or invite's ID, and the time taken.

## What it stores

A small Redis store holds what the limits need, and nothing about any notification:

- how many sorts each install, and everyone together, asked for on each of the last two days;
- the IDs of the installs that registered (the start of a hash of each one's App Attest key);
- which challenges were used, for five minutes;
- each install's App Attest counter.

## Who can use it

**An iPhone running Karui.** Turning Karui Cloud on has the iPhone prove, with Apple's [App Attest](https://developer.apple.com/documentation/devicecheck/establishing-your-app-s-integrity), that it is a real device running Karui as its developer signed it:

1. `POST /api/challenge` answers `{ "challenge": "…" }`, good for five minutes and one use.
2. The iPhone has App Attest attest a new key over that challenge and posts `{ keyId, attestation, challenge }` to `POST /api/register`.
3. This service checks the attestation against Apple's root certificate (`lib/attest.js`; it never calls Apple) and answers `{ "token": "…", "expires": 1799999999, "dailyLimit": 300 }`.

The token is signed with `TOKEN_SECRET` and lasts 30 days. The iPhone shares it with Karui for Mac through the person's own iCloud, so both sort with it. Before it runs out, the iPhone signs a fresh challenge with the same key and posts `{ challenge, assertion }` to `POST /api/renew`, with the token as its `Authorization`, for a new one. To cut an install off, add its ID to `REVOKED_INSTALLS` (comma-separated) and redeploy.

**Someone with an invite.** An invite code is signed with `INVITE_SECRET` and isn't counted against any limit. Mint one:

```bash
INVITE_SECRET=… npm run invite -- "Sam"
```

It prints the invite's ID and a `karui://cloud-invite?code=…` link to send. To revoke an invite, add its ID to `REVOKED_INVITES` and redeploy.

## Limits

| Setting | Default | What it limits |
|---|---|---|
| `DAILY_LIMIT_PER_INSTALL` | 300 | Sorts a day for one install: an iPhone and the Mac sharing its token |
| `DAILY_LIMIT_TOTAL` | 20000 | Sorts a day for everyone together |
| `MAX_INSTALLS` | 1000 | Installs that may register at all |

Days are UTC days. Past a limit, `/api/sort` answers 429 and Karui sorts with Apple's models until the day turns over. If the store can't be reached, tokens get 503: nothing is asked of the model that couldn't be counted.

## Sorting

`POST /api/sort` with `Authorization: Bearer <token or invite code>` and `{ "prompt": "…" }`

```json
{ "category": "Important", "probabilities": { "Important": 0.88, "Neutral": 0.12, "Spam": 0 } }
```

`{ "refused": true }` when the model declines. Errors are `{ "error": "…" }`:

- 401 `invalid` or `expired`, 403 `revoked`
- 400 `bad-request`, 413 `too-long`
- 429 `daily-limit` or `busy-today`, each with `"resets"`, the time the day turns over; 429 `busy` when the gateway is
- 502 `model-unavailable` or `unreadable`, 504 `model-unavailable`
- 503 `not-configured` or `store-unavailable`

Registering and renewing add 401 `bad-challenge`, `attestation-failed` and `assertion-failed`, and 403 `full`.

`POST /api/invite` with an invite as its `Authorization` answers `{ "ok": true, "name": "…" }` when the invite works.

## The private route (in testing)

Karui has a second way to ask, not yet in its settings: a decision model that [Tinfoil](https://tinfoil.sh) runs inside a hardware enclave. The app checks the enclave's attestation itself and seals each request to the enclave's key, so this service passes on bytes it can't read.

- `GET /api/tinfoil/router-attestation` and `GET /api/tinfoil/.well-known/tinfoil-attestation` pass on Tinfoil's attestations, so the app talks only to this service. The app verifies them; nothing here is trusted for that.
- `POST /api/tinfoil/proxy/v1/decisions` takes the same `Authorization: Bearer <token or invite code>` as `/api/sort`, plus `X-Tinfoil-Enclave-Url` naming the router the app verified. It checks the credential, counts the sort against the same daily limits, swaps the credential for the Tinfoil key, and sends the sealed body on. Only Tinfoil's routers are accepted, so the key can't be sent anywhere else.
- What this service can see of such a request: whose it is, when, and how many bytes went each way. Not the notification, the prompt, the model asked, or the answer.
- Its own refusals use the codes above, and repeat them in a `Karui-Error` header (with `Karui-Resets` for the daily limits). Anything else is Tinfoil's reply, passed through.

## Deploying on Vercel

1. Import this repository as a Vercel project. No build step or framework is needed.
2. Add an Upstash Redis store to the project from the Vercel Marketplace. It sets the store's URL and token for you.
3. Set the environment variables from `.env.example`.
4. In AI Gateway, set a budget on the key to cap spending, and buy credits: zero data retention needs a paid account.
5. Keep function logs at the defaults; this service never logs notification text.

## Development

```bash
npm test
```

Node 20 or later. There are no dependencies. The attestation tests use made-up certificates under a made-up root (`test/fixtures/attest.json`, written by `scripts/make-attest-fixture.mjs`, which needs `openssl`).
