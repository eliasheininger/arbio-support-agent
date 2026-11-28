# Arbio reference data

A snapshot of the dataset published with the hackathon brief
(`Namainchick/arbio-bbh-2026`, `data/`), vendored so the agent's tools have
something to read without a network call.

All of it is invented — the brief says so — and the snapshot is fixed at
**Saturday 28 November 2026, 10:00 Europe/Berlin**. Anything the agent reads
is relative to that moment, not to the wall clock.

| File | What is in it |
| --- | --- |
| `properties.json` | Buildings: city, what is nearby, building-level operations |
| `units.json` | Flats: amenities, house rules, access info, occupancy, contacts |
| `reservations.json` | Bookings: guest, dates, check-in/out times, payment state |
| `conversations.json` | Past message threads, by reservation |
| `knowledge.json` | Knowledge base. **Only `aiEligible` entries may be surfaced.** |
| `people.json` | Staff, cleaners, technicians, owners, with contact details |
| `smart_locks.json` | Lock devices (battery, state, last seen) and access codes |
| `cleaning_and_repairs.json` | Jobs: department, status, schedule, assignees, notes |
| `emails.json` | Owner and vendor email threads |

Read through `src/lib/arbio`, never imported directly — the loader is where
the snapshot date and the `aiEligible` filter are enforced.
