// Trash: deleting a case, document, evidence item, claim, scenario, note or chronology event sets deleted_at and records a trash row, so it can be
// restored. Anything an approved claim version or an issued dispute pack relies on cannot be deleted: the record they
// cite must stay intact (corrections go through a new version instead).
import { all, get, run, tx, audit, J } from "./db.ts";
import { fail } from "./errors.ts";
import { deleteBlob } from "./storage.ts";
import { dropThumbs } from "./thumbs.ts";

export type TrashKind = "case" | "document" | "evidence" | "claim" | "scenario" | "note" | "event";
const inList = (ids: number[]) => ids.map(() => "?").join(",") || "NULL";

/** What approved claim versions and issued packs of a case rely on: id -> the first thing that uses it, for the refusal message. */
function usage(caseId: number) {
  const ev = new Map<number, string>(), doc = new Map<number, string>(), rep = new Map<number, string>();
  const mark = (m: Map<number, string>, id: any, who: string) => { if (id != null && !m.has(Number(id))) m.set(Number(id), who); };
  const fromInputs = (inp: any, who: string) => {
    for (const e of inp?.evidence || []) { mark(ev, e.id, who); mark(doc, e.document_id, who); mark(rep, e.report_id, who); }
    for (const r of inp?.reports || []) mark(rep, r.id, who);
  };
  for (const v of all("SELECT v.inputs, v.version_no, k.ref FROM claim_versions v JOIN claims k ON k.id=v.claim_id WHERE k.case_id=?", caseId))
    fromInputs(J(v.inputs, {}), `approved claim ${v.ref} (version ${v.version_no})`);
  for (const p of all("SELECT version_no, manifest FROM packs WHERE case_id=?", caseId)) {
    const m = J(p.manifest, {}), who = `dispute pack v${p.version_no}`;
    for (const c of m.claims || []) fromInputs(c.inputs, who);
    for (const d of m.documents || []) mark(doc, d.id, who);
    for (const r of m.reports || []) mark(rep, r.id, who);
  }
  // A report that is relied on also pins the ledger files it was calculated from.
  for (const [rid, who] of rep) for (const s of J(get("SELECT snapshot FROM reports WHERE id=?", rid)?.snapshot, {})?.sources || []) mark(doc, s.document_id, who);
  return { ev, doc, rep };
}

const refuse = (what: string, who: string) => fail(409, `${what} cannot be deleted: ${who} relies on it. Approved versions and issued packs keep their sources; issue a new version instead.`);

function record(caseId: number, kind: TrashKind, itemId: number, label: string, extra: any, userId: number) {
  run("INSERT INTO trash (case_id, kind, item_id, label, extra, deleted_by) VALUES (?,?,?,?,?,?)", caseId, kind, itemId, label, JSON.stringify(extra), userId);
  audit(caseId, userId, `${kind}.delete`, { id: itemId, label, ...extra });
}
const markDeleted = (table: string, ids: number[]) => ids.length && run(`UPDATE ${table} SET deleted_at=datetime('now') WHERE deleted_at IS NULL AND id IN (${inList(ids)})`, ...ids);

export function trashDocument(caseId: number, id: number, userId: number) {
  const d = get("SELECT id, title, version_group FROM documents WHERE id=? AND case_id=? AND deleted_at IS NULL", id, caseId);
  if (!d) fail(404, "Document not found.");
  // A document goes with all its versions and its attachments, so nothing points at half of it.
  const group = all("SELECT id FROM documents WHERE case_id=? AND deleted_at IS NULL AND COALESCE(version_group, id)=COALESCE(?, ?)", caseId, d.version_group, d.id).map((r) => r.id);
  const docs = [...group, ...all(`SELECT id FROM documents WHERE deleted_at IS NULL AND parent_id IN (${inList(group)})`, ...group).map((r) => r.id)];
  const u = usage(caseId);
  for (const x of docs) if (u.doc.has(x)) refuse(`"${d.title}"`, u.doc.get(x)!);
  const ev = all(`SELECT id, ref FROM evidence WHERE deleted_at IS NULL AND document_id IN (${inList(docs)})`, ...docs);
  for (const e of ev) if (u.ev.has(e.id)) refuse(`"${d.title}" (its evidence ${e.ref})`, u.ev.get(e.id)!);
  for (const s of all("SELECT name, config FROM scenarios WHERE case_id=? AND deleted_at IS NULL", caseId))
    if ((J(s.config, {}).source_document_ids || []).some((x: number) => docs.includes(Number(x)))) fail(409, `"${d.title}" cannot be deleted: the financial scenario "${s.name}" calculates from it. Change or delete the scenario first.`);
  tx(() => {
    markDeleted("documents", docs); markDeleted("evidence", ev.map((e) => e.id));
    record(caseId, "document", id, d.title, { documents: docs, evidence: ev.map((e) => e.id) }, userId);
  });
  return { evidence: ev.length };
}

