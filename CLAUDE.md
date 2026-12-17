# Dispute Evidence and Claim Platform

Prototype: Node 22 + TypeScript (tsx), Express 5, SQLite (`node:sqlite`), React + Vite, `docx` + `pdfkit` for the pack, Claude API (`@anthropic-ai/sdk`, model `claude-sonnet-5-5`) for drafting with an offline template fallback.

## Engineering standards

Security, clean code, maintainability and the verification workflow are in AGENTS.md (one source, shared with other agents). Follow them on every change:

@AGENTS.md

Short version:
- Every case route checks access with `need()`.
- Validate every input on the server.
- SQL is always parameterised.
- Only `HttpError` messages reach the user.
- Audit every change to case data.
- No secrets or case data in code, logs or commits.
- Reuse `ui.tsx` / `shared.tsx` before adding anything.
- Every change keeps the app compliant with OWASP Top 10 (2025); the AGENTS.md table says how and how to check each category.
- Typecheck, build, walkthrough and a browser check before saying it is done.

## Skills (in `.claude/skills/`)

Taken from the eqindex project (Emil Kowalski skills, ponytail, design-taste-frontend) plus impeccable (pbakaus/impeccable), ui-ux-pro-max (nextlevelbuilder/ui-ux-pro-max-skill) and superpowers (obra/superpowers).

- `ponytail` is on by default (level full) for every coding task: smallest complete change, reuse existing helpers, no new dependency for trivial things; end replies with 1-2 lines on what was skipped and the risks. Never cut validation at trust boundaries, data-loss error handling, security or accessibility. Off only when the user says "stop ponytail" / "normal mode".
- Before creating or changing UI, load `emil-design-eng` (review in a Before/After/Why table) and `impeccable` (this app is an Operate-mode surface: read `reference/craft-floor.md` and `reference/operate.md`). Use `ui-ux-pro-max` for palette/typography/UX rule checks.
- superpowers: use `systematic-debugging` for bugs and `verification-before-completion` before claiming work is done.

## Commands

- `npm run seed` creates demo users and the demo case; `npm run demo:walkthrough` runs the full first-build demo through the API and writes the pack to `demo/`.
- `npm run dev:api` + `npm run dev:web` for development; `npm run build && npm start` for a single server on :3001.
