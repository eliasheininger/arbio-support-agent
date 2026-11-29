# A guest asks for a baby cot or another item

**Teams:** Guest Communication, cleaning partner, Guest Experience

## Steps

1. There is no self-service for this; the guest asks by message.
2. Check whether the building has the item: `get_apartment`, `get_building`
   and `search_knowledge`. Not every building has a storage room. If it is
   listed, tell the guest where it should be.
3. If it has to be brought or set up, call `raise_job`
   (`department: "housekeeping"`; `priority: "urgent"` when it is needed
   today) with the item and when it is needed.
4. Only when the guest cannot manage tonight without it, such as a cot for a
   baby arriving now, also call `escalate_to_human` (`urgency: "high"`,
   `channel: "phone"`) so a colleague calls the cleaning partner. That hands
   over the whole conversation, so it is not for an iron or extra towels.
5. If something essential should have been in the flat and is missing, get it
   there first. Compensation is decided by Guest Experience on weekdays and by
   Guest Communication at weekends: propose `offer_compensation`, without an
   amount unless a colleague named one.

## What often goes wrong

- There is no reliable list of what each flat has, so check before promising.
- Requests get lost when the wrong team is asked. Items are `housekeeping`; an
  appliance that is there but broken is `something-broken`.
