# Something in the flat is broken

**Teams:** Guest Communication, Property Management, technician, owner, cleaning partner

## Steps

1. Call `get_apartment`, `get_building`, `get_scheduled_work` (is a repair
   already planned?), `search_ops_emails` and `search_knowledge`. If it affects
   the whole building, call `load_playbook` for `building-emergency`.
2. Try to fix it remotely with the guest first, and write down what you tried.
   For a model or error code that is not covered, use `search_web` to verify
   safe troubleshooting steps.
3. Call `raise_job` (`department: "maintenance"`): closest standard type, short
   description, what the photos show, a priority and, in the details, a due
   date. Urgent means the next day. Less urgent means after the guest leaves.
4. Needs somebody on site: look up the trade with `find_team_or_vendor` and
   propose `dispatch_vendor` in the same turn. Property Management decides
   whether to fix, postpone or replace, within budget, and that proposal puts
   the decision on their desk. Deciding is not yours, but asking is, so ask
   rather than telling the guest that visits are out of your hands.
5. Visits during a stay are announced. Nobody enters if the guest says no. In
   the message that goes with the proposal, ask whether someone may come in and
   when suits; do not hold the proposal back for the answer. If they say no,
   call `cancel_job`.
6. Over budget, or any change to the flat: Property Management gets the owner's
   written consent first. `get_building` and `search_knowledge` say what each
   owner wants, such as a call above a sum or before anyone enters. Put that in
   the dispatch reason. If it clearly needs consent first and can wait, propose
   `contact_owner` instead.
7. Property Management checks the work and closes the job. Confirm with the
   guest that it works before calling `close_case`.

## What often goes wrong

- The job is closed but the problem is still there. Confirm with the guest.
- At weekends there are few technicians, so non-urgent repairs wait until
  Monday. Say so rather than implying someone comes today.
- Technicians must not promise guests dates or money.
- Arbio's own pages disagree on who assigns a repair job to a technician.
