# Dispute Evidence and Claim Platform (prototype)

A working prototype of the "first build to demonstrate": one complete case from imported correspondence and contract through evidence, claims, financial scenarios, AI-assisted drafting and an exported Word + PDF dispute pack in which every citation and claimed amount traces back to a source version or report version.

## Run it

Requirements: Node 22+, `pdftotext` and `pdftoppm` (poppler-utils) on the PATH. On a Mac where `brew install poppler` is not possible, `npm run setup:pdf` builds PDFKit stand-ins into `tools/bin`, which the server finds automatically.

```bash
npm install
npm run build             # build the web app
npm start                 # http://localhost:3001
```

On first visit the app asks you to create the administrator account. The administrator adds the rest of the team under **Users** (each with a temporary password they change under **Your account**); case owners then grant each person owner, editor or viewer access per case.

Production settings (for Cloudflare see `deploy/cloudflare/README.md`): `NODE_ENV=production` (session cookie marked Secure; serve over HTTPS), `TRUST_PROXY=1` when behind a reverse proxy, `DATA_DIR` for the database and files, `PORT`.

Optional demo data: `npm run seed` adds three demo people (no passwords; an administrator can set one) and an empty demo case. If you run it before creating the administrator, the administrator becomes an owner of that case.

Optional: set `ANTHROPIC_API_KEY` to draft with Claude (`claude-sonnet-5-5`). Without it the app uses a clearly labelled offline template so the whole flow still runs.

To replay the full demo automatically: `npm run demo:walkthrough` (after `npm run seed`, on a fresh `data/`). It imports `demo/email.eml`, `demo/contract.pdf` and `demo/ledger.csv`, highlights passages, links one evidence item to two claims, adds strategy notes, runs two scenarios, extracts report results as evidence, runs summarise → confirm → draft → approve for both claims, re-runs a scenario to show versioning, issues the pack to `demo/output_pack_v1.docx/.pdf`, and checks that a viewer cannot edit.

Development: `npm run dev:api` and `npm run dev:web` (Vite on :5173, proxying `/api`).

## How the brief maps to the build

| Brief | Where |
|---|---|
| Case workspace, six libraries, per-case permissions | Side nav per case; `case_members` roles owner / editor / viewer enforced on every API call |
| Search and filter by library, date, party, review status, linked claim | Library pages and evidence register |
| Mark important, extract evidence, link to claims as three separate actions | Document viewer: star button, text selection → extract panel, claim links on each item |
| Unique ref, extract, source + version, precise location, explanation | `evidence` table: `EV-001`, page/clause/message/row/char offsets; contract clause auto-detected |
| Click a citation to open the original at that location | Citations open the viewer scrolled to the highlight; PDFs also open at `#page=N` |
| One item → many claims with point + supports/contradicts/context | `evidence_links`; the item is stored once and reused |
| Scenarios against the same records, saved reports, versioned reruns | `scenarios` + immutable `reports` snapshots (source, period, assumptions, adjustments, calculation, result) |
| Extract a whole report, table or specific result as evidence | Report page: extract whole report, calculation table, or any line |
| Claim keeps citing the selected report version | Claims store the report id; newer runs are flagged, never swapped silently |
| Claim with four sections, provisional/confirmed, non-financial, overlap/alternative | Claim Builder; overlapping and alternative claims are excluded from the pack total |
| Summarise → Confirm → Draft → Review and approve | Claim Builder tab 2; confirmed inputs restrict the draft; approved versions store the exact input versions and fingerprints; source changes are listed before regenerating |
| Word for review, PDF for issue, fixed order, dated versions | `server/pack.ts`; cover + executive summary, claim schedule, detailed claims, evidence index + exhibits (with the cited PDF page), traceability appendix; strategy notes never exported |

## Prototype limits

- Sign-in is email + password (scrypt hashes, httpOnly session cookie, 14-day sessions, sign-in rate limit, same-origin check on writes). There is no SSO, email invitations or self-service password reset yet: an administrator resets passwords.
- Files are stored on local disk (or R2 on Cloudflare, see `deploy/cloudflare/README.md`) and data in SQLite. One server instance only: SQLite has a single writer.
- Text is read from PDF (scanned pages with OCR), emails (.eml and Outlook .msg), Word (.docx), Excel (.xlsx), plain text and CSV, and from a .zip of them. Word's automatic clause numbers are worked out from the file's numbering rules (`server/wordnumbers.ts`), because they are not part of its text. Older .doc and .xls files are kept with their email but not read. Financial scenarios calculate from CSV only.
- The financial engine sums categories with multipliers, deductions, adjustments and simple interest. Richer contract formulas would be added per dispute type.
- The demo output in `demo/` was made with the offline template, without AI. A case owner can switch AI off for a case under Access & permissions.
