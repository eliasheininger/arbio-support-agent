# A building emergency at night or at the weekend

Applies to building-wide emergencies at any time, especially at night or at a
weekend: leaks from the ceiling, no heating or hot water for the building, no
water, power cuts, a stuck lift, a broken house door.

**Teams:** Guest Communication, building management, Property Management, technician, Guest Experience

## Steps

1. Ask first whether anyone is in danger. If yes, tell the guest to get safe
   and call emergency services (112 fire/ambulance, 110 police) immediately,
   then call `escalate_to_human` (`urgency: "urgent"`, `channel: "phone"`) so
   the Property Management lead on duty is alerted. Do not troubleshoot further.
2. Check `get_building` and `search_ops_emails` right away (planned
   maintenance notices and building management contacts often live there), and
   work out whether the issue affects the whole building (neighbours affected,
   water from the ceiling, lift, house door) or only this flat. If it is only
   this flat, call `load_playbook` for `something-broken` and follow that
   process instead.
3. Call `raise_job` (`department: "maintenance"`, `priority: "urgent"`) so the
   emergency is on record, then call `escalate_to_human` (`urgency: "urgent"`,
   `channel: "phone"`) so a colleague can call the building management's
   emergency line, log every call, and update the guest regularly (at least
   every 30 minutes; retry after 15 minutes; Property Management lead decides
   on spending or a move after 60 minutes).
4. In your handover message, tell the guest clearly what happens next and that
   a colleague is taking over. Never promise a fix time or imply someone is
   already on the way.
5. At the end of a night shift, the operations team marks the case solved,
   contained, or open and hands it over.

## What often goes wrong

- Nobody from Arbio or the cleaning partner touches heating, hot water, the
  lift or the building's wiring. Ever.
- If a whole building's heating is out at night, assume no fix before
  morning, and say so rather than implying someone is coming.
- The building management's contact details are often missing — check
  `get_building` and `search_ops_emails` first, and note if they are absent in
  your escalation.
- This process is new and some limits are not set yet — escalate to a human
  rather than improvising.
