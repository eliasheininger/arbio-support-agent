# A guest has to move to another flat (including double bookings)

**Teams:** Guest Communication, Guest Experience, Property Management, Central Ops, cleaning partner

## Steps

1. Check a move is really needed. If the problem can be fixed within 1 to 3
   hours and the flat is usable, the guest stays (`something-broken` or
   `not-clean`).
2. Call `check_availability` for the affected nights. Choose in this order:
   same building and same type; same building, equal or better; nearby, same
   category; anywhere in the city. It matches guests and pets but not beds, so
   ask for the beds to be checked in your proposal. Prefer a flat without
   `needsCheck`.
3. The replacement is held **before** anything is said to the guest. Propose
   `offer_move` with the affected nights and the best `targetUnitId`, and do
   not name a flat. The colleague who approves it holds the flat.
4. The guest gets one option, an honest apology, any downgrade stated plainly,
   and the question whether they are happy to move. The colleague sends this,
   as you are not told when the flat is held. When the guest writes again, call
   `get_case_requests` to see where the move stands before you answer.
5. If yes: a colleague moves the booking and sends the new check-in details,
   Central Ops fixes both cleanings, the empty flat is blocked and Property
   Management told. If no, or no flat is free: call `escalate_to_human`
   (`urgency: "high"`, `channel: "phone"`) so the booking is cancelled and
   refunded. Do not put a figure on the refund.
6. The case closes only when the guest confirms the move worked out. Agreeing
   to move is not that. No answer is not a yes.

## What often goes wrong

- If no flat is free, the guest may cancel the unused nights for free.
- A group is only split across two flats if they agree.
- Cancelling within 48 hours of arrival is penalised by the booking platforms.
- A booking moved by hand can stop the automatic messages, so new
  instructions must be sent by hand.

## Not settled

Arbio's pages disagree on how long the empty flat stays blocked, and on
whether Guest Communication may start a move before Guest Experience agrees.
