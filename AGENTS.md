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
- Deleting a case, document, evidence item, claim or scenario moves it to the Trash (`server/trash.ts`): the row keeps `deleted_at`, and it can be restored. Anything an approved claim version or an issued pack relies on cannot be deleted. Every new query on those tables must add `deleted_at IS NULL`, and `caseOf` already treats deleted rows as not found.

## 1b. OWASP Top 10 (2025) compliance

The app must pass every category below. When you change code in an area, keep its controls and re-run the checks for that row. A change that weakens a control needs an explicit reason in the commit message and a replacement control.

| # | Category | How this app meets it | Where | How to check |
|---|---|---|---|---|
| A01 | Broken Access Control | Membership check on every case route (`need`). Child records resolve their case server-side (`caseOf`). Cross-case references are rejected (`idsInCase`). Viewers are read-only and owners alone manage access. Admin routes use `needAdmin`. Non-admins see only the user names and emails they need. | `server/index.ts` | Another user's case or claim returns 403. Linking a claim or evidence from another case returns 400. A viewer's write returns 403. |
| A02 | Security Misconfiguration | CSP, `nosniff`, `X-Frame-Options`, `Referrer-Policy`, HSTS in production, `x-powered-by` off. Internal errors are generic. The container runs as the non-root `node` user. No default accounts: the first admin is created at setup. | `server/index.ts`, `Dockerfile` | `curl -I` shows the headers. Errors never contain SQL or paths. |
| A03 | Software Supply Chain Failures | Few dependencies, locked by `package-lock.json`, installed with `npm ci`. No CDN scripts: everything is bundled and served from our origin. | `package.json` | `npm audit` shows 0 vulnerabilities before each release. Every new package is justified in its commit. |
| A04 | Cryptographic Failures | scrypt (N=2^17, r=8, p=1) with a per-user salt; the cost is stored in the hash and older hashes are upgraded at sign-in. Session tokens are 256-bit random, stored only as SHA-256. Cookies are `HttpOnly`, `SameSite=Lax` and `Secure` in production. HTTPS is required in production (HSTS). | `server/auth.ts` | A new hash starts with `scrypt2$131072$`. No secret appears in logs, the client or git. |
| A05 | Injection | SQL only through `?` parameters; identifiers only from code constants. Every input is validated (`text`, `oneOf`, `num`, `idsInCase`, `bodyIsSane`). React escapes output and there is no `dangerouslySetInnerHTML`. Unsafe upload types are served as downloads. Document text sent to the AI is data, and a person reviews and approves every draft. | `server/validate.ts`, `server/index.ts` | SQL in search returns no extra rows. A bad enum, a non-number amount or a huge or nested body returns 400. |
| A06 | Insecure Design | Least privilege (owner, editor, viewer). Approved claim versions and issued packs are immutable. Changed sources mark claims as stale and need re-approval. Files and data stay in `DATA_DIR`. Limits on upload size, body size and sign-in attempts. | whole app | Editing an approved claim moves it to In review, and the approved version stays in history. |
| A07 | Authentication Failures | Passwords of at least 10 characters. Rate limit per IP and email. The same message and timing for unknown emails. A new session token at each sign-in. Sessions end on logout, password change, reset or disable, and expire after 14 days. | `server/auth.ts` | After 8 failed sign-ins the response is 429. An unknown email takes as long as a wrong password. |
| A08 | Software or Data Integrity Failures | No deserialization of untrusted objects: JSON only, with checked shapes. Pack manifests record which claim versions, evidence and reports went in. Builds come from the lockfile. | `server/pack.ts` | The pack manifest matches the approved versions. |
| A09 | Security Logging and Alerting Failures | The audit log records every case change, sign-in, failed sign-in (email and IP), user administration and access change. Server errors are logged with their cause. Documents, passwords and tokens are never logged. | `audit()` in `server/db.ts` | A failed sign-in adds an `account.login_failed` row. |
| A10 | Mishandling of Exceptional Conditions | One error handler: `HttpError` gives a message for the user, everything else is logged and answered generically. Bad JSON returns 400, too-large uploads 413, constraint violations 400. A missing stored file returns 404 instead of crashing. Multi-step writes run in transactions (`tx`). Unhandled rejections are logged. | `server/errors.ts`, `server/index.ts` | Malformed JSON returns 400. A missing file returns 404. The server keeps running. |

**Before every release**, run:
- `npm audit`
- `npm run typecheck && npm run build`
- the walkthrough on a scratch `DATA_DIR`
- the refusal checks in the table above: wrong case, wrong role, cross-case id, bad input, cross-site write, missing file

Record anything not yet covered as a known risk.

**Known risk:** the sign-in rate limit is kept in memory. It is enough for one server; move it to the database before running more than one instance.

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
- Pages use the full content width. Only running text (page descriptions, document body) keeps a readable line length.
- Modern and clean, but never plain: clear hierarchy, one accent, tinted area icons, no flat walls of grey. No decoration for its own sake.
- A first-time user must understand the flow without training: the sidebar follows the work order (Collect, Build, Claim, Issue), the case overview shows the next step, and technical terms carry a short explanation.
- The sidebar holds only what users need. Developer pages (such as `/ui`) are never linked from it, and no destination appears twice.
- Do not show a row of zero counts or empty charts. Hide them until there is something to show and offer the next action instead.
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
