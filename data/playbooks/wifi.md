# The wifi does not work

**Teams:** Guest Communication, Property Management, technician

## Steps

1. Call `get_apartment` (for the Wi-Fi network name and where the router is),
   `search_knowledge`, and `search_ops_emails`. You are never given the Wi-Fi
   password — if the guest needs the password re-sent, propose
   `request_access_code` (`what: "wifi_password"`).
2. If the router is in the flat, ask the guest to restart it (power off for 30
   seconds, then back on) and reconnect to the network name from
   `get_apartment`.
3. If it still fails, use `search_web` (topic `news`) to check for a live ISP
   outage in the postal code from `get_apartment`, and suggest a nearby café
   or coworking space with Wi-Fi if the guest is working from the flat. Do not
   try to look up or share a neighbouring flat's Wi-Fi password (cross-unit
   credentials are blocked; only a human operator may arrange an alternative).
4. Call `raise_job` (`department: "maintenance"`) with what was tried, using
   `high` priority for guests working from the flat and staying three nights
   or more (`medium` otherwise). If an on-site visit is needed, look up a
   vendor via `find_team_or_vendor` and propose `dispatch_vendor`.
5. Fix first, compensate second. Only after the outage duration and impact are
   clear (or if the guest asks), propose `offer_compensation` so a human
   decides — never promise compensation or quote a limit yourself.

## What often goes wrong

- This is not a same-day fix. It is the next working day, and Monday at
  weekends. Do not imply otherwise.
- It is more urgent for guests working from the flat and staying three
  nights or more. Treat those as `high` rather than `medium`.
- Arbio's guide for this is older than the others — escalate via
  `escalate_to_human` rather than improvising if anything is unclear.
