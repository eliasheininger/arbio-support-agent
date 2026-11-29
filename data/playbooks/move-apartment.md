# A guest has to move to another flat (including double bookings)

**Teams:** Guest Communication, Guest Experience, Property Management, Central Ops, cleaning partner

## Steps

1. Check a move is really needed. If the problem can be fixed within 1 to 3
   hours and the flat is usable, the guest stays (follow `something-broken` or
   `not-clean` instead).
2. Call `check_availability` for the affected nights (matching the guest count
   and pets). Prefer replacements in this order: same building and same type;
   same building, equal or better; nearby, same category; anywhere in the
   city. Avoid units marked `needsCheck` when a clean alternative is free.
3. Never promise or name a specific replacement flat to the guest before a
   human holds it and approves. Propose `offer_move` with the affected nights
   and the best `targetUnitId` from `check_availability`.
4. Once a human approves and holds the replacement, give the guest one clear
   option, an honest apology, and any downgrade stated plainly, and ask
   whether they are happy to move.
5. If the guest says yes, a human moves the booking, Central Ops adjusts both
   cleanings, the empty flat is blocked, Property Management is told, and new
   check-in details are sent by hand. If the guest says no — or no suitable
   flat is free — do not promise a refund yourself; propose
   `offer_compensation` or call `escalate_to_human` for cancellation and
   refund.
6. Do not call `close_case` when the guest merely agrees to move. Close only
   after the guest confirms they are settled in the new flat (or cancellation
   and refund are finished). No answer is not a yes.

## What often goes wrong

- If no flat is free, the guest may cancel the unused nights for free (handled
  by a human).
- A group is only split across two flats if they explicitly agree.
- Cancelling within 48 hours of arrival is penalised by the booking platforms.
- A booking moved by hand can stop automatic messages, so new check-in
  instructions must be sent by hand.

## Not settled

Arbio's pages disagree on how long the empty flat stays blocked, and on
whether Guest Communication may start a move before Guest Experience agrees.
Always wait for human approval via `offer_move`.
