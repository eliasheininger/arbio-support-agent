# WhatsApp integration

The gateway is implemented. The agent behind it is not — inbound messages
currently get a canned acknowledgement. See [`agent-design.md`](agent-design.md).

## Why WhatsApp

It is where guests already are. No app to install, no portal to log into, no
password to reset at one in the morning.

## Provider

Meta's **WhatsApp Cloud API**, called directly — no Twilio, no 360dialog.
Reasoning in [ADR 0003](decisions/0003-whatsapp-cloud-api-with-a-swappable-transport.md).

## Running it locally, with no phone number

```bash
npm run dev
```

Open <http://localhost:3000/simulator>.

That is the whole setup. With no WhatsApp environment variables the app starts
in `mock` mode: no Meta account, no business phone number, no tunnel, no
credentials.

The simulator is a tenant's phone on the left and the system's view on the
right. Typing in it builds a real Cloud API payload, signs it with HMAC-SHA256
the way Meta does, and POSTs it to `/api/whatsapp/webhook` — the same endpoint
Meta calls in production. Nothing writes to the store directly.

So the dev loop exercises the code that usually breaks: signature verification
over raw bytes, the nested webhook envelope, duplicate suppression, and the
24-hour service window.

What it gives you:

| Control | What it exercises |
| --- | --- |
| Send a message | the full inbound path, then the agent turn |
| Send a photo | media normalisation, where the binary is not fetched yet |
| **Replay last message** | idempotency — the duplicate must be ignored, not answered twice |
| `delivered` / `read` / `failed` | status webhooks, including out-of-order arrival |
| **Reset store** | clears the in-memory transcript |
| Last payload sent | the exact signed bytes, to compare against Meta's docs |

Set `AGENT_AUTOREPLY=off` in `.env.local` to watch messages arrive without a
reply.

The simulator and the `/api/dev/*` routes it drives are development tooling. In
a production build the dev routes return 404 on every request, and the page
serves the not-found view with no simulator markup. One wrinkle: because the
page is prerendered, Next serves that not-found view with a `200` status rather
than `404`. The page is empty of anything useful and the routes behind it are
sealed, so this is cosmetic — but it is worth knowing before someone reads a
status code and concludes the route is live.

## Architecture

```
src/lib/whatsapp/
  config.ts      mode resolution; refuses to start cloud mode with placeholders
  types.ts       Cloud API wire types, mirroring Meta field for field
  signature.ts   HMAC-SHA256 verification and the GET handshake
  normalize.ts   wire format -> domain model, the only bridge between the two
  fixtures.ts    payload builders, used by the simulator
  simulator.ts   signs a payload and delivers it to our own webhook
  transports/    cloud.ts (Graph API) and mock.ts (no network)
  index.ts       sendText(), the only way the app sends anything

src/lib/conversations/
  types.ts       Message, Conversation, the 24-hour service window
  store.ts       in-memory, development only — see "Not done yet"
```

The wire types and the domain types are deliberately separate. A Graph API
change touches `normalize.ts` and nothing else.

## Inbound

```
WhatsApp  ──►  POST /api/whatsapp/webhook  ──►  read the raw body
                                           ──►  verify the signature
                                           ──►  parse and normalise
                                           ──►  persist, skipping duplicates
                                           ──►  200 OK
                                           ──►  after(): run the agent turn
```

The order is not negotiable.

- **Raw bytes first.** The signature covers the exact body. Parsing JSON and
  re-serialising it changes key order and whitespace, and the digest no longer
  matches.
- **Verify before parsing.** An unverified payload is not data we trust enough
  to hand to a parser, let alone to the agent. Rejections are a bare 403.
- **Acknowledge fast.** Meta retries aggressively on a slow response. The agent
  runs in `after()`, off the response path, so an LLM call never sits between
  Meta and its 200.
- **Idempotency by `wamid`.** Retries deliver the same message id. Without the
  check, a retry means the agent answers twice. This also covers replay: the
  signature has no timestamp, so a captured payload stays valid forever.

Delivery status only moves forward — a late `sent` cannot undo a `read` — and
`failed` always wins, because it is the one state an operator must not miss.

## Outbound

Everything goes through `sendText()`. It records the message as `pending`
*before* the send, so a failure leaves a visible trace instead of disappearing,
then marks it `sent` or `failed`.

The **24-hour customer service window** is enforced in code. Meta accepts
free-form text only within 24 hours of the tenant's last message; outside it,
only pre-approved templates. Each inbound message resets the timer. A tenant who
has never written has no open window at all, so a send to them is refused with
`409` rather than failing later at Meta with an opaque error code.

Link previews are off: tenant messages are untrusted, and a preview would have
Meta fetch whatever URL ended up echoed into a reply.

## Going live

No code changes. Set these in `.env.local`:

```bash
WHATSAPP_MODE=cloud
WHATSAPP_ACCESS_TOKEN=…
WHATSAPP_PHONE_NUMBER_ID=…
WHATSAPP_VERIFY_TOKEN=…        # any string you invent; Meta echoes it back
WHATSAPP_APP_SECRET=…          # App Dashboard → Settings → Basic
```

Cloud mode refuses to start if any are missing, so a mock placeholder can never
reach Meta.

Then:

1. Create a **Business** app at [developers.facebook.com](https://developers.facebook.com)
   and add the **WhatsApp** product. Meta generates a free test phone number;
   you do not buy one. Add your own phone under **API Setup → To** as a
   verified recipient.
2. Expose localhost: `ngrok http 3000`.
3. In **WhatsApp → Configuration**, set the callback URL to
   `https://<tunnel>/api/whatsapp/webhook`, paste the same verify token, and
   subscribe to the **messages** field. Meta calls `GET` once and expects
   `hub.challenge` echoed back — the route handles this.
4. Message the test number from your verified phone.

Two things to know about the test number. It cannot message arbitrary people —
only the handful of recipients you verify — so it is for development, not a
pilot. And the token on the API Setup page is temporary; Meta's own docs say it
is "not suitable for development purposes". Create a system user with
`whatsapp_business_messaging` and `whatsapp_business_management` for a permanent
one.

## Not done yet

- **The store is in-memory** (`conversations/store.ts`). It is lost on restart
  and not shared between instances. Fine for one `next dev`; wrong for anything
  deployed. The database is still an open decision.
- **Media is not downloaded.** An inbound photo records its media id, not the
  binary. Fetching it needs an authenticated call to the media endpoint plus
  somewhere to put the bytes.
- **No templates.** Needed for anything proactive ("your plumber is confirmed
  for 09:00") and for replying after the window closes. Templates need Meta's
  approval, which takes time — worth starting early.
- **No rate-limit handling.** The cloud transport marks 429 and 5xx retryable
  but nothing retries them yet.
- **No tenant resolution.** A phone number is not yet mapped to a booking or a
  property.

## Open points

- Mapping phone number → tenant when a guest messages from a new number.
- Conversation lifetime: does a thread end at checkout?
- Language: guests write in many; replies should match.
