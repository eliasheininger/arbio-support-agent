# A guest cannot get into the flat

**Teams:** Guest Communication, Property Management, cleaning partner, Guest Experience, locksmith

## Steps

1. If a child is locked inside or there is a medical need, tell the guest to
   call emergency services (112/110) first, before anything else, and call
   `escalate_to_human` (`urgency: "urgent"`, `channel: "phone"`).
2. Find out which door it is. Before assuming the guest typed the code wrong,
   call `get_lock_status`, `get_apartment` and `search_ops_emails` (a changed
   house door code is often announced there). A flat battery or an unreachable
   lock explains most lockouts.
3. Lock reachable: propose `request_access_code` (`what: "door_code"`). You
   cannot open a door remotely; put it in the reason so the colleague can try.
4. Lock dead or unreachable, or the code still fails: send the guest to the
   backup key if `get_apartment` lists one. First call `raise_job`
   (`department: "housekeeping"`, `priority: "medium"`) to get the key back at
   the next cleaning, then propose `request_access_code`
   (`what: "key_box_code"`). The job stays open until the key is back. If the
   backup key ends up not being used, call `cancel_job` for it.
5. Still no way in, or no backup key: Property Management on call, a locksmith
   or a move. **A move must be offered**; if the guest says no, they get a full
   refund. Call `check_availability` for the remaining nights and propose
   `offer_move`. If a locksmith is the faster way in, propose `dispatch_vendor`
   (`channel: "phone"`) instead and say in the reason which flats are free. If
   neither works, or the guest declines the move, call `escalate_to_human`
   (`urgency: "urgent"`, `channel: "phone"`) with what is owed: a colleague
   settles the refund.
6. Stay with the guest. Nothing is solved until they confirm they are inside.

## What often goes wrong

- Some flats have no backup at all, so a move is the only way out.
- No locksmith may be on file in `find_team_or_vendor`. Propose the visit
  anyway and say so.
- The guest is told a key box exists and then left without its code.
