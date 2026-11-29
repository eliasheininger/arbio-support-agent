# A guest wants to stay longer

**Teams:** Guest Communication, cleaning partner

## Steps

1. Call `check_availability` for the requested extra nights (from the current
   check-out date to the new check-out date) so the team gets verified
   availability and alternatives. Never promise that the current flat or an
   alternative flat is available, and never quote a price before a human
   approves.
2. Check `find_booking` to see which platform the guest booked through.
   Usually the guest requests the extension on that platform and Arbio accepts
   it there.
3. Propose `change_booking` (`change: "extend_stay"`) with the requested dates
   and what `check_availability` showed (or `offer_move` if the current flat
   is taken and a move is needed for the extra nights). A human handles
   platform acceptance, manual bookings, pricing, payment, and removing the
   original departure cleaning, and answers the guest the same day.

## What often goes wrong

- When a new booking is made by hand, the old departure cleaning can stay in
  the plan and a cleaner turns up in the middle of the stay — mention this in
  your proposal rationale so the team removes it.
- This process is not fully written down yet, so do not improvise detail or
  pricing.
