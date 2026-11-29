# A guest asks for a baby cot or another item

**Teams:** Guest Communication, cleaning partner, Guest Experience

## Steps

1. There is no self-service for this; the guest asks by message.
2. Check whether the building has the item. Not every building has a storage
   room — `get_apartment` and `get_building` say what is there.
3. Raise a job in the cleaning and repair plan, or ask the cleaning partner
   directly to bring it.
4. If something essential should have been in the flat and is missing, Guest
   Experience confirms it on weekdays and decides about compensation. **At
   weekends Guest Communication decides.**

## A belonging that went missing, or one left behind

This is a different case from asking for an item, and it is not a reason to
hand the conversation over.

- The guest's own thing is missing (a charger after the cleaners came), or a
  previous guest's things are still in the flat: raise a housekeeping job
  (`raise_job`) so the cleaning partner checks and collects, and tell the
  guest it is logged and who will look.
- Never promise it will be found or replaced.
- Hand over only if the guest says something was stolen, or it is valuable
  and they need an answer now.

## What often goes wrong

- There is no reliable list of what each flat has, so check before promising.
- Requests get lost when the wrong team is asked.
