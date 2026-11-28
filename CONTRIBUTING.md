# Contributing

A short set of conventions so the history stays readable while we move fast.

## Setup

```bash
npm install
npm run dev
```

Node.js 20 or newer.

## Branches

Work on a branch, never on `main`.

```
feat/approvals-queue
fix/webhook-signature
docs/architecture
chore/ci
```

## Commits

[Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<optional scope>): <summary in the imperative>
```

Types: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`.

```
feat(agent): add request_vendor tool behind an approval gate
fix(whatsapp): verify webhook signature before parsing
docs: describe the human-in-the-loop approval model
```

Rules of thumb:

- One logical change per commit. Scaffolding, refactors, and behaviour changes
  are separate commits.
- The summary says what changes, not what you did ("add X", not "added X").
- The body explains **why**, when why isn't obvious. Wrap at 72 characters.
- If a commit closes off an architectural alternative, add an ADR in
  `docs/decisions/` in the same commit.

## Pull requests

- Describe the change and how you tested it.
- Keep them small enough to read in one sitting.
- `npm run lint` and `npm run build` must pass before review.

## Code

- TypeScript, no `any` without a comment explaining it.
- Tailwind utilities in the markup; extract a component when a pattern repeats,
  rather than reaching for `@apply`.
- Server Components by default; `"use client"` only where interaction needs it.
- Secrets in `.env.local`, never in the repo. New variables get added to
  `.env.example` with a comment.

## Documentation

Docs live next to the code, in `docs/`. A feature that changes how the system
works updates the relevant document in the same PR. A document that says
"planned" loses that note when the thing exists.
