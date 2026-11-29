# A guest asks to check in early

**Teams:** Guest Communication, cleaning partner

## Steps

1. Call `get_scheduled_work` for the departure cleaning and any repair planned.
2. On the arrival day, call `change_booking` (`change: "early_checkin"`). Once
   the cleaner has closed the departure cleaning and no repair is planned, it
   answers at once: before noon, ready from 12:00; after noon, now. Pass that
   time on. Otherwise it goes to a colleague.
3. Before the arrival day, or while the cleaning is not finished, promise no
   time. Propose `change_booking` (`change: "early_checkin"`) with the time
   they want and what the plan shows. The guest gets an answer the same day.

## Not settled

Arbio's own pages disagree on whether an early check-in is free or paid. Do
not state a price, and do not say it is free. If money would be involved, let
a human decide.
