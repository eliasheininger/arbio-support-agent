# The flat is not clean when the guest arrives

**Teams:** Guest Communication, cleaning partner, Guest Experience, Property Management

## Steps

1. Apologise. If the guest has not already sent photos, ask for photos; if
   they already attached photos, acknowledge what you see.
2. Call `get_scheduled_work` to see when the last cleaning ran and who was
   assigned, then call `raise_job` (`department: "housekeeping"`,
   `priority: "urgent"`) to log the issue.
3. Because the cleaning partner and operations team must decide whether a
   quick clean, a move, or a cancellation applies, call `check_availability`
   for the stay dates (so replacement options are ready if needed) and call
   `escalate_to_human` (`urgency: "urgent"`, `channel: "phone"`) so a
   colleague can coordinate with the cleaning partner immediately.
4. Quick clean (only once a human confirms the time): give the guest the
   confirmed ready time, let them leave luggage, and use `search_web` with the
   address from `get_apartment` to give a real nearby café tip. Never invent a
   ready time yourself.
5. Move possible: follow `move-apartment` (match guest/bed capacity and
   propose `offer_move` before promising any flat). If the guest declines a
   move, a human handles cancellation and full refund (`offer_compensation`).
6. Neither possible: hand the case to Guest Experience via `escalate_to_human`
   for cancellation and full refund.

## What often goes wrong

- If the guest arrives after the cleaner has already left, a quick re-clean
  may not be possible — check availability early and escalate by phone.
- Never ask a guest to wait without a confirmed ready time from the team.
