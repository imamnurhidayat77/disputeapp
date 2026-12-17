// What a case is waiting on from a person, in work order. Used by Home (all cases) and the case overview.
// Each item names one thing to do; the client turns its kind into a sentence and a button.
import { all, get, J } from "./db.ts";
import { sourceChanges } from "./ai.ts";

export type Todo = { kind: string; case_id: number; n?: number; claim_id?: number; ref?: string; title?: string; status?: string; library?: string; first?: boolean };

// A document still named after its file, or with no date, or (outside correspondence) no parties. Same rule as the client's missingDetails.
const missingDetails = (d: any) => d.kind !== "csv" && (/\.[a-z0-9]{2,4}$/i.test(d.title) || !d.doc_date || (d.library !== "correspondence" && !J(d.parties, []).length));
const LATEST = "version_no=(SELECT MAX(version_no) FROM documents x WHERE COALESCE(x.version_group, x.id)=COALESCE(d.version_group, d.id))";

export function caseTodo(caseId: number): Todo[] {
  const out: Todo[] = [];
  const nDocs = get("SELECT COUNT(*) n FROM documents WHERE case_id=? AND deleted_at IS NULL", caseId).n;
  if (!nDocs) return [{ kind: "start", case_id: caseId }];
  const missing = all(`SELECT title, kind, library, doc_date, parties FROM documents d WHERE case_id=? AND deleted_at IS NULL AND parent_id IS NULL AND ${LATEST}`, caseId).filter(missingDetails);
  if (missing.length) out.push({ kind: "details", case_id: caseId, n: missing.length, library: missing[0].library });

  const claims = all(`SELECT k.id, k.ref, k.title, k.status, k.remedy_type, k.amount, k.summary, k.detail,
      (SELECT COUNT(*) FROM evidence_links l JOIN evidence e ON e.id=l.evidence_id WHERE l.claim_id=k.id AND e.deleted_at IS NULL) links FROM claims k WHERE case_id=? AND deleted_at IS NULL ORDER BY sort_order, id`, caseId);
  if (!claims.length) out.push({ kind: "noclaims", case_id: caseId });
  for (const k of claims) {
    const base = { case_id: caseId, claim_id: k.id, ref: k.ref, title: k.title };
    if (k.status === "approved") {
      const v = get("SELECT inputs FROM claim_versions WHERE claim_id=? ORDER BY version_no DESC LIMIT 1", k.id);
      const n = v ? sourceChanges(J(v.inputs)).length : 0;
      if (n) out.push({ kind: "stale", ...base, n });
      continue;
    }
    if (!k.links) { out.push({ kind: "noevidence", ...base }); continue; }
    // A money claim is written once its amount is known, so Write waits for the amount.
    if (k.remedy_type !== "non_financial" && k.amount == null) { out.push({ kind: "noamount", ...base }); continue; }
    if (k.summary || k.detail) { out.push({ kind: "approve", ...base, status: k.status }); continue; }
    // A fresh AI summary waits for a person to confirm the material before any draft is written.
    const last = (stage: string) => get("SELECT MAX(id) id FROM ai_runs WHERE claim_id=? AND stage=?", k.id, stage).id ?? 0;
    const sum = last("summarise");
    out.push({ kind: sum && sum > last("confirm") ? "confirm" : "draft", ...base });
  }
  const lastApproval = get("SELECT MAX(v.approved_at) at FROM claim_versions v JOIN claims c ON c.id=v.claim_id WHERE c.case_id=?", caseId).at;
  const lastPack = get("SELECT MAX(issued_at) at FROM packs WHERE case_id=?", caseId).at;
  if (lastApproval && (!lastPack || lastApproval > lastPack)) out.push({ kind: "pack", case_id: caseId, first: !lastPack });
  return out;
}
