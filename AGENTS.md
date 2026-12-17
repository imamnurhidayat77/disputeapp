# Engineering standards: Dispute Evidence and Claim Platform

These rules apply to every agent and every person who changes this repository. The app holds confidential dispute material: evidence, contracts, financial data and legal strategy. Every change must keep it secure, correct and easy to maintain.

Stack: Node 22+ with TypeScript (run by `tsx`), Express 5, SQLite (`node:sqlite`), React + React Router + Vite, `docx` + `pdfkit` for the dispute pack, Claude API with an offline template fallback.

## 1. Security (non-negotiable)

### Authentication and sessions
- Passwords are hashed with scrypt (`server/auth.ts`). Never store, log or return a password or a hash.
- Sessions are opaque random tokens in an `HttpOnly`, `SameSite=Lax` cookie (`Secure` in production). Only a SHA-256 of the token is stored.
- Sign-in must not reveal whether an email exists: use the same message, and run the hash check (`DUMMY_HASH`) even for unknown emails.
- Changing a password ends every other session.
- Keep the rate limit on sign-in.

### Authorization
- Every case-scoped route calls `need(req, caseId)`, or `need(req, caseId, true)` for writes, before reading or changing anything.
- For routes addressed by a child id (document, claim, note, report, pack), load the row first, then call `need` with its `case_id`. Never trust a `case_id` sent by the client.
- Admin-only routes call `needAdmin(req)`.
- Viewers are read-only. The server enforces this; hiding a button is not enough.

### Input validation at the trust boundary
- Validate every request field on the server: type, length, and allowed values (whitelists for enums such as status or role).
- Reject bad input with `fail(400, "<message for the user>")`.
- SQL is always parameterised (`?` placeholders through `all` / `get` / `run`). Never build SQL from request values. Column names come only from code constants.
- Uploads go through `multer` with a size limit and are stored under `DATA_DIR`. Generated file names are never the user's path.
- Uploaded files are served inline only when the type is safe (PDF, images, plain text). Everything else downloads (`Content-Disposition: attachment`).

### Cross-site and browser hardening
- State-changing requests from another origin are refused (`Origin` / `Sec-Fetch-Site` check in `server/index.ts`). Do not remove it.
- Keep the security headers: CSP, `nosniff`, `X-Frame-Options`, `Referrer-Policy`, and HSTS in production.
- Do not loosen the CSP to fix a bug: fix the code instead.
- React escapes output. Never use `dangerouslySetInnerHTML` with document or user text.

### Errors and logging
- Messages the user may see are thrown as `HttpError` (`server/errors.ts`).
- Any other error is logged on the server and answered with a generic message. Stack traces, SQL and file paths never reach the browser.
- Do not log document contents, evidence text, passwords, tokens or API keys.

### Secrets and data
- Secrets (such as `ANTHROPIC_API_KEY`) come from the environment only. Never commit them, print them, or send them to the client.
- `data/` and real case files are never committed. Tests and demos use a scratch `DATA_DIR`.
- Text sent to the Claude API is only the material the user asked to draft from. The offline fallback must keep working when no key is set.

### Audit
- Every change to case data writes an `audit(...)` entry: who, what and which record.
- Approved claim versions and issued packs are immutable. Corrections create a new version.

## 2. Clean code and maintainability

### Structure
- **Server:** routes stay in `server/index.ts`, grouped by area. Logic that is more than a few lines goes in its own module (`ingest.ts`, `finance.ts`, `pack.ts`, `ai.ts`, `auth.ts`), so it can be tested without HTTP.
- **Client:**
  - pages go in `web/pages/`
  - shared hooks and layout go in `web/shared.tsx`
  - reusable UI goes in `web/ui.tsx` (form fields, DataTable, Modal, dialogs, toasts, Avatar, IconTile)
  - area colours and icons go in `web/areas.tsx`
- **Reuse before you add:** before writing a new component or helper, check `ui.tsx`, `shared.tsx` and `api.ts`. Never copy a component to tweak it: add a prop instead.

### Code
- **One job per function, named for what it does.** Prefer early returns to nested `if`s. Keep functions short enough to read in one screen.
- **TypeScript must pass** `npm run typecheck`. Avoid new `any` at module boundaries: type request bodies and API results where you touch them.
- **No dead code:** no commented-out blocks, no unused imports, and no `console.log` left behind (server errors go through the error handler).
- **Comments say why, not what:** one line above non-obvious rules (a legal or financial rule, a security check, a workaround).
- **Database changes are additive and idempotent** (`CREATE TABLE IF NOT EXISTS`, add a column only if it is missing), so existing databases upgrade on start.
- **Money:** use the existing helpers (`money`, `finance.ts`). Round only for display.
- **Dates:** stored as ISO `YYYY-MM-DD`, shown through `fmtDate`.

### Dependencies
- Do not add a dependency for something a few lines of code can do. Every new package needs a reason in the commit message.
- Pin through `package-lock.json`. Do not run tools that rewrite the lockfile without reason.

### UI and UX
- Light, professional Operate-mode UI: use the tokens in `web/styles.css` (zinc/ink neutrals, brand yellow for the main action, one colour per area).
- Short forms open in a `Modal`. Long forms get their own page.
- Every list has an empty state that says what to do next.
- Accessibility is required:
  - labels on every field
  - visible focus
  - keyboard reachable
  - colour never the only signal
  - no horizontal scroll at 375 px

## 3. Workflow

1. **Understand first:** read the code you are changing and the callers it affects.
2. **Smallest complete change:** solve the whole problem, nothing more. Never trade away validation, security, data-loss handling or accessibility to make a change smaller.
3. **Verify before you say it is done:**
   - `npm run typecheck` and `npm run build`
   - `DATA_DIR=<scratch> npm run seed && DATA_DIR=<scratch> npm run demo:walkthrough` after server changes (then `git checkout -- demo/`)
   - open every changed screen in a browser, desktop and 375 px wide
   - for security changes, test the refusal path too (wrong role, bad input, cross-site request)
4. **Commits:** one logical change per commit, with a message that says what changed and why. Never commit `.env`, `data/`, `dist/` or `tools/bin/`.
5. **Report honestly:** say what you checked, what you skipped, and any remaining risk.

## Commands

- `npm run seed`: demo users and the demo case.
- `npm run demo:walkthrough`: the full demo through the API, writing the pack to `demo/`.
- `npm run dev:api` + `npm run dev:web`: development.
- `npm run build && npm start`: single server on :3001.
- `npm run typecheck`: TypeScript check.
- `npm run setup:pdf`: builds the PDFKit stand-ins for `pdftotext` / `pdftoppm` on macOS when poppler is missing.
