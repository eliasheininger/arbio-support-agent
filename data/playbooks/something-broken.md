# Something in the flat is broken

**Teams:** Guest Communication, Property Management, technician, owner, cleaning partner

## Steps

1. Call `get_apartment`, `get_scheduled_work` (avoid duplicating an existing
   repair), `search_ops_emails` (check for building-wide maintenance notices),
   and `search_knowledge`. Try safe remote troubleshooting with the guest
   first and note what you tried. If the guest reports a specific appliance
   model or error code not covered by `search_knowledge`, use `search_web` to
   verify safe troubleshooting steps before deciding whether a technician is
   needed. If it turns out to affect the whole building, call `load_playbook`
   for `building-emergency`.
2. Once a real fault is confirmed, call `raise_job`
   (`department: "maintenance"`) with a concise technician-ready summary,
   priority, and details of what was reported, what any photos showed, and
   what was tried. Same-day habitability faults (active leak, no heating in
   winter, no hot water, broken lock) are `urgent`; next-day repairs are
   `high`; non-urgent repairs wait until after the guest leaves
   (`medium`/`low`).
3. Visits during a stay are announced and nobody enters if the guest says no,
   so ask the guest for entry permission and preferred timing when a visit is
   needed. Look up the right trade via `find_team_or_vendor` and propose
   `dispatch_vendor`: that proposal is the decision landing on Property
   Management's desk. Deciding is not yours, but asking is — so ask, rather
   than telling the guest that visits are out of your hands.
4. If the repair is over budget or involves any change to the flat, propose
   `contact_owner` so Property Management gets the owner's written consent
   first.
5. Property Management checks the work, closes the job, and tells whoever
   reported the problem. Confirm with the guest that the issue is actually
   resolved before calling `close_case`.

## What often goes wrong

- The job is closed but the problem is still there. Confirm with the guest.
- At weekends there are few technicians, so non-urgent repairs wait until
  Monday. Say so rather than implying someone comes today.
- Technicians must not promise guests dates or money.
- Arbio's own pages disagree on who assigns a repair job to a technician —
  always propose `dispatch_vendor` and let the operator route it.
