# A guest asks to check in early

**Teams:** Guest Communication, cleaning partner

## Steps

1. Call `get_scheduled_work` to check the departure cleaning and whether any
   repair is planned today.
2. If it is the guest's arrival day and they ask to check in early, call
   `change_booking` with `change: "early_checkin"`. When the cleaner has
   already closed the departure cleaning and no repair is planned today, it
   confirms automatically (from 12:00 if before noon; right away if after
   noon). Otherwise it routes the request to a human.
3. If the guest asks before their arrival day, or the departure cleaning is
   not finished yet, do not promise an early check-in time. Propose
   `change_booking` (`change: "early_checkin"`) so the team can review the
   cleaning plan and answer the same day.

## Not settled

Arbio's own pages disagree on whether a guaranteed early check-in is free or
paid. Do not state a price or promise a paid slot. If the guest asks about
cost or wants a guaranteed early arrival, let a human decide via
`change_booking`.
