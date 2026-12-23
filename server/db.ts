import "./env.ts";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

export const DATA_DIR = process.env.DATA_DIR || path.resolve("data");
fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, "platform.db"));
// busy_timeout lets writes wait out the brief locks Litestream takes while it copies the WAL (Cloudflare deploy).
db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS cases (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, reference TEXT, description TEXT,
  parties TEXT NOT NULL DEFAULT '[]',           -- [{name, role}]
  outcome_sought TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS case_members (
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('owner','editor','viewer')),
  PRIMARY KEY (case_id, user_id)
);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  library TEXT NOT NULL CHECK (library IN ('correspondence','contracts','legal','reports','financial')),
  title TEXT NOT NULL,
  kind TEXT NOT NULL,                 -- email | pdf | text | image | csv
  file_path TEXT, mime TEXT, sha256 TEXT,
  version_group INTEGER,              -- id of first version
  version_no INTEGER NOT NULL DEFAULT 1,
  version_label TEXT,
  parent_id INTEGER REFERENCES documents(id),  -- attachment -> email
  doc_date TEXT, parties TEXT NOT NULL DEFAULT '[]',
  sender TEXT, recipients TEXT, subject TEXT, message_id TEXT, thread_id TEXT, in_reply_to TEXT,
  important INTEGER NOT NULL DEFAULT 0,
  review_status TEXT NOT NULL DEFAULT 'unreviewed' CHECK (review_status IN ('unreviewed','in_review','reviewed')),
  pages TEXT NOT NULL DEFAULT '[]',    -- [{n, label, text}] text segments used for highlighting
  created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  row_no INTEGER NOT NULL, tx_date TEXT NOT NULL, reference TEXT, description TEXT,
  category TEXT NOT NULL, amount REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS scenarios (
  id INTEGER PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  name TEXT NOT NULL, description TEXT,
  config TEXT NOT NULL,               -- assumptions, period, multipliers, adjustments
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY,
  scenario_id INTEGER NOT NULL REFERENCES scenarios(id) ON DELETE CASCADE,
  case_id INTEGER NOT NULL,
  ref TEXT NOT NULL,                  -- e.g. FR-1 v2
  version_no INTEGER NOT NULL,
  snapshot TEXT NOT NULL,             -- immutable: source data, period, assumptions, adjustments, calculation, result
  result REAL NOT NULL,
  created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS claims (
  id INTEGER PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  ref TEXT NOT NULL, title TEXT NOT NULL,
  remedy_type TEXT NOT NULL DEFAULT 'financial' CHECK (remedy_type IN ('financial','non_financial','both')),
  amount REAL, amount_basis TEXT, amount_report_id INTEGER REFERENCES reports(id), amount_result_key TEXT,
  amount_status TEXT NOT NULL DEFAULT 'provisional' CHECK (amount_status IN ('provisional','confirmed')),
  remedy_text TEXT,
  relation_type TEXT NOT NULL DEFAULT 'independent' CHECK (relation_type IN ('independent','overlaps','alternative')),
  relation_claim_id INTEGER REFERENCES claims(id), relation_note TEXT,
  summary TEXT, detail TEXT, attached_evidence TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','in_review','approved')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS evidence (
  id INTEGER PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  ref TEXT NOT NULL,                  -- EV-001
  kind TEXT NOT NULL DEFAULT 'passage' CHECK (kind IN ('passage','image','report','table','figure','transaction')),
  document_id INTEGER REFERENCES documents(id),
  report_id INTEGER REFERENCES reports(id),
  extract TEXT NOT NULL,
  location TEXT NOT NULL,             -- {page, page_label, clause, message_id, row, start, end, label, table, key}
  explanation TEXT,
  created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS evidence_links (
  id INTEGER PRIMARY KEY,
  evidence_id INTEGER NOT NULL REFERENCES evidence(id) ON DELETE CASCADE,
  claim_id INTEGER NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
  point TEXT NOT NULL,
  relation TEXT NOT NULL CHECK (relation IN ('supports','contradicts','context')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (evidence_id, claim_id, point)
);
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
  note_type TEXT NOT NULL DEFAULT 'argument' CHECK (note_type IN ('argument','counterargument','question','note')),
  status TEXT NOT NULL DEFAULT 'working' CHECK (status IN ('working','approved','set_aside')),
  whole_dispute INTEGER NOT NULL DEFAULT 0,
  version_no INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS note_claims (note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE, claim_id INTEGER NOT NULL REFERENCES claims(id) ON DELETE CASCADE, PRIMARY KEY (note_id, claim_id));
CREATE TABLE IF NOT EXISTS note_evidence (note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE, evidence_id INTEGER NOT NULL REFERENCES evidence(id) ON DELETE CASCADE, PRIMARY KEY (note_id, evidence_id));
CREATE TABLE IF NOT EXISTS ai_runs (
  id INTEGER PRIMARY KEY,
  claim_id INTEGER NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
  stage TEXT NOT NULL CHECK (stage IN ('summarise','confirm','draft')),
  inputs TEXT NOT NULL, output TEXT NOT NULL, engine TEXT NOT NULL,
  created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS claim_versions (
  id INTEGER PRIMARY KEY,
  claim_id INTEGER NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
  version_no INTEGER NOT NULL,
  content TEXT NOT NULL,              -- approved four sections + amount
  inputs TEXT NOT NULL,               -- exact note/evidence/report versions + fingerprints
  approved_by INTEGER, approved_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS packs (
  id INTEGER PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  version_no INTEGER NOT NULL, title TEXT,
  docx_path TEXT NOT NULL, pdf_path TEXT NOT NULL, manifest TEXT NOT NULL,
  issued_by INTEGER, issued_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Chronology events a person accepted from the AI's suggestions, each tied to a quote in a document.
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  event_date TEXT NOT NULL, title TEXT NOT NULL,
  document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL, page INTEGER, quote TEXT,
  created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- What the AI found when it read a document for the chronology, so asking again gives the same answer.
-- part_key is a fingerprint of the text that was read: changed text is read again.
CREATE TABLE IF NOT EXISTS event_reads (
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  part_key TEXT NOT NULL, events TEXT NOT NULL,
  PRIMARY KEY (document_id, part_key)
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY, case_id INTEGER, user_id INTEGER, action TEXT NOT NULL, detail TEXT,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// Additive upgrade: the edited executive summary for the next dispute pack.
if (!(db.prepare("PRAGMA table_info(cases)").all() as any[]).some((c) => c.name === "exec_summary")) db.exec("ALTER TABLE cases ADD COLUMN exec_summary TEXT");
// Additive upgrade: an owner can switch AI off for a case, so nothing from it is sent to the AI provider.
if (!(db.prepare("PRAGMA table_info(cases)").all() as any[]).some((c) => c.name === "ai_off")) db.exec("ALTER TABLE cases ADD COLUMN ai_off INTEGER NOT NULL DEFAULT 0");
// Additive upgrade: Trash. A deleted case, document, evidence item, claim, scenario, note or chronology event keeps its row with deleted_at set,
// so references from history stay valid and it can be restored; rows that only join things are kept in trash.extra.
for (const t of ["cases", "documents", "evidence", "claims", "scenarios", "notes", "events"])
  if (!(db.prepare(`PRAGMA table_info(${t})`).all() as any[]).some((c) => c.name === "deleted_at")) db.exec(`ALTER TABLE ${t} ADD COLUMN deleted_at TEXT`);
// Additive upgrade: a file unpacked from a zip attachment points at that zip, so it is not unpacked twice
// and a zip found inside it is not opened.
if (!(db.prepare("PRAGMA table_info(documents)").all() as any[]).some((c) => c.name === "from_zip")) db.exec("ALTER TABLE documents ADD COLUMN from_zip INTEGER");
// Additive upgrade: a forwarded email's original header and its chain of forwards (server/forward.ts).
// NULL: not checked yet; "": not a forward; otherwise JSON.
if (!(db.prepare("PRAGMA table_info(documents)").all() as any[]).some((c) => c.name === "forwarded")) db.exec("ALTER TABLE documents ADD COLUMN forwarded TEXT");
// Additive upgrade: the stored file's size in bytes (NULL for rows from before, until it is filled in at start).
if (!(db.prepare("PRAGMA table_info(documents)").all() as any[]).some((c) => c.name === "size")) db.exec("ALTER TABLE documents ADD COLUMN size INTEGER");
db.exec(`CREATE TABLE IF NOT EXISTS trash (
  id INTEGER PRIMARY KEY, case_id INTEGER NOT NULL, kind TEXT NOT NULL, item_id INTEGER NOT NULL, label TEXT NOT NULL,
  extra TEXT NOT NULL DEFAULT '{}', deleted_by INTEGER, deleted_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
// Important passages: a reader's own marks in a document's text. They are not evidence, so no claim or pack uses them;
// they live and go with their document (hidden while it is in the Trash, removed when it is deleted forever).
db.exec(`CREATE TABLE IF NOT EXISTS highlights (
  id INTEGER PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  page INTEGER NOT NULL, start INTEGER NOT NULL, "end" INTEGER NOT NULL, extract TEXT NOT NULL,
  created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (document_id, page, start, "end")
)`);

// OCR text of an evidence item as corrected by a person; the text the machine read stays in extract / location.
if (!(db.prepare("PRAGMA table_info(evidence)").all() as any[]).some((c) => c.name === "extract_fix")) db.exec("ALTER TABLE evidence ADD COLUMN extract_fix TEXT");
// A second library a document also shows in (it stays in its own); and the zip a file dropped into a library came out of.
if (!(db.prepare("PRAGMA table_info(documents)").all() as any[]).some((c) => c.name === "also_library")) db.exec("ALTER TABLE documents ADD COLUMN also_library TEXT");
if (!(db.prepare("PRAGMA table_info(documents)").all() as any[]).some((c) => c.name === "zip_name")) db.exec("ALTER TABLE documents ADD COLUMN zip_name TEXT");
// An important area of a page image ({x, y, w, h} in fractions of the page); NULL for a marked passage of text.
if (!(db.prepare("PRAGMA table_info(highlights)").all() as any[]).some((c) => c.name === "region")) db.exec("ALTER TABLE highlights ADD COLUMN region TEXT");

export function all<T = any>(sql: string, ...p: any[]): T[] {
  return db.prepare(sql).all(...p) as T[];
}
export function get<T = any>(sql: string, ...p: any[]): T | undefined {
  return db.prepare(sql).get(...p) as T | undefined;
}
export function run(sql: string, ...p: any[]) {
  const r = db.prepare(sql).run(...p);
  return { id: Number(r.lastInsertRowid), changes: Number(r.changes) };
}
export function tx<T>(fn: () => T): T {
  db.exec("BEGIN");
  try {
    const r = fn();
    db.exec("COMMIT");
    return r;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
export function audit(caseId: number | null, userId: number | null, action: string, detail?: any) {
  run("INSERT INTO audit (case_id, user_id, action, detail) VALUES (?,?,?,?)", caseId, userId, action, detail ? JSON.stringify(detail) : null);
}
export const J = (s: string | null | undefined, d: any = null) => (s ? JSON.parse(s) : d);