export function trashEvidence(caseId: number, id: number, userId: number) {
  const e = get("SELECT id, ref FROM evidence WHERE id=? AND case_id=? AND deleted_at IS NULL", id, caseId);
  if (!e) fail(404, "Evidence not found.");
  const u = usage(caseId);
  if (u.ev.has(id)) refuse(`Evidence ${e.ref}`, u.ev.get(id)!);
  tx(() => { markDeleted("evidence", [id]); record(caseId, "evidence", id, e.ref, { evidence: [id] }, userId); });
}

export function trashClaim(caseId: number, id: number, userId: number) {
  const c = get("SELECT id, ref, title FROM claims WHERE id=? AND case_id=? AND deleted_at IS NULL", id, caseId);
  if (!c) fail(404, "Claim not found.");
  const v = get("SELECT MAX(version_no) n FROM claim_versions WHERE claim_id=?", id).n;
  if (v) fail(409, `${c.ref} cannot be deleted: it has an approved version (v${v}), which dispute packs may cite. Edit it to start a new version instead.`);
  const rel = get("SELECT ref FROM claims WHERE case_id=? AND deleted_at IS NULL AND relation_claim_id=?", caseId, id);
  if (rel) fail(409, `${c.ref} cannot be deleted: ${rel.ref} is marked as overlapping or alternative to it. Change ${rel.ref} first.`);
  tx(() => { markDeleted("claims", [id]); record(caseId, "claim", id, `${c.ref} ${c.title}`, { claims: [id] }, userId); });
}

export function trashScenario(caseId: number, id: number, userId: number) {
  const s = get("SELECT id, name FROM scenarios WHERE id=? AND case_id=? AND deleted_at IS NULL", id, caseId);
  if (!s) fail(404, "Scenario not found.");
  const reps = all("SELECT id, ref FROM reports WHERE scenario_id=?", id);
  const u = usage(caseId);
  for (const r of reps) if (u.rep.has(r.id)) refuse(`"${s.name}" (report ${r.ref})`, u.rep.get(r.id)!);
  const ids = reps.map((r) => r.id);
  const cl = get(`SELECT ref FROM claims WHERE case_id=? AND deleted_at IS NULL AND amount_report_id IN (${inList(ids)})`, caseId, ...ids);
  if (cl) fail(409, `"${s.name}" cannot be deleted: ${cl.ref} takes its amount from it. Change the amount source on ${cl.ref} first.`);
  const ev = all(`SELECT id, ref FROM evidence WHERE deleted_at IS NULL AND report_id IN (${inList(ids)})`, ...ids);
  for (const e of ev) if (u.ev.has(e.id)) refuse(`"${s.name}" (its evidence ${e.ref})`, u.ev.get(e.id)!);
  tx(() => {
    markDeleted("scenarios", [id]); markDeleted("evidence", ev.map((e) => e.id));
    record(caseId, "scenario", id, s.name, { scenarios: [id], evidence: ev.map((e) => e.id) }, userId);
  });
  return { evidence: ev.length };
}

/** Notes and chronology events: nothing else points at them for good, so they can always go to the Trash. */
export function trashSimple(kind: "note" | "event", caseId: number, id: number, userId: number) {
  const table = `${kind}s`, x = get(`SELECT title FROM ${table} WHERE id=? AND case_id=? AND deleted_at IS NULL`, id, caseId);
  if (!x) fail(404, "Not found");
  tx(() => { markDeleted(table, [id]); record(caseId, kind, id, x.title, { [table]: [id] }, userId); });
}

export function trashCase(caseId: number, userId: number) {
  const k = get("SELECT id, title FROM cases WHERE id=? AND deleted_at IS NULL", caseId);
  if (!k) fail(404, "Case not found.");
  const p = get("SELECT MAX(version_no) n FROM packs WHERE case_id=?", caseId).n;
  if (p) fail(409, `This case cannot be deleted: dispute pack v${p} has been issued from it, and the record behind an issued pack is kept.`);
  const a = get("SELECT k.ref FROM claim_versions v JOIN claims k ON k.id=v.claim_id WHERE k.case_id=? LIMIT 1", caseId);
  if (a) fail(409, `This case cannot be deleted: claim ${a.ref} has an approved version, and approved versions are kept.`);
  tx(() => { markDeleted("cases", [caseId]); record(caseId, "case", caseId, k.title, { cases: [caseId] }, userId); });
}

