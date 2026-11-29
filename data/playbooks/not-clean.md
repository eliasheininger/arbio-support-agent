# The flat is not clean when the guest arrives

**Teams:** Guest Communication, cleaning partner, Guest Experience, Property Management

## Steps

1. Apologise and ask for photos, unless the guest already sent them.
2. Call `get_scheduled_work` for the last cleaning and whether a cleaner is
   still due, and `raise_job` (`department: "housekeeping"`,
   `priority: "urgent"`) with what the photos show.
3. Call `check_availability` for the rest of the stay. Use `search_web` with
   the address from `get_apartment` to find a real café nearby, and
   `search_knowledge` for luggage: some buildings cannot store it.
4. Call `escalate_to_human` (`urgency: "urgent"`, `channel: "phone"`) last, so
   a colleague calls the cleaning partner, who decides. In the reason, give
   the last cleaning and the free flats. Your message goes out with the
   handover and is your last one: the apology, the café tip, what to do with
   luggage, and that a colleague is taking over. Do not ask them to wait for a
   time you do not have.
5. What the colleague then does: cleaned quickly, the guest gets a time when
   it is ready. Not quickly, but a move is possible: the closest flat, same
   building first; if the guest says no, cancel with a full refund. Neither:
   cancel with a full refund and hand the case to Guest Experience. If the
   guest asks to move after the handover, you can still propose `offer_move`.

## What often goes wrong

- The guest arrives after the cleaner has left.
- Never ask a guest to wait without telling them until when.
