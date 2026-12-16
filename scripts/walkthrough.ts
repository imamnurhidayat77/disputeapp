// End-to-end "first build" demonstration, driven through the HTTP API exactly as the UI does it.
// Usage: npm run seed && npm run demo:walkthrough
import fs from "node:fs";
import { app } from "../server/index.ts";
import { createSession, COOKIE } from "../server/auth.ts";

const sessions: Record<number, string> = {};
const auth = (user: number) => ({ cookie: `${COOKIE}=${(sessions[user] ??= createSession(user))}` });

const server = app.listen(0);
const port = (server.address() as any).port;
const base = `http://localhost:${port}/api`;
async function api(method: string, url: string, body?: any, user = 1) {
  const isForm = body instanceof FormData;
  const r = await fetch(base + url, { method, headers: { ...auth(user), ...(isForm || !body ? {} : { "content-type": "application/json" }) }, body: isForm ? body : body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${url}: ${r.status} ${j.error}`);
  return j;
}
const step = (s: string) => console.log(`\n== ${s}`);
const upload = async (cid: number, library: string, file: string, mime: string, extra: Record<string, string> = {}) => {
  const fd = new FormData();
  fd.append("library", library);
  for (const [k, v] of Object.entries(extra)) fd.append(k, v);
  fd.append("files", new Blob([fs.readFileSync(file)], { type: mime }), file.split("/").pop());
  return (await api("POST", `/cases/${cid}/documents`, fd)).ids[0];
};
/** Select a passage the way the viewer does: find it on a page and send page + character offsets. */
async function highlight(docId: number, passage: string) {
  const d = await api("GET", `/documents/${docId}`);
  for (const p of d.pages) {
    const norm = p.text.replace(/\s+/g, " ");
    const i = norm.indexOf(passage);
    if (i < 0) continue;
    // map normalised offsets back to raw offsets
    let raw = 0, n = 0;
    const map: number[] = [];
    while (raw < p.text.length) { if (/\s/.test(p.text[raw])) { let j = raw; while (j < p.text.length && /\s/.test(p.text[j])) j++; map[n++] = raw; raw = j; } else { map[n++] = raw; raw++; } }
    map[n] = p.text.length;
    const start = map[i], end = map[i + passage.length - 1] + 1;
    return { page: p.n, start, end, extract: p.text.slice(start, end) };
  }
  throw new Error("passage not found: " + passage);
}

const cases = await api("GET", "/cases");
const kase = cases.find((c: any) => c.reference === "RB2-2025-01");
if (!kase) throw new Error("Run npm run seed first");
const cid = kase.id;

step("Import an email, a contract and the financial ledger");
const emailId = await upload(cid, "correspondence", "demo/email.eml", "message/rfc822");
const contractId = await upload(cid, "contracts", "demo/contract.pdf", "application/pdf", { title: "Construction Contract - Rimu Bay Apartments Stage 2", version_label: "Executed v1.0", doc_date: "2025-03-03", parties: "Rimu Bay Developments Ltd, Totara Civil Ltd" });
const ledgerId = await upload(cid, "financial", "demo/ledger.csv", "text/csv", { title: "Project ledger: claims, schedules and receipts", doc_date: "2025-09-30" });
console.log({ emailId, contractId, ledgerId });
await api("PATCH", `/documents/${emailId}`, { important: true, review_status: "reviewed" });
await api("PATCH", `/documents/${contractId}`, { important: true, review_status: "reviewed" });

step("Create two claims");
const c1 = (await api("POST", `/cases/${cid}/claims`, { title: "Payment of amounts due under the Contract", remedy_type: "financial" })).id;
const c2 = (await api("POST", `/cases/${cid}/claims`, { title: "Extension of time and delay costs for Level 3 access delay", remedy_type: "both", remedy_text: "An extension of time of 21 Working Days and delay costs under clause 8.5.", relation_type: "overlaps", relation_claim_id: c1, relation_note: "the delay costs are included in the C-01 total" })).id;

step("Highlight a passage in the email and link it to BOTH claims");
const h1 = await highlight(emailId, "The Principal acknowledges that the late delivery of the Principal-supplied structural steel delayed your access to Level 3 by 21 days, from 4 August to 25 August 2025, and that the additional fire-stopping described in VO-3 is required because of the revised steel connection details.");
const ev1 = await api("POST", `/cases/${cid}/evidence`, { document_id: emailId, ...h1, explanation: "The Engineer admits the Principal's late steel caused a 21-day delay and that VO-3 work was required.", links: [
  { claim_id: c1, point: "VO-3 fire-stopping was required work caused by the Principal's revised steel details", relation: "supports" },
  { claim_id: c2, point: "Delay of 21 days was caused by late Principal-supplied steel", relation: "supports" },
] });
const h1b = await highlight(emailId, "The Principal does not accept the quoted price of $48,500 for VO-3. In our view the work should be valued at no more than $31,000 using the schedule rates.");
const ev1b = await api("POST", `/cases/${cid}/evidence`, { document_id: emailId, ...h1b, explanation: "The Principal disputes the VO-3 price.", links: [{ claim_id: c1, point: "Value of VO-3", relation: "contradicts" }] });
console.log(ev1.citation, "| links:", ev1.links.map((l: any) => `${l.claim_ref} ${l.relation}`).join(", "));
console.log(ev1b.citation);

step("Highlight clauses in the contract");
const h2 = await highlight(contractId, "If the Engineer does not respond within that period, the Variation is deemed to be approved at the Contractor's quoted price.");
const ev2 = await api("POST", `/cases/${cid}/evidence`, { document_id: contractId, ...h2, explanation: "Deemed approval of a variation at the quoted price if the Engineer does not respond within 10 Working Days.", links: [{ claim_id: c1, point: "VO-3 deemed approved at $48,500", relation: "supports" }] });
const h3 = await highlight(contractId, "the Contractor shall also be paid delay costs at the rate of $2,450.00 per Working Day of delay");
const ev3 = await api("POST", `/cases/${cid}/evidence`, { document_id: contractId, ...h3, explanation: "Agreed daily delay cost rate.", links: [{ claim_id: c2, point: "Delay costs rate of $2,450 per Working Day", relation: "supports" }] });
const h4 = await highlight(contractId, "Any amount not paid when due shall bear interest at the rate of 10% per annum");
const ev4 = await api("POST", `/cases/${cid}/evidence`, { document_id: contractId, ...h4, explanation: "Contractual interest on late payment.", links: [{ claim_id: c1, point: "Interest at 10% p.a. on unpaid amounts", relation: "supports" }] });
for (const e of [ev2, ev3, ev4]) console.log(e.citation);

step("Add a strategy note tagged to a claim");
const note = await api("POST", `/cases/${cid}/notes`, { title: "VO-3 deemed approved under cl. 10.4", note_type: "argument",
  body: "The Variation Request for VO-3 was submitted on 28 July 2025. The Engineer's 14 August email expressly says it is not a formal response under clause 10, so no response was given within 10 Working Days and VO-3 is deemed approved at the quoted $48,500. The Engineer has also admitted the work was required.",
  claim_ids: [c1], evidence_ids: [ev1.id, ev2.id] });
await api("POST", `/cases/${cid}/notes`, { title: "Counter: Principal will argue the email was a response valuing VO-3", note_type: "counterargument", body: "Expect the Principal to say the 14 August email valued VO-3 under clause 10.6 at $31,000. Answer: the email itself disclaims being a formal response.", claim_ids: [c1] });
await api("POST", `/cases/${cid}/notes`, { title: "Gap: proof of date VO-3 request received", note_type: "question", body: "We need the transmittal for the 28 July Variation Request to prove the 10 Working Day period expired.", claim_ids: [c1] });
console.log("note", note.id, note.claims.map((c: any) => c.ref));

step("Run two financial scenarios against the same ledger");
const s1 = (await api("POST", `/cases/${cid}/scenarios`, { name: "Actual: as scheduled by the Engineer", description: "What actually happened: scheduled amounts less payments received.", config: {
  period: { from: "2025-03-01", to: "2025-09-30" },
  lines: [{ key: "scheduled", label: "Amounts scheduled by the Engineer", category: "certified", basis: "Payment schedules (cl. 14.2)" }],
  less: [{ key: "paid", label: "Payments received", category: "payment" }],
  assumptions: ["Engineer's payment schedules are accepted as correct", "No variation or delay costs"] } })).id;
const s2 = (await api("POST", `/cases/${cid}/scenarios`, { name: "Contract entitlement", description: "Payment claims in full, VO-3 deemed approved at quoted price, delay costs at the cl. 8.5 rate, interest at the cl. 14.6 rate.", config: {
  period: { from: "2025-03-01", to: "2025-09-30" },
  lines: [
    { key: "claimed", label: "Payment claims 1-5 as claimed", category: "progress_claim", basis: "cl. 14.1, no valid reasons given for reductions" },
    { key: "vo3", label: "Variation VO-3 at quoted price", category: "variation", basis: "deemed approval, cl. 10.4" },
    { key: "delay", label: "Delay costs, 21 Working Days at $2,450", category: "delay_cost", basis: "cl. 8.5" }],
  less: [{ key: "paid", label: "Payments received", category: "payment" }],
  interest: { rate_pa: 10, from: "2025-10-01", to: "2026-12-01", basis: "cl. 14.6" },
  assumptions: ["VO-3 deemed approved at the quoted price", "Payment schedule reductions not supported by reasons", "Interest from 1 October 2025 to 1 December 2026"] } })).id;
const r1 = await api("POST", `/scenarios/${s1}/run`);
const r2 = await api("POST", `/scenarios/${s2}/run`);
console.log(r1, r2);

step("Extract a report result as evidence and link it to C-01; cite the report lines as each claim amount");
const ev5 = await api("POST", `/cases/${cid}/evidence`, { report_id: r2.id, scope: "result", key: "result", explanation: "Total due under the Contract including interest.", links: [{ claim_id: c1, point: "Amount due under the Contract", relation: "supports" }] });
const ev6 = await api("POST", `/cases/${cid}/evidence`, { report_id: r2.id, scope: "result", key: "delay", explanation: "Delay cost calculation.", links: [{ claim_id: c2, point: "Delay costs quantum", relation: "supports" }] });
const ev7 = await api("POST", `/cases/${cid}/evidence`, { report_id: r1.id, scope: "result", key: "result", explanation: "Even on the Engineer's own schedules, this amount remains unpaid.", links: [{ claim_id: c1, point: "Minimum undisputed amount outstanding", relation: "context" }] });
console.log(ev5.citation, "|", ev6.citation, "|", ev7.citation);

async function aiFlow(claimId: number, resultKey: string, principal: string, alternatives: string[]) {
  const s = await api("POST", `/claims/${claimId}/summarise`);
  console.log(`summary (${s.engine}):`, s.output.proposed_position.slice(0, 160), "...");
  console.log("  supporting:", s.output.supporting.length, "conflicting:", s.output.conflicting.length, "gaps:", s.output.gaps.length);
  const claim = await api("GET", `/claims/${claimId}`);
  await api("POST", `/claims/${claimId}/confirm`, { summary: s.output.proposed_position, principal, alternatives,
    note_ids: claim.notes.map((n: any) => n.id), evidence_ids: claim.evidence.map((e: any) => e.id), report_ids: claim.reports.map((r: any) => r.id),
    amount_report_id: r2.id, amount_result_key: resultKey });
  const d = await api("POST", `/claims/${claimId}/draft`);
  console.log(`draft (${d.engine}): amount`, d.output.amount, "| evidence", d.output.attached_evidence.map((a: any) => a.ref).join(","), "| gaps", d.output.gaps.length);
  const v = await api("POST", `/claims/${claimId}/approve`, { amount_status: "provisional" });
  console.log("approved claim version", v.version_no);
}
step("Summarise -> confirm -> draft -> approve C-01");
await aiFlow(c1, "result", "VO-3 is deemed approved under clause 10.4 at the quoted price, and the payment schedule reductions were not supported by reasons, so the full payment claims are due with interest.", ["If VO-3 was not deemed approved, it must be valued at fair and reasonable rates under clause 10.6, which the Contractor says is the quoted price."]);
step("Summarise -> confirm -> draft -> approve C-02");
await aiFlow(c2, "delay", "The Principal's late supply of structural steel delayed Level 3 access by 21 days, entitling the Contractor to an extension of time under clause 8.3 and delay costs under clause 8.5.", []);

step("Re-run the contract scenario: creates FR-2 v2, claims keep citing FR-2 v1");
const r2b = await api("POST", `/scenarios/${s2}/run`);
const c1now = await api("GET", `/claims/${c1}`);
console.log("new report", r2b.ref, "| C-01 changes visible to author:", c1now.changes_since_approval);

step("Generate and issue the dispute pack (Word + PDF)");
const pack = await api("POST", `/cases/${cid}/packs`);
const packs = await api("GET", `/cases/${cid}/packs`);
console.log("issued", packs[0].title);
const manifest = await api("GET", `/packs/${pack.id}/manifest`);
console.log("manifest:", manifest.claims.length, "claims,", manifest.evidence.length, "evidence items,", manifest.reports.map((r: any) => r.ref).join(", "));
for (const fmt of ["docx", "pdf"]) {
  const r = await fetch(`${base}/packs/${pack.id}/${fmt}`, { headers: auth(1) });
  const buf = Buffer.from(await r.arrayBuffer());
  fs.writeFileSync(`demo/output_pack_v${pack.version_no}.${fmt}`, buf);
  console.log(fmt, buf.length, "bytes -> demo/output_pack_v" + pack.version_no + "." + fmt);
}

step("Permissions: the viewer cannot edit");
try { await api("POST", `/cases/${cid}/notes`, { title: "x" }, 3); console.log("UNEXPECTED: viewer could write"); }
catch (e: any) { console.log("viewer blocked:", e.message); }
server.close();
