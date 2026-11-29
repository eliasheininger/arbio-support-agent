# Playbooks

How Arbio handles each kind of case, taken from `HOW_WE_WORK.md` in the
hackathon brief.

These are **not** in the system prompt. The agent works out what kind of case
it is dealing with and calls `load_playbook`, which puts one of these into the
conversation. Eleven processes in one prompt would be mostly irrelevant on
every turn, and the agent would read none of them properly.

Each file keeps the brief's own four parts, because all four change what the
agent should do:

- **Teams** — who is involved, which decides what the agent may do alone.
- **Steps** — the order of work. "Fix first, compensate second" is an order.
- **What often goes wrong** — the most useful part. These are the failures
  Arbio actually sees, and an agent that knows them avoids them.
- **Not settled** — where Arbio's own pages disagree. The agent should not
  invent an answer where the business has not got one; it should ask.

Written as prose rather than JSON on purpose: the reader is a language model.

## Learned playbooks

`learned/` holds what operators have approved out of the suggestions the agent
drafts from finished cases (`src/lib/agent/learner.ts`):

- `learned/<id>.md` — a playbook for a kind of case none of these covers.
- `learned/<built-in id>.addendum.md` — notes shown under "Learned edge cases"
  at the end of a built-in playbook, whose own text is never changed.
- `learned/drafts/` — suggestions nobody has decided yet. Not loadable, and not
  committed.

With the `playbooks` tables in Postgres these files are a copy and the database
decides. Without them the files are the store.