export function listTrash(caseId: number) {
  return all("SELECT t.id, t.kind, t.item_id, t.label, t.extra, t.deleted_at, u.name deleted_by FROM trash t LEFT JOIN users u ON u.id=t.deleted_by WHERE t.case_id=? AND t.kind!='case' ORDER BY t.id DESC", caseId)
    .map((t) => ({ ...t, extra: undefined, evidence: (J(t.extra, {}).evidence || []).length }));
}

/** Put a trash row back. Refused while something it belongs to is itself still in the Trash. */
export function restore(trashId: number, userId: number) {
  const t = get("SELECT * FROM trash WHERE id=?", trashId);
  if (!t) fail(404, "That item is no longer in the Trash.");
  const x = J(t.extra, {});
  if (t.kind === "evidence") {
    const e = get("SELECT e.ref, d.title, d.deleted_at dd, s.name, s.deleted_at sd FROM evidence e LEFT JOIN documents d ON d.id=e.document_id LEFT JOIN reports r ON r.id=e.report_id LEFT JOIN scenarios s ON s.id=r.scenario_id WHERE e.id=?", t.item_id);
    if (e?.dd) fail(409, `Restore the document "${e.title}" first: ${e.ref} comes from it.`);
    if (e?.sd) fail(409, `Restore the financial scenario "${e.name}" first: ${e.ref} comes from it.`);
  }
  tx(() => {
    const undo = (table: string, ids: number[] = []) => ids.length && run(`UPDATE ${table} SET deleted_at=NULL WHERE id IN (${inList(ids)})`, ...ids);
    undo("cases", x.cases); undo("documents", x.documents); undo("evidence", x.evidence); undo("claims", x.claims); undo("scenarios", x.scenarios); undo("notes", x.notes); undo("events", x.events);
    run("DELETE FROM trash WHERE id=?", trashId);
    audit(t.case_id, userId, `${t.kind}.restore`, { id: t.item_id, label: t.label });
  });
  return { kind: t.kind as TrashKind, item_id: t.item_id, case_id: t.case_id };
}

/** Delete forever: the stored files of a trashed document or case are removed through storage.ts, with the document text,
 *  and the item can no longer be restored. The rows stay (hidden) so the audit log and links keep their ids. */
export async function purge(trashId: number, userId: number) {
  const t = get("SELECT * FROM trash WHERE id=?", trashId);
  if (!t) fail(404, "That item is no longer in the Trash.");
  const x = J(t.extra, {});
  const docIds: number[] = t.kind === "case" ? all("SELECT id FROM documents WHERE case_id=?", t.case_id).map((d) => d.id) : t.kind === "document" ? x.documents || [] : [];
  const docs = docIds.length ? all(`SELECT id, file_path FROM documents WHERE id IN (${inList(docIds)})`, ...docIds) : [];
  // Files first: a failure leaves the item in the Trash, and a retry is safe because a missing file is not an error.
  for (const d of docs) { if (d.file_path) await deleteBlob(d.file_path); dropThumbs(d.id); }
  tx(() => {
    // The fingerprint goes too: a document deleted forever is no longer a duplicate of anything imported later.
    if (docs.length) run(`UPDATE documents SET file_path=NULL, sha256=NULL, pages='[]' WHERE id IN (${inList(docs.map((d) => d.id))})`, ...docs.map((d) => d.id));
    // Important passages and the AI's event list quote the document text, so they go with it.
    if (docIds.length) run(`DELETE FROM highlights WHERE document_id IN (${inList(docIds)})`, ...docIds);
    if (docIds.length) run(`DELETE FROM event_reads WHERE document_id IN (${inList(docIds)})`, ...docIds);
    // A note's text and an event's quote are nowhere else: deleting them forever removes the row.
    if (t.kind === "note") run("DELETE FROM notes WHERE id=?", t.item_id);
    if (t.kind === "event") run("DELETE FROM events WHERE id=?", t.item_id);
    run("DELETE FROM trash WHERE id=?", trashId);
    audit(t.case_id, userId, `${t.kind}.purge`, { id: t.item_id, label: t.label, files: docs.filter((d) => d.file_path).length });
  });
}

export const trashCaseOf = (trashId: number) => get("SELECT case_id, kind FROM trash WHERE id=?", trashId);
