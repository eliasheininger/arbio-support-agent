# Roadmap

Scope and status for the hackathon build. Updated as work lands.

## Status

| Milestone | State |
| --- | --- |
| Repository, Next.js + Tailwind baseline | ✅ done |
| Documentation and architecture outline | ✅ done |
| Domain model and data store | ⬜ not started |
| Dashboard: conversation view | ⬜ not started |
| Agent runtime with tools | ⬜ not started |
| WhatsApp inbound/outbound | ⬜ not started |
| Approvals queue | ⬜ not started |
| Demo scenario end to end | ⬜ not started |

## Demo target

The thing that has to work on stage:

> A guest messages at 01:00 — *"the sink in the kitchen is blocked and the
> water isn't draining."* The agent identifies the property and booking, asks
> for a photo, suggests the one thing worth trying, and when that fails opens a
> ticket and proposes dispatching a plumber for the morning. An operator sees
> the request on the dashboard, approves it with one click, and the guest gets
> a confirmed time — without a human having written a single message.

## Priorities

1. **The demo path end to end**, however thin. A narrow slice that works beats
   a broad one that does not.
2. **Visible oversight.** The approval step is the point of the project; it has
   to be legible on screen.
3. **Honest seams.** Mocked vendors and a mocked knowledge base are fine, and
   are labelled as mocks.

## Explicitly out of scope

Multi-tenant auth and roles, billing, vendor-side apps, mobile apps, real
invoicing, and anything that needs a production WhatsApp Business review.
