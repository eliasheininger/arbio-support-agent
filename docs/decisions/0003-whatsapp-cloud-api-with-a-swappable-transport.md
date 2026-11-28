# 0003 — Meta's WhatsApp Cloud API, behind a swappable transport

- **Status:** accepted
- **Date:** 2026-11-28

## Context

[`whatsapp-integration.md`](../whatsapp-integration.md) left the provider open:
Meta's Cloud API directly, or a wrapper such as Twilio or 360dialog.

Two pressures pull in different directions. Shipping needs a provider decided
now. Developing needs a way to send and receive messages today, without a
business phone number, a verified Meta Business account, or a tunnel — none of
which exist yet, and all of which are slow to obtain.

The obvious shortcut is a fake inbound endpoint that writes to the store and a
logger in place of the send API. It is also a trap: the production path then has
no coverage at all, and the parts that are easy to get wrong — signature
verification over raw bytes, the nested webhook envelope, duplicate suppression
— are exactly the parts the shortcut skips.

## Decision

**Meta's Cloud API directly**, with the wire format treated as the contract and
only the network hop abstracted.

Wrappers were rejected. Twilio and 360dialog charge a margin over Meta's own
per-conversation pricing and add a second vendor between us and a channel that
is already the product's only channel. Their main draw is an easier sandbox, and
the simulator below removes that advantage.

Three rules make the decision concrete:

1. **One wire format, two transports.** `WhatsAppTransport` has a single method.
   `cloud` calls the Graph API; `mock` returns a generated message id and makes
   no network call. `WHATSAPP_MODE` chooses, defaulting to `mock` so the app
   runs with an empty `.env.local`.

2. **The simulator drives the real webhook.** It builds a genuine Cloud API
   payload, signs it with HMAC-SHA256 exactly as Meta does, and POSTs it to
   `/api/whatsapp/webhook`. Signature verification, parsing, normalisation,
   idempotency, persistence, and the agent hand-off all run unchanged. There is
   no test-only path into the store.

3. **The wire types are not the domain types.** `whatsapp/types.ts` mirrors
   Meta field for field; `conversations/types.ts` is ours. `normalize.ts` is the
   only bridge, so a Graph API change touches one file.

## Consequences

- Going live is configuration, not a rewrite: set four environment variables and
  point Meta at a tunnel. The code path is already exercised.
- We own what a wrapper would have hidden — signature verification, the 24-hour
  service window, template approval, media download, rate-limit handling. The
  first two are implemented; the rest are not yet.
- The mock transport can drift from Meta's behaviour. The payload builders live
  next to the types they build to make drift visible, but only a real test
  number proves the thing works. Do that before relying on it.
- `wamid` values from the mock transport carry a `MOCK` marker, so one that
  escapes into a log or a database is recognisable.
- Graph API versions retire after roughly two years.
  `WHATSAPP_GRAPH_API_VERSION` is configurable and defaults to the version
  Meta's current documentation uses, rather than being hardcoded at a call site.
