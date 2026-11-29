# Roadmap

Scope and status for the **Big Berlin Hack 2026** build.

## Status

| Milestone | State | Notes |
| --- | --- | --- |
| Repository, Next.js 16 + Tailwind v4 baseline | ✅ done | Clean `tsc --noEmit` and ESLint |
| Documentation & architecture decision records | ✅ done | ADRs 0001–0008 in `docs/decisions/` |
| Domain model, Supabase Postgres & Storage | ✅ done | Conversations, case state, and HEIC-safe photos |
| WhatsApp inbound/outbound (Meta + Vonage + `/simulator`) | ✅ done | Signature verification + local signed-webhook simulator |
| Multimodal inputs (Gemini Vision + Gradium ASR) | ✅ done | Photos + WhatsApp Ogg/Opus/WAV voice notes |
| Agent runtime with 20 tools & on-demand playbooks | ✅ done | 12 playbooks, allow-listed queries, `check_availability`, `search_ops_emails`, Tavily `search_web` |
| Approvals queue, human/agent task split & handover | ✅ done | Code-enforced gating, one card per task with the operator's own first (orange = a person, blue = the agent), server-side manual mode, guarded `close_case` |
| Operator auth & security hardening | ✅ done | `src/proxy.ts` fail-closed auth, `authorizedUnitId`, redacted secrets |
| End-to-end demo scenarios (S01, S02, S03, S07, S09) | ✅ done | Runnable via `/simulator` or live WhatsApp |

## Demo target

Two flagship end-to-end flows runnable on stage:

1. **S01 — Heating stops on a cold Saturday (Lindenhof Loft 31):** Guest sends a message/photo of Vaillant error `F.28`. Agent calls `find_booking`, `load_playbook`, `get_apartment`, `search_ops_emails`, and `search_web` (Tavily), suggests safe troubleshooting, raises a maintenance job, checks alternative apartment availability (`check_availability`), and proposes `dispatch_vendor` (phone call to Haustechnik Kowalczyk). Operator sees the live tool steps, clicks **Approve**, sees a **Call the …** task card at the top of the side panel with a tappable `tel:` chip, enters the vendor's reply, and relays it verbatim to the guest.
2. **S02 — Late-night lockout (Lindenhof Studio 11):** Guest reports the keypad blinking red. Agent checks `get_lock_status` (battery critical / unreachable) and proposes `request_access_code` (key box code). The two notes about that key box disagree (1937 or 2580), so approving does not guess: the job lands as a task card at the top of the side panel with both notes, the guest is told a colleague is looking it up, and what the operator enters is sent on. Where a code is certain — a door code, or a key box code from the guest's own check-in message — approving sends it at once. The LLM sees none of them.

## Honest seams (intentionally scoped for the hackathon)

* `raise_job` records the job in the transcript and tool log (`simulated: true`) rather than writing to an external PMS API.
* Approving `request_access_code` sends the real code or Wi-Fi password when one is confirmed for that stay, and becomes an operator task when none is. Other approved actions (`dispatch_vendor` via email, `offer_compensation`, `offer_move`, `change_booking`, `contact_owner`) notify the guest and track the open task on the dashboard rather than firing live external SMTP/Stripe/PMS mutations.
* External events (`/api/events`) log into the case timeline and close matching open actions, rather than running a proactive background scheduler across unmessaged reservations (e.g. S08).

## Out of scope

Multi-tenant RBAC, live billing/Stripe refunds, vendor-side mobile apps, and production Meta Business verification.
