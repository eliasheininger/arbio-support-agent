# The wifi does not work

**Teams:** Guest Communication, Property Management, technician

## Steps

1. Call `get_apartment` for the network name and where the router is, and
   `search_knowledge`. Give the guest the name. If they need the
   password again, propose `request_access_code` (`what: "wifi_password"`); you
   are not given it.
2. If the router is in the flat, ask the guest to restart it and enter the
   password again.
3. If it still fails, use `search_web` (`topic: "news"`) to check for a live
   ISP outage in the postal code from `get_apartment`, and to suggest a nearby
   café or coworking space if the guest is working from the flat. Arbio can
   share a neighbouring flat's wifi where that is possible, but only a colleague
   can arrange that, so mention it in the job.
4. Call `raise_job` (`department: "maintenance"`) with what was tried. If it
   needs a visit, propose `dispatch_vendor` in the same turn.
5. Fix first, compensate second. When the fault is confirmed and clearly not
   fixed soon, propose `offer_compensation`, without an amount unless a
   colleague named one.

## What often goes wrong

- This is not a same-day fix. It is the next working day, and Monday at
  weekends. Do not imply otherwise.
- It is more urgent for guests working from the flat and staying three
  nights or more. Treat those as `high` rather than `medium`.
- Arbio's guide for this is older than the others.
