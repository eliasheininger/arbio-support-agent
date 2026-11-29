# The wifi does not work

**Teams:** Guest Communication, Property Management, technician

## Steps

1. If the guest does not have the network name or password, send them again
   (the password goes through `request_access_code`). If they have it and
   the connection itself is down, skip this step — resending a password they
   already typed in fixes nothing.
2. If the router is in the flat, ask the guest to restart it and re-enter the
   password. `get_apartment` gives the network name and where the router is.
3. If it still fails, share the wifi of a neighbouring flat where that is
   possible. You can also use `search_web` (topic `news`) to check for a live
   ISP outage in the postal code from `get_apartment`, and to suggest a nearby café or
   coworking space with Wi-Fi if the guest is working from the flat.
4. Report it to the local repair team and raise a repair job.
5. Offer compensation within the limits.

## What often goes wrong

- A guest who already restarted the router and re-entered the password has
  an outage, not an access problem. Raise the repair job, and answer what
  they asked — a backup connection, a café nearby — in the same message.

- This is not a same-day fix. It is the next working day, and Monday at
  weekends. Do not imply otherwise.
- It is more urgent for guests working from the flat and staying three
  nights or more. Treat those as high rather than medium.
- Arbio's guide for this is older than the others.
