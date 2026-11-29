# A guest cannot get into the flat

**Teams:** Guest Communication, Property Management, cleaning partner, Guest Experience, locksmith

## Steps

1. Check immediately whether a child is locked inside or there is a medical
   need. If yes, tell the guest to call emergency services (112/110) first —
   before anything else — and call `escalate_to_human` (`urgency: "urgent"`,
   `channel: "phone"`).
2. Before assuming the guest typed the code wrong, call `get_lock_status`,
   `get_apartment`, and `search_ops_emails` (recent door-code changes often
   arrive there). A flat battery or unreachable lock explains most lockouts.
3. You cannot open doors remotely or share codes yourself.
   - If the smart lock is reachable and the guest needs the code, propose
     `request_access_code` (`what: "door_code"`).
   - If the lock is dead/offline or the code fails, check `get_apartment` for
     backup key instructions. Before proposing `request_access_code`
     (`what: "key_box_code"`), first call `raise_job`
     (`department: "housekeeping"`) so the backup key stays tracked until the
     cleaning partner checks it back in at the next cleaning. (Remember: a
     gated tool ends your turn, so run auto lookups and `raise_job` first.)
4. Still no way in (or no backup key exists): call `check_availability` for
   replacement flats, look up a locksmith via `find_team_or_vendor`, and either
   propose `dispatch_vendor` (locksmith, `channel: "phone"`), propose
   `offer_move`, or call `escalate_to_human` (`urgency: "urgent"`,
   `channel: "phone"`) for Property Management on call. A move must be
   considered; if the guest declines a move, a human handles any full refund
   (`offer_compensation`). Never promise a move or refund yourself.
5. Once access is arranged, do not close the case until the guest confirms
   they are safely inside.

## What often goes wrong

- Some flats have no backup key at all, so a move (`offer_move`) or locksmith
  (`dispatch_vendor`) is the only way out.
- Never assume the guest mistyped the code before checking `get_lock_status`
  and `search_ops_emails`.
