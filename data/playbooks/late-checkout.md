# A guest asks to check out late

**Teams:** Guest Communication, cleaning partner

## Steps

1. Call `get_scheduled_work` (to see planned turnover cleanings) and
   `check_availability` (from the check-out date to the next day) to check
   whether a new guest is arriving that day.
2. Never promise a late check-out time or quote a price yourself — the
   cleaning partner must be asked **before promising anything**, so the
   check-out time and cleaning time move together.
3. Propose `change_booking` (`change: "late_checkout"`) with the requested
   time and what you found in the schedule and availability. Note whether it
   is a short extension (1 to 2 hours, often sold as a paid extra) or into the
   afternoon (which only works when no new guest arrives that day, requires
   blocking the day, moving cleaning, and paying via payment link). A human
   checks with the cleaning partner and answers the same day, including when
   the answer is no.

## What often goes wrong

- The cleaning time does not move with the check-out time, and the cleaner
  arrives while the guest is still there.
- Arbio's step-by-step guide for message requests is old — always let a human
  confirm availability and price via `change_booking`.
