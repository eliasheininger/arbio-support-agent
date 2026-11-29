# A building emergency at night or at the weekend

Leaks, no heating or hot water for the building, no water, power cuts, a stuck
lift, a broken house door. Treat one on a weekday the same way.

**Teams:** Guest Communication, building management, Property Management, technician, Guest Experience

## Steps

1. Ask first whether anyone is in danger. If yes, tell the guest to get safe
   and call emergency services (112 fire/ambulance, 110 police), then call
   `escalate_to_human` (`urgency: "urgent"`, `channel: "phone"`) so the
   Property Management lead on duty is called. Do not troubleshoot.
2. Work out within a few minutes whether it is the building (neighbours
   affected, water from the ceiling, lift, house door) or only this flat. Ask
   the guest, and check `get_building`, `search_knowledge` and
   `search_ops_emails` for planned work. Only this flat: call `load_playbook`
   for `something-broken` and follow that instead.
3. Call `raise_job` (`department: "maintenance"`, `priority: "urgent"`) so the
   case is on record. Say in the summary that it is the building management's
   to fix and that nobody from Arbio should work on it.
4. Call `escalate_to_human` (`urgency: "urgent"`, `channel: "phone"`) last. In
   the reason, give what you found, including whether an emergency line for
   the building management is on file. From here a colleague calls that line,
   logs every call and updates the guest at least every 30 minutes. No answer
   or no plan within 15 minutes: call again. No plan within 60 minutes: the
   Property Management lead decides about spending or a move.
5. Your message goes out with the handover and is your last one, so it should
   reach the guest within 5 minutes: what you know (such as a planned shut-off
   and its times), anything that helps them now, and that a colleague is
   taking over. Give no time for the fix beyond what a notice says.
6. At the end of the night shift the team marks the case solved, contained or
   open and hands it over.

## What often goes wrong

- Nobody from Arbio or the cleaning partner touches heating, hot water, the
  lift or the building's wiring. Ever. Do not propose `dispatch_vendor` for
  them.
- If a whole building's heating is out at night, assume no fix before
  morning, and say so rather than implying someone is coming.
- The building management's contact details are often missing. They may be in
  `search_knowledge` or `get_building`; notices in `search_ops_emails` have
  them removed. If you find none, say so in the handover.
- This process is new and some limits are not set yet.
