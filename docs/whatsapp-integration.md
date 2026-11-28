# WhatsApp integration

> Planned. Nothing in this document is implemented yet.

## Why WhatsApp

It is where guests already are. No app to install, no portal to log into, no
password to reset at one in the morning.

## Inbound

```
WhatsApp  ──►  POST /api/whatsapp/webhook  ──►  verify signature
                                            ──►  normalise payload
                                            ──►  resolve tenant + booking
                                            ──►  append to conversation
                                            ──►  enqueue agent turn
                                            ──►  200 OK
```

The webhook acknowledges fast and does the thinking out of band. Providers
retry aggressively on slow responses, so the handler must not wait on an LLM
call.

Requirements:

- **Signature verification** on every request. Unverified payloads are dropped.
- **Idempotency** by provider message id — retries must not double-reply.
- **Media** (the photo of the blocked sink) stored and attached to the ticket.

## Outbound

Replies are sent through the provider's send API. Outside the 24-hour customer
service window, only approved message templates can be sent — which shapes
proactive updates ("your plumber is confirmed for 09:00") more than replies.

## Local development

Webhooks need a public URL. A tunnel (`ngrok` or similar) points the provider
at `localhost:3000`. For work that does not need a real phone, a mock inbound
endpoint replays realistic payloads so the agent and dashboard can be built
without a WhatsApp account in the loop.

## Provider

Not yet chosen — Meta's Cloud API directly, or a wrapper such as Twilio or
360dialog. Trade-offs will be recorded as an ADR in
[`decisions/`](decisions).

## Open points

- Mapping phone number → tenant when a guest messages from a new number.
- Conversation lifetime: does a thread end at checkout?
- Language: guests write in many; replies should match.
