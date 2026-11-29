# A guest asks for a baby cot or another item

**Teams:** Guest Communication, cleaning partner, Guest Experience

## Steps

1. There is no self-service for this; the guest asks by message.
2. Call `get_apartment` and `get_building` to check whether the flat or
   building storage lists the item. Not every building has a storage room, and
   inventory lists are not always reliable — do not promise the item is
   available until the team confirms.
3. Call `raise_job` (`department: "housekeeping"`) with the requested item and
   details so the cleaning partner can bring it or confirm availability. If
   the item is needed urgently today and cannot wait for the normal queue,
   also call `escalate_to_human` (`channel: "phone"`).
4. If an essential item that should have been in the flat is missing, focus on
   getting it delivered first. Never promise compensation yourself — if
   compensation is warranted after the missing item is confirmed, propose
   `offer_compensation` so a human approves it (Guest Experience on weekdays;
   Guest Communication lead at weekends).

## What often goes wrong

- There is no reliable list of what each flat has, so never promise an item
  before the team or cleaning partner confirms it is on site.
- Requests get lost when the wrong team is asked — always log under
  `housekeeping`.
