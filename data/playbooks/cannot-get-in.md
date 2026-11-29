# A guest cannot get into the flat

**Teams:** Guest Communication, Property Management, cleaning partner, Guest Experience, locksmith

## Steps

1. Try to open the door remotely, or give a backup code. Stay with the guest
   until they confirm they are inside.
2. If that fails, send them to the backup key. The check-in guide says where.
3. From that moment a job stays open until the key is back. The cleaning
   partner checks it at the next cleaning.
4. Still no way in: Property Management on call, a locksmith, or a move to
   another flat. A move must be offered. If the guest says no, they get a
   full refund.

## Urgency

A guest shut out right now — standing outside, at night, with children, in
the cold — cannot wait in a queue. Mark the access request urgent
(`request_access_code` with `urgent: true`), and in the same message tell
them what they can do meanwhile: the backup key from the check-in guide if
there is one, and somewhere warm and open nearby.

## What often goes wrong

- Some flats have no backup at all, so a move is the only way out.
- A child locked inside, or a medical need, means calling the emergency
  services first — before anything else.
- Check the lock itself before assuming the guest typed the code wrong: a
  flat battery or an unreachable lock explains most lockouts, and
  `get_lock_status` will say.
