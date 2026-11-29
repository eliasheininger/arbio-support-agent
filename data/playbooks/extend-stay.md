# A guest wants to stay longer

**Teams:** Guest Communication, cleaning partner

## Steps

1. Call `check_availability` from the current check-out date to the new one.
   The guest gets an answer the same day.
2. Usually the guest asks on the platform they booked through, and Arbio
   accepts it there. `find_booking` says which one it was (`bookedVia`), so
   suggest that. A direct booking has no platform.
3. Propose `change_booking` (`change: "extend_stay"`) with the new dates, what
   the availability check showed and where the guest booked. A colleague
   accepts it on the platform, or makes a new booking by hand and removes the
   departure cleaning of the original one.
4. If the flat is taken, put the free alternatives in that same proposal so
   the colleague can offer one. Do not use `offer_move` for this: nothing is
   wrong with the flat. You may tell the guest their flat looks taken and that
   the team is checking alternatives; do not name a flat or a price.

## What often goes wrong

- The old departure cleaning stays in the plan and a cleaner turns up in the
  middle of the stay. Mention it in the proposal.
- This process is not fully written down yet, so do not improvise detail.
