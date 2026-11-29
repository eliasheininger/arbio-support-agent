# 0007 — Vonage as a second WhatsApp provider

- **Status:** accepted
- **Date:** 2026-11-28

## Context

[ADR 0003](0003-whatsapp-cloud-api-with-a-swappable-transport.md) chose Meta's
Cloud API directly and rejected wrappers. Meta then locked the business account:
messages arrive, every reply fails with `131031`. Unlocking it takes a complete
business profile and possibly business verification, which takes up to 14
business days and needs a registered business.

Vonage has a WhatsApp sandbox: a number that belongs to Vonage, for people who
join it. Our Meta account plays no part in it.

## Decision

Replace Meta's Cloud API transport with **Vonage's Messages API** (`WHATSAPP_MODE=vonage`),
keeping `mock` for the local simulator.

- **Single webhook.** `/api/whatsapp/webhook` verifies and normalises Vonage's
  payloads, persists inbound messages and delivery receipts, saves photos,
  transcribes voice messages, and dispatches agent turns.
- **No SDK.** It is one POST and one JWT check.
- **The signature covers the body.** Vonage calls checking `payload_hash`
  optional. We require it; without it a captured token authenticates any body.
- **Or a token in the url**, where the signature secret is not at hand. Weaker,
  since a url ends up in logs, but never nothing: vonage mode refuses to start
  without one of the two.

## Consequences

- The sandbox is for demos: 100 messages a month, one per second, no templates,
  and only phones that joined it. Guests see Vonage's number, not Arbio's.
- It does not clear Meta's lock. A number of our own at Vonage still needs a
  WhatsApp Business Account in a Meta portfolio, so a locked portfolio may block
  it there too.
- Media comes as a url that anyone holding it can read for 48 hours. It is in
  the transcript, like everything else guests send.
- The 24-hour window is tracked per guest, not per number. Right after a switch
  of provider it can look open when it is not; the send then fails visibly.
