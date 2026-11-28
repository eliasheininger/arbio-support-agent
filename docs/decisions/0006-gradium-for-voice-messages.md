# 0006 — Gradium for voice messages

- **Status:** accepted
- **Date:** 2026-11-28

## Context

Guests send voice messages on WhatsApp, and until now the agent and the
operators only saw `[voice message]`. The team has a Gradium key from the
hackathon. Gradium reads Ogg/Opus, which is what WhatsApp records, so nothing
has to be converted.

## Decision

Transcribe inbound voice messages with **Gradium**, over its one-shot REST
endpoint, and store the transcript as the message's text.

- **One module talks to the provider.** `src/lib/speech/gradium.ts`. Nothing
  else knows it, so switching providers means rewriting that file.
- **The transcript is the message.** The agent, the dashboard, and the
  classifier read it like typed text. The agent and the dashboard also get told
  that it is an automatic transcription.
- **Recorded first, then transcribed.** A voice message is stored as `pending`
  before Meta gets its 200, and ends as `done` or `failed` with the reason.
- **A failure is visible.** The agent asks the guest to write instead, and the
  conversation is flagged for an operator: nobody knows what was said, and it
  may be urgent.
- **The audio is not kept.** It is downloaded, transcribed, and dropped.

## Consequences

- Guests' voices (personal data) are sent to Gradium. Before production this
  needs a data processing agreement, zero data retention (paid plans only), and
  the EU endpoint (opt-in).
- Gradium knows English, German, French, Spanish, and Portuguese. Another
  language comes back as plausible nonsense rather than an error, which is why
  the agent is warned about it.
- The free plan runs three transcriptions at a time. More wait in line.
- A reply takes longer: about two seconds plus 0.4 times the recording.
- An operator cannot listen to the recording, only read it.
