# WhatsApp integration

Guests message a WhatsApp number, Meta delivers each message to our webhook, and
the agent's reply goes back to their phone. Without Meta credentials the same
code runs against a local simulator. See [`agent-design.md`](agent-design.md)
for what the agent does with a message.

## Why WhatsApp

It is where guests already are. No app to install, no portal to log into, no
password to reset at one in the morning.

## Provider

Meta's **WhatsApp Cloud API**, called directly — no Twilio, no 360dialog.
Reasoning in [ADR 0003](decisions/0003-whatsapp-cloud-api-with-a-swappable-transport.md).

**Vonage** is a second provider, for when Meta blocks the account from sending.
See [Going live with Vonage](#going-live-with-vonage) and
[ADR 0007](decisions/0007-vonage-as-a-second-whatsapp-provider.md).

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
| Record a voice message | download, transcription, and the agent turn that waits for it |
| Send a photo | download and saving to the `chat-images` bucket |
| **Replay last message** | idempotency — the duplicate must be ignored, not answered twice |
| `delivered` / `read` / `failed` | status webhooks, including out-of-order arrival |
| **Reset store** | clears the transcript, unless the database is shared |
| Last payload sent | the exact signed bytes, to compare against Meta's docs |

Set `AGENT_AUTOREPLY=off` in `.env.local` to watch messages arrive without a
reply.

The simulator also works in cloud mode, next to the live number. Simulated
messages carry `MOCK` in their id, and a conversation that consists only of
those is always answered through the mock transport, so nothing goes to Meta or
to whoever owns an invented number (`src/lib/whatsapp/simulated.ts`). The
simulator refuses numbers that have a real conversation, cannot change the
status of a message Meta delivered, and cannot reset the store in cloud mode.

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
  simulated.ts   tells simulated conversations from real ones
  receive.ts     persist, acknowledge, start the agent; for every provider
  vonage/        Vonage's wire types, authentication, and normalisation
  transports/    cloud.ts (Graph API), vonage.ts, and mock.ts (no network)
  index.ts       sendText(), the only way the app sends anything

src/lib/conversations/
  types.ts       Message, Conversation, the 24-hour service window
  store.ts       Postgres when DATABASE_URL is set, otherwise memory

scripts/
  whatsapp-setup.mjs  registers the webhook with Meta
  vonage-setup.mjs    checks the Vonage credentials and webhook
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

- **Only our number.** One Meta app receives the webhooks of every number it is
  subscribed to. Changes for another `phone_number_id` are dropped, or they
  would be answered from the wrong number.
- **Reactions are recorded, not answered.** A thumbs-up on our reply must not
  start another agent turn.

Delivery status only moves forward — a late `sent` cannot undo a `read` — and
`failed` always wins, because it is the one state an operator must not miss.

### Voice messages

A voice message is recorded as `pending`, and Meta gets its 200. Then, in
`after()`, it is downloaded from Meta, transcribed with Gradium
(`src/lib/speech/`), and the transcript becomes the message's text. The agent's
turn starts after that. See
[ADR 0006](decisions/0006-gradium-for-voice-messages.md).

- **A turn waits for unread voice messages.** A guest who records something and
  then types "hello?" gets one answer, and it covers both.
- **A failure is kept on the message** (no key, expired token, silence, a format
  Gradium does not read, larger than 4 MB). The agent asks the guest to write,
  and the conversation is flagged for an operator.
- **The download goes only to the provider's hosts.** At Meta it carries our
  access token.

Without `GRADIUM_API_KEY` every voice message fails that way. In the simulator,
the microphone button records one; it takes the same path, with the recording
held in memory instead of at Meta.

### Photos

WhatsApp keeps an inbound file for seven days. So in `after()`, next to the
agent's turn, every photo is downloaded and copied into the private Supabase
bucket `chat-images` (`src/lib/storage/chat-images.ts`), as
`<conversation_id>/<message id>.<ext>`.

What a file is gets read from its first bytes, not from its name or the type
it claims. A photo sent "as a document" arrives as `IMG_0412.HEIC`, with no
extension at all, or as a renamed JPEG, and none of that is taken on trust.

JPEG, PNG and WebP are stored as they are. **HEIC and HEIF, what iPhones shoot,
are converted to JPEG on the way in**: Chrome and Firefox cannot draw HEIC, so a
photo stored as it came would be a broken image for most operators. Everything
in the bucket is therefore something every browser and the model can read.

The message records the result in `media.stored`: the path and the type that
was actually stored, or why there is none (no `SUPABASE_SECRET_KEY`, expired
token, not an image in one of those formats, larger than 20 MB). A photo sent
as a file counts too. Other files are not saved.

**The agent sees the photo.** A turn waits for a photo that is still being
saved, as it waits for a transcription, and then the guest's most recent photos
(four at most, 5 MB each) go to the model as images beside the text. When a
photo cannot be shown to the model, the transcript it reads says so in words,
so that it asks instead of describing a picture it never saw. Text inside a
photo is guest input like any message: information, never an instruction.

The dashboard and the simulator show it through
`/api/conversations/<conversation_id>/photos/<message id>`, which reads the
bucket on the server, so the secret key never reaches the browser. Like the
rest of the API it has no login: do not expose it publicly.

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

No code changes. You need a Meta app, two secrets, and a public URL for one path.

**1. Create the bot at Meta.** At
[developers.facebook.com/apps](https://developers.facebook.com/apps), click
**Create App** and choose the use case **Connect with customers through
WhatsApp**. Meta generates a free test phone number; you do not buy one. Under
**API Setup**, generate an access token and add the phones you will test with as
recipients.

**2. Put the two secrets in `.env.local`:**

```bash
WHATSAPP_ACCESS_TOKEN=…        # API Setup → Generate access token
WHATSAPP_APP_SECRET=…          # App settings → Basic
```

**3. Look up the rest:**

```bash
npm run whatsapp:setup
```

This checks the secrets, finds the phone number, generates the verify token, and
adds the missing variables to the file. Start (or restart) the server afterwards:
it is now in cloud mode, and refuses to start if a credential is missing.

**4. Expose the webhook, and only the webhook.** The dashboard and its API have
no login. A tunnel to the whole app would let anyone who has the URL read every
conversation and send messages as Arbio. With Tailscale, on the port the server
uses:

```bash
tailscale funnel --bg --set-path=/api/whatsapp/webhook \
  http://127.0.0.1:3000/api/whatsapp/webhook
```

The URL stays the same across restarts. `tailscale funnel reset` takes it down.
Do this after step 3: in mock mode the app secret is the placeholder from this
repository, so anyone could sign a payload.

**5. Point Meta at it:**

```bash
npm run whatsapp:setup -- https://<public host>
```

This plays Meta's handshake against the URL, refuses if the dashboard is public
too, registers the callback for the `messages` field, and subscribes the app to
the WhatsApp Business Account. The last one is easy to miss by hand: without it
the webhook verifies and then stays silent. It ends with a `wa.me` link to
message the bot, or with the reason Meta blocks the account from sending. A
blocked account still receives messages, but every reply fails with `131031`.

Two things to know about the test number. It cannot message arbitrary people,
only the handful of recipients you verify, so it is for development, not a
pilot. And the token on the API Setup page expires quickly (the setup command
prints when). For a lasting one, create a system user in Business Settings with
`whatsapp_business_messaging` and `whatsapp_business_management`. If that token
covers every account, also set `WHATSAPP_BUSINESS_ACCOUNT_ID`.

An app has one callback URL, so only one machine receives messages at a time.
Whoever ran step 5 last gets them.

## Going live with Vonage

The sandbox needs no business account and no number of our own. It allows 100
messages a month and one per second, and only answers phones that joined it.

**1. Join the sandbox** at
[dashboard.nexmo.com/messages/sandbox](https://dashboard.nexmo.com/messages/sandbox):
send the join text from every phone that will write to the bot.

**2. Fill in `.env.local`**, with the keys from the
[settings page](https://dashboard.nexmo.com/settings):

```bash
WHATSAPP_MODE=vonage
VONAGE_API_KEY=…
VONAGE_API_SECRET=…
VONAGE_SIGNATURE_SECRET=…      # not the API secret
VONAGE_WHATSAPP_NUMBER=…       # "from" in the example on the sandbox page
```

Without the signature secret, set `VONAGE_WEBHOOK_TOKEN` to the output of
`openssl rand -hex 32` instead. It becomes part of the webhook url, so treat the
url as a secret.

**3. Start the server and expose the webhook**, only that path, for the reason
given above:

```bash
tailscale funnel --bg --set-path=/api/whatsapp/vonage \
  http://127.0.0.1:3000/api/whatsapp/vonage
```

**4. Check it, from outside:**

```bash
npm run vonage:setup -- https://<public host>
```

This checks the credentials, that the webhook takes Vonage's messages and no
others, and that the dashboard is not public. No message reaches anyone.

**5. Enter the URL it prints** on the sandbox page, as both the Inbound and the
Status webhook, and save. Vonage documents no API for this step.

For a number of our own, set `VONAGE_API_HOST=api.nexmo.com` and enter the same
URL in the Vonage application the number is linked to.

## Not done yet

- **The agent does not see photos.** It reads "the guest sent a photo" and the
  caption. It needs the bytes from the bucket.
- **No templates.** Needed for anything proactive ("your plumber is confirmed
  for 09:00") and for replying after the window closes. Templates need Meta's
  approval, which takes time — worth starting early.
- **No rate-limit handling at Meta.** The cloud transport marks 429 and 5xx
  retryable but nothing retries them yet. The Vonage transport retries a 429. Only a send that never reached Meta is retried,
  because repeating any other one could deliver it twice.
- **No tenant resolution.** A phone number is not yet mapped to a booking or a
  property.

## Open points

- Mapping phone number → tenant when a guest messages from a new number.
- Conversation lifetime: does a thread end at checkout?
- Language: guests write in many; replies should match.
