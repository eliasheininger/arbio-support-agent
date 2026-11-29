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
| Approvals queue, human/agent task split & handover | ✅ done | Code-enforced gating, `Needs you` vs `Tasks`, server-side manual mode, guarded `close_case` |
| Operator auth & security hardening | ✅ done | `src/proxy.ts` fail-closed auth, `authorizedUnitId`, redacted secrets |
| End-to-end demo scenarios (S01, S02, S03, S07, S09) | ✅ done | Runnable via `/simulator` or live WhatsApp |

## Demo target

Two flagship end-to-end flows runnable on stage:

1. **S01 — Heating stops on a cold Saturday (Lindenhof Loft 31):** Guest sends a message/photo of Vaillant error `F.28`. Agent calls `find_booking`, `load_playbook`, `get_apartment`, `search_ops_emails`, and `search_web` (Tavily), suggests safe troubleshooting, raises a maintenance job, checks alternative apartment availability (`check_availability`), and proposes `dispatch_vendor` (phone call to Haustechnik Kowalczyk). Operator sees the live tool steps, clicks **Approve**, sees the task move to **Needs you** with a clickable `tel:` link, enters the vendor's reply, and relays it verbatim to the guest.
2. **S02 — Late-night lockout (Lindenhof Studio 11):** Guest reports the keypad blinking red. Agent checks `get_lock_status` (battery critical / unreachable) and proposes `request_access_code` (key box code). Approving the card fetches the real secret server-side and sends it to the guest without the LLM ever seeing the code.

## Honest seams (intentionally scoped for the hackathon)

* `raise_job` records the job in the transcript and tool log (`simulated: true`) rather than writing to an external PMS API.
* Approving `request_access_code` executes end-to-end (fetches and sends the real code/Wi-Fi password). Other approved actions (`dispatch_vendor` via email, `offer_compensation`, `offer_move`, `change_booking`, `contact_owner`) notify the guest and track the open task on the dashboard rather than firing live external SMTP/Stripe/PMS mutations.
* External events (`/api/events`) log into the case timeline and close matching open actions, rather than running a proactive background scheduler across unmessaged reservations (e.g. S08).

## Out of scope

Multi-tenant RBAC, live billing/Stripe refunds, vendor-side mobile apps, and production Meta Business verification.
