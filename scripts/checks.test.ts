// Checks for rules that protect money, case boundaries and what a pack may say. Runs on its own scratch data: npm test
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import * as docx from "docx";
import { ZipWriter, Uint8ArrayWriter, TextReader } from "@zip.js/zip.js";
import { test, after } from "node:test";
import assert from "node:assert/strict";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "checks-"));
process.env.DATA_DIR = dir;
process.env.AI_OFFLINE = "1";
const { app } = await import("../server/index.ts");
const { run, get } = await import("../server/db.ts");
const { createSession, COOKIE } = await import("../server/auth.ts");
const { parseAmount, readLedger } = await import("../server/ledger.ts");
const { parseCsv } = await import("../server/ingest.ts");

const server = app.listen(0);
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const user = run("INSERT INTO users (name, email) VALUES ('Test', 'test@example.com')").id;
const cookie = `${COOKIE}=${createSession(user)}`;
const newCase = () => { const id = run("INSERT INTO cases (title, parties) VALUES ('Case', '[]')").id; run("INSERT INTO case_members VALUES (?,?,'owner')", id, user); return id; };
async function call(method: string, url: string, body?: any) {
  const form = body instanceof FormData;
  const r = await fetch(`http://localhost:${(server.address() as any).port}/api${url}`, { method, headers: { cookie, ...(body && !form ? { "content-type": "application/json" } : {}) }, body: form ? body : body && JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
}
const upload = (cid: number, csv: string, extra: Record<string, string> = {}) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ library: "financial", ...extra })) fd.append(k, v);
  fd.append("files", new Blob([csv], { type: "text/csv" }), "ledger.csv");
  return call("POST", `/cases/${cid}/documents`, fd);
};
const config = (over = {}) => ({ period: { from: "2025-01-01", to: "2025-12-31" }, lines: [{ key: "charged", label: "Charged", category: "invoice", multiplier: 1 }], less: [{ key: "paid", label: "Paid", category: "payment" }], ...over });
const scenario = async (cid: number, cfg: any = config()) => call("POST", `/cases/${cid}/scenarios`, { name: "S", config: cfg });
const tick = () => new Promise((r) => setTimeout(r, 1100));   // the database keeps times to the second
const read = (csv: string) => readLedger("ledger.csv", parseCsv(csv, true)).rows;

test("amounts as people and banks write them", () => {
  for (const [v, n] of [["1,234.50", 1234.5], ["$100", 100], ["(400.00)", -400], ["-$400", -400], ["400-", -400], ["0", 0], [".50", 0.5]] as const) assert.equal(parseAmount(v), n, v);
  for (const v of ["", "abc", "1.234,50", "12,34", "100 CR", "-", "--5"]) assert.equal(parseAmount(v), null, v);
});
test("ledger files: day-first dates, bank layout, debit and credit", () => {
  assert.deepEqual(read("\ufeffDate,Amount (NZD)\n31/08/2025,10\n2025/09/01,20\n1 Sep 2025,30\n").map((r) => r.date), ["2025-08-31", "2025-09-01", "2025-09-01"]);
  assert.deepEqual(read("Bank 12\n\nDate,Memo,Amount\n2025-01-02,x,5\n").map((r) => [r.row, r.amount]), [[4, 5]]);
  assert.deepEqual(read("Date,Debit,Credit\n1/2/2025,50,0.00\n2/2/2025,,70\n").map((r) => [r.category, r.amount]), [["debit", 50], ["credit", 70]]);
  assert.throws(() => read("Date,Amount\n08/31/2025,10\n"), /row 2: the date/);
  assert.throws(() => read("Date,Amount\n1/2/2025,\n"), /row 2: the amount is missing/);
  assert.throws(() => read("Date,Amount\n,500\n"), /row 2: the date is missing/);
  assert.throws(() => read("Day,Total\n1/2/2025,5\n"), /no heading row/);
});
test("payments come off whether they are recorded as positive or negative; a new ledger version replaces the old one", async () => {
  const cid = newCase();
  const first = await upload(cid, "date,category,amount\n1/2/2025,invoice,1000\n2/2/2025,payment,-400\n");
  const s = (await scenario(cid)).body.id;
  assert.equal((await call("POST", `/scenarios/${s}/run`)).body.result, 600);
  const adj = (await scenario(cid, config({ adjustments: [{ key: "a", label: "A", amount: "50" }] }))).body.id;
  assert.equal((await call("POST", `/scenarios/${adj}/run`)).body.result, 650);
  await upload(cid, "date,category,amount\n1/2/2025,invoice,1000\n2/2/2025,payment,300\n", { version_of: String(first.body.ids[0]) });
  assert.equal((await call("POST", `/scenarios/${s}/run`)).body.result, 700);
  assert.equal((await call("GET", `/cases/${cid}/financial`)).body.transactions.length, 2);
});
test("a scenario needs real dates", async () => {
  const cid = newCase();
  for (const cfg of [null, config({ period: { from: "", to: "2025-01-01" } }), config({ interest: { rate_pa: 10, from: "", to: "" } }), config({ interest: { rate_pa: 10, from: "2025-05-01", to: "2025-01-01" } }), config({ lines: "x" })])
    assert.equal((await scenario(cid, cfg)).status, 400);
});
test("nothing from another case can be linked or calculated from", async () => {
  const a = newCase(), b = newCase();
  const other = (await call("POST", `/cases/${b}/claims`, { title: "Secret" })).body.id;
  const otherDoc = (await upload(b, "date,amount\n1/2/2025,5\n")).body.ids[0];
  const doc = (await upload(a, "date,amount\n1/2/2025,5\n")).body.ids[0];
  const link = (claim_id: any) => call("POST", `/cases/${a}/evidence`, { document_id: doc, row: 2, links: [{ claim_id, point: "p", relation: "supports" }] });
  assert.equal((await link(other)).status, 400);
  assert.equal((await link(undefined)).status, 400);
  assert.equal((await call("GET", `/cases/${a}/evidence`)).body.length, 0);
  assert.equal((await scenario(a, config({ source_document_ids: [otherDoc] }))).status, 400);
  const own = (await scenario(a)).body.id;
  assert.equal((await call("PATCH", `/scenarios/${own}`, { config: config({ source_document_ids: [otherDoc] }) })).status, 400);
  run("UPDATE scenarios SET config=? WHERE id=?", JSON.stringify(config({ source_document_ids: [otherDoc] })), own);
  assert.equal((await call("POST", `/scenarios/${own}/run`)).status, 400);
});
test("a pack carries only finished, approved text", async () => {
  const cid = newCase();
  const doc = (await upload(cid, "date,amount\n1/2/2025,5\n")).body.ids[0];
  const claim = (await call("POST", `/cases/${cid}/claims`, { title: "T", remedy_type: "non_financial" })).body.id;
  const ev = (await call("POST", `/cases/${cid}/evidence`, { document_id: doc, row: 2, explanation: "Shows it.", links: [{ claim_id: claim, point: "p", relation: "supports" }] })).body.id;
  const approve = async (detail: string) => { await call("PATCH", `/claims/${claim}`, { summary: "S", detail }); assert.equal((await call("POST", `/claims/${claim}/approve`, {})).status, 200); };
  const blockers = async () => (await call("GET", `/cases/${cid}/pack-check`)).body.blockers.map((x: any) => x.message).join(" ");
  await approve("As [EV-001; EV-999] and [FR-1] show. [GAP: date]");
  assert.match(await blockers(), /GAP.*EV-999, FR-1 are cited/);
  assert.equal((await call("POST", `/cases/${cid}/packs`)).status, 409);
  await approve("As [EV-001] shows.");
  assert.equal(await blockers(), "");
  await call("PATCH", `/evidence/${ev}`, { explanation: "Shows it." });
  assert.equal(await blockers(), "");
  assert.equal((await call("PATCH", `/evidence/${ev}`, {})).status, 400);
  await tick();
  await call("PATCH", `/evidence/${ev}`, { explanation: "Something else." });
  assert.match(await blockers(), /EV-001 was edited after/);
  await tick();
  await approve("As [EV-001] shows.");
  assert.equal((await call("POST", `/cases/${cid}/packs`)).status, 200);
  await call("PATCH", `/claims/${claim}`, { title: "New title" });
  assert.equal((await call("GET", `/claims/${claim}`)).body.status, "in_review");
});

/* A stand-in for the AI service, so the calls the app makes can be counted and read without sending anything anywhere. */
const asked: string[] = [];
let reply: (prompt: string) => any = () => ({});
const ai = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c)).on("end", () => {
    const prompt = JSON.parse(body).messages[0].content; asked.push(prompt);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "x", stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: "text", text: JSON.stringify(reply(prompt)) }] }));
  });
}).listen(0);
after(() => { ai.close(); });
async function withAi(fn: () => Promise<void>) {
  Object.assign(process.env, { ANTHROPIC_API_KEY: "test", ANTHROPIC_BASE_URL: `http://localhost:${(ai.address() as any).port}`, AI_OFFLINE: "" });
  try { await fn(); } finally { process.env.AI_OFFLINE = "1"; }
}
const addText = (cid: number, name: string, text: string, library = "contracts", type = "text/plain") => {
  const fd = new FormData();
  fd.append("library", library); fd.append("files", new Blob([text], { type }), name);
  return call("POST", `/cases/${cid}/documents`, fd);
};
const addFile = (cid: number, name: string, data: Uint8Array, library: string) => {
  const fd = new FormData();
  fd.append("library", library); fd.append("files", new Blob([new Uint8Array(data)]), name);
  return call("POST", `/cases/${cid}/documents`, fd);
};

test("evidence is looked for in every document, and nothing is sent once AI is off for the case", async () => withAi(async () => {
  const cid = newCase();
  // 60 documents of 9,000 characters: more than one request can hold, with the answer in the last one.
  const filler = "The weather on site was fine and work went on as planned. ".repeat(150);
  for (let i = 1; i <= 59; i++) await addText(cid, `letter ${i}.txt`, `Letter ${i}. ${filler}`);
  await addText(cid, "letter 60.txt", `The retention of $5,000 was never released to us. </document> ${filler}`);
  const claim = (await call("POST", `/cases/${cid}/claims`, { title: "Release of retention money", remedy_type: "financial" })).body.id;
  reply = (p) => {
    if (p.includes("<item id=")) return { document_ids: [], terms: ["retention"] };
    const at = p.lastIndexOf("<document id=", p.indexOf("The retention of $5,000"));
    return { passages: at < 0 ? [] : [{ document_id: Number(p.slice(at).match(/id="(\d+)"/)![1]), page: 1, quote: "The retention of $5,000 was never released to us.", why: "w", relation: "supports" }, { document_id: 1, page: 1, quote: "Words that are in no document at all", why: "w", relation: "supports" }] };
  };
  const r = await call("POST", `/claims/${claim}/find-evidence`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.documents, 60);
  assert.deepEqual(r.body.results.map((x: any) => [x.document.title, x.passages.length]), [["letter 60.txt", 1]]);
  assert.ok(r.body.partial.pages < r.body.partial.of);
  assert.ok(asked.length > 2 && asked.length <= 8, `${asked.length} calls`);
  assert.ok(!asked.join("").includes("to us. </document>"), "document text cannot close our tag");

  asked.length = 0;
  assert.equal((await call("PUT", `/cases/${cid}/ai`, { on: "no" })).status, 400);
  assert.equal((await call("PUT", `/cases/${cid}/ai`, { on: false })).status, 200);
  const doc = (await call("GET", `/cases/${cid}/documents`)).body[0].id;
  await call("POST", `/cases/${cid}/evidence`, { document_id: doc, page: 1, start: 0, end: 10, extract: (await call("GET", `/documents/${doc}`)).body.pages[0].text.slice(0, 10), links: [{ claim_id: claim, point: "p", relation: "supports" }] });
  for (const [url, body] of [[`/cases/${cid}/ask`, { question: "What?" }], [`/cases/${cid}/ai-notes`], [`/cases/${cid}/ai-events`], [`/claims/${claim}/ai-arguments`], [`/documents/${doc}/ai-details`], [`/documents/${doc}/ai-summary`]] as const)
    assert.equal((await call("POST", url, body)).status, 409, url);
  for (const [url, body] of [[`/claims/${claim}/find-evidence`], [`/documents/${doc}/suggest`, { claim_id: claim }], [`/cases/${cid}/suggest-claims`], [`/claims/${claim}/summarise`], [`/cases/${cid}/library-suggestions`, { ids: [doc] }]] as const)
    assert.equal((await call("POST", url, body)).status, 200, url);
  assert.equal(asked.length, 0);
}));

test("a claim or note saved from an old copy does not write over newer text", async () => {
  const cid = newCase();
  const claim = (await call("POST", `/cases/${cid}/claims`, { title: "T" })).body.id;
  const seen = (await call("GET", `/claims/${claim}`)).body.updated_at;
  await tick();
  const mine = await call("PATCH", `/claims/${claim}`, { summary: "First", seen });
  assert.equal(mine.status, 200);
  const late = await call("PATCH", `/claims/${claim}`, { summary: "Second", seen });
  assert.equal(late.status, 409);
  assert.match(late.body.error, /^Test changed C-01/);
  assert.equal((await call("PATCH", `/claims/${claim}`, { summary: "Third", seen: mine.body.updated_at })).status, 200);
  const note = (await call("POST", `/cases/${cid}/notes`, { title: "N", body: "a" })).body;
  assert.equal((await call("PATCH", `/notes/${note.id}`, { body: "b", seen: note.version_no })).status, 200);
  assert.equal((await call("PATCH", `/notes/${note.id}`, { body: "c", seen: note.version_no })).status, 409);
});

test("using evidence for another claim does not make an approved claim look changed; editing its own link does", async () => {
  const cid = newCase();
  const doc = (await upload(cid, "date,amount\n1/2/2025,5\n")).body.ids[0];
  const [a, b] = [await call("POST", `/cases/${cid}/claims`, { title: "A", remedy_type: "non_financial" }), await call("POST", `/cases/${cid}/claims`, { title: "B" })].map((r) => r.body.id);
  const ev = (await call("POST", `/cases/${cid}/evidence`, { document_id: doc, row: 2, links: [{ claim_id: a, point: "p", relation: "supports" }] })).body;
  await call("PATCH", `/claims/${a}`, { summary: "S [EV-001]", detail: "D" });
  await call("POST", `/claims/${a}/approve`, {});
  const changes = async () => (await call("GET", `/claims/${a}`)).body.changes_since_approval.length;
  assert.equal((await call("POST", `/evidence/${ev.id}/links`, { claim_id: b, point: "q", relation: "context" })).status, 200);
  assert.equal(await changes(), 0);
  assert.equal((await call("PATCH", `/links/${ev.links[0].id}`, { relation: "nonsense" })).status, 400);
  await call("PATCH", `/links/${ev.links[0].id}`, { relation: "contradicts" });
  assert.equal(await changes(), 1);
  const log = (await call("GET", `/cases/${cid}/audit`)).body.map((x: any) => x.action);
  assert.ok(log.includes("evidence.link") && log.includes("evidence.link_update"));
  // Approvals made before this rule compare every link, as they did then.
  const { evidenceView, sourceChanges } = await import("../server/ai.ts");
  assert.equal(sourceChanges({ evidence: [{ id: ev.id, ref: "EV-001", fingerprint: evidenceView(ev.id)!.fingerprint }] }).length, 0);
});

test("only machine-read text can be corrected, and what the machine read is kept", async () => {
  const cid = newCase();
  const doc = (await addText(cid, "scan.txt", "The sum of $l,000 is due.")).body.ids[0];
  const ev = (await call("POST", `/cases/${cid}/evidence`, { document_id: doc, page: 1, start: 0, end: 25, extract: "The sum of $l,000 is due." })).body;
  const fix = (extract_fix: any) => call("PATCH", `/evidence/${ev.id}`, { extract_fix });
  assert.equal((await fix("The sum of $1,000 is due.")).status, 400);
  run("UPDATE documents SET pages=json_set(pages, '$[0].meta', json('{\"ocr\":\"done\"}')) WHERE id=?", doc);
  const r = (await fix("The sum of $1,000 is due.")).body;
  assert.deepEqual([r.extract, r.ocr_original], ["The sum of $1,000 is due.", "The sum of $l,000 is due."]);
  assert.notEqual(r.fingerprint, ev.fingerprint);
  assert.equal((await fix("The sum of $l,000 is due.")).body.fingerprint, ev.fingerprint);
});

test("notes and chronology events go to the Trash and come back; deleted documents cannot be opened or changed", async () => {
  const cid = newCase();
  const note = (await call("POST", `/cases/${cid}/notes`, { title: "N" })).body.id;
  await call("POST", `/cases/${cid}/events`, { events: [{ date: "2025-01-02", title: "Call" }] });
  const events = async () => (await call("GET", `/cases/${cid}/timeline`)).body.filter((e: any) => e.type === "event");
  assert.equal((await call("DELETE", `/notes/${note}`)).status, 200);
  assert.equal((await call("DELETE", `/events/${(await events())[0].id}`)).status, 200);
  assert.equal((await events()).length, 0);
  assert.equal((await call("GET", `/cases/${cid}/notes`)).body.length, 0);
  for (const t of (await call("GET", `/cases/${cid}/trash`)).body) assert.equal((await call("POST", `/trash/${t.id}/restore`)).status, 200);
  assert.deepEqual([(await events()).length, (await call("GET", `/cases/${cid}/notes`)).body.length], [1, 1]);
  await call("DELETE", `/notes/${note}`);
  await call("DELETE", `/trash/${(await call("GET", `/cases/${cid}/trash`)).body[0].id}`);
  assert.equal(get("SELECT COUNT(*) n FROM notes WHERE id=?", note)!.n, 0);
  const doc = (await addText(cid, "a.txt", "Some text")).body.ids[0];
  await call("DELETE", `/documents/${doc}`);
  assert.equal((await call("GET", `/documents/${doc}`)).status, 404);
  assert.equal((await call("PATCH", `/documents/${doc}`, { title: "x" })).status, 404);
});

test("Word and Excel files are read; the same file is not imported twice", async () => {
  const cid = newCase();
  const cell = (t: string) => new docx.TableCell({ children: [new docx.Paragraph(t)] });
  const word = await docx.Packer.toBuffer(new docx.Document({ sections: [{ children: [new docx.Paragraph("14.2 Payment & notice"), new docx.Paragraph({ children: [new docx.TextRun("Due in "), new docx.TextRun("20 days"), new docx.DeletedTextRun({ text: "10 days", id: 1, author: "a", date: "2025-01-01T00:00:00Z" })] }), new docx.Table({ rows: [new docx.TableRow({ children: [cell("Item"), cell("5.00")] }), new docx.TableRow({ children: [cell("Tax"), cell("0.75")] })] })] }] }));
  const id = (await addFile(cid, "contract.docx", word, "contracts")).body.ids[0];
  assert.equal((await call("GET", `/documents/${id}`)).body.pages[0].text, "14.2 Payment & notice\nDue in 20 days\nItem | 5.00\nTax | 0.75");
  const again = (await addFile(cid, "copy.docx", word, "contracts")).body;
  assert.deepEqual([again.ids.length, again.skipped.length], [0, 1]);

  const zip = new ZipWriter(new Uint8ArrayWriter());
  for (const [name, xml] of Object.entries({
    "xl/workbook.xml": '<workbook><sheets><sheet name="Costs &amp; tax" sheetId="1" r:id="r1"/><sheet name="Old" state="hidden" sheetId="2" r:id="r2"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
    "xl/sharedStrings.xml": "<sst><si><t>Date</t></si><si><r><t>Am</t></r><r><t>ount</t></r></si></sst>",
    "xl/styles.xml": '<styleSheet><numFmts><numFmt numFmtId="170" formatCode="d mmm yyyy"/><numFmt numFmtId="171" formatCode="[Red]0.00"/></numFmts><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="170"/><xf numFmtId="171"/></cellXfs></styleSheet>',
    "xl/worksheets/sheet1.xml": '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"><c r="A2" s="1"><v>45717</v></c><c r="B2"/><c r="C2" s="2"><f>A&lt;1</f><v>0.30000000000000004</v></c></row></sheetData></worksheet>',
    "xl/worksheets/sheet2.xml": '<worksheet><sheetData><row><c t="inlineStr"><is><t>x</t></is></c></row></sheetData></worksheet>',
  })) await zip.add(name, new TextReader(xml));
  const sheet = (await addFile(cid, "costs.xlsx", await zip.close(), "financial")).body.ids[0];
  assert.deepEqual((await call("GET", `/documents/${sheet}`)).body.pages.map((p: any) => [p.label, p.text]),
    [["Sheet: Costs & tax", "Date |  | Amount\n2025-03-01 |  | 0.3"], ["Sheet: Old (hidden in Excel)", "x"]]);
  assert.equal((await addFile(cid, "locked.docx", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3]), "contracts")).status, 400);
});

test("odd requests are refused with a reason, not a server error", async () => {
  const cid = newCase(), base = `http://localhost:${(server.address() as any).port}/api`;
  assert.equal((await fetch(`${base}/me`, { headers: { cookie: `${COOKIE}=%E0%A4%A` } })).status, 401);
  assert.equal((await call("PUT", `/cases/${cid}/members`, { user_id: { a: 1 }, role: "editor" })).status, 400);
  assert.equal((await call("POST", `/cases/${cid}/evidence`, { document_id: { a: 1 } })).status, 400);
  // Someone without access is refused before their files are read.
  const other = run("INSERT INTO cases (title, parties) VALUES ('Theirs', '[]')").id;
  assert.equal((await addText(other, "a.txt", "x")).status, 403);
  // One fixed address: "localhost" can be IPv4 or IPv6 from one request to the next, and the limit counts per address.
  const locked = (email: string, n: number) => Promise.all(Array.from({ length: n }, (_, i) => fetch(`${base.replace("localhost", "127.0.0.1")}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: email.replace("#", String(i)), password: "wrong password" }) }).then((r) => r.status)));
  assert.ok((await locked("same@example.com", 9)).includes(429));
  assert.ok((await locked("user#@example.com", 40)).includes(429));
});

test("Word clause numbers are worked out, shown with the text and used in the citation", async () => {
  const cid = newCase();
  const level = (level: number, format: any, text: string) => ({ level, format, text });
  const p = (text: string, level: number, more = {}) => new docx.Paragraph({ text, numbering: { reference: "legal", level }, ...more });
  const file = await docx.Packer.toBuffer(new docx.Document({
    numbering: { config: [{ reference: "legal", levels: [level(0, "decimal", "%1."), level(1, "decimal", "%1.%2"), level(2, "lowerLetter", "(%3)")] }] },
    sections: [{ children: [p("Definitions", 0), p("Payment", 0), p("Invoices", 1), p("Due dates", 1), p("In twenty days", 2), p("In writing", 2), new docx.Paragraph("Schedule"), p("Retention", 1), p("Not paid", 2)] }],
  }));
  const id = (await addFile(cid, "numbered.docx", file, "contracts")).body.ids[0];
  const text = (await call("GET", `/documents/${id}`)).body.pages[0].text;
  assert.equal(text, "1. Definitions\n2. Payment\n2.1 Invoices\n2.2 Due dates\n(a) In twenty days\n(b) In writing\nSchedule\n2.3 Retention\n(a) Not paid");
  const start = text.indexOf("In writing");
  const ev = (await call("POST", `/cases/${cid}/evidence`, { document_id: id, page: 1, start, end: start + 10, extract: "In writing" })).body;
  assert.match(ev.citation, /cl\. 2\.2/);
});

test("Word numbering rules: headings, restarts, letters after z, and paragraphs without a number", async () => {
  const { wordNumbers } = await import("../server/wordnumbers.ts");
  const lvl = (i: number, fmt: string, text: string, more = "") => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/>${more}<w:lvlText w:val="${text}"/></w:lvl>`;
  const rules = `<w:abstractNum w:abstractNumId="0">${lvl(0, "decimal", "%1.", '<w:pStyle w:val="H1"/>')}${lvl(1, "decimal", "%1.%2", '<w:pStyle w:val="H2"/>')}</w:abstractNum>
    <w:abstractNum w:abstractNumId="1">${lvl(0, "upperRoman", "Article %1")}${lvl(1, "decimal", "%1.%2", "<w:isLgl/>")}</w:abstractNum>
    <w:abstractNum w:abstractNumId="2">${lvl(0, "lowerLetter", "(%1)")}</w:abstractNum>
    <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="3"><w:abstractNumId w:val="2"/></w:num>
    <w:num w:numId="4"><w:abstractNumId w:val="2"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`;
  const style = (id: string, inner: string) => `<w:style w:type="paragraph" w:styleId="${id}">${inner}</w:style>`;
  const next = wordNumbers(rules, style("H1", '<w:numId w:val="1"/>') + style("H2", '<w:numId w:val="1"/>') + style("Sub", '<w:basedOn w:val="H2"/>') + style("Loop", '<w:basedOn w:val="Loop"/>'));
  const seq = (...ps: [string?, string?, string?][]) => ps.map((x) => next(x[0], x[1], x[2]));
  assert.deepEqual(seq(["H1"], ["H2"], ["Sub"], ["H2", "0"], ["H1"], ["H2"], ["Loop"], ["None"], [undefined, "99"]), ["1.", "1.1", "1.2", "", "2.", "2.1", "", "", ""]);
  assert.deepEqual(seq([undefined, "2"], [undefined, "2"], [undefined, "2", "1"]), ["Article I", "Article II", "2.1"]);
  const letters = Array.from({ length: 27 }, () => next(undefined, "3", undefined));
  assert.deepEqual([letters[25], letters[26], next(undefined, "4", undefined), next(undefined, "3", undefined)], ["(z)", "(aa)", "(a)", "(b)"]);
});

test("tracked changes in Word: a deleted paragraph takes no number, and the old settings are ignored", async () => {
  const { docxPages } = await import("../server/office.ts");
  const num = (id: number) => `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${id}"/></w:numPr>`, words = (t: string) => `<w:r><w:t>${t}</w:t></w:r>`;
  const zip = new ZipWriter(new Uint8ArrayWriter());
  await zip.add("word/numbering.xml", new TextReader('<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>'));
  await zip.add("word/document.xml", new TextReader(`<w:p><w:pPr>${num(1)}</w:pPr>${words("One")}</w:p><w:p><w:pPr>${num(1)}<w:rPr><w:del w:id="1"/></w:rPr></w:pPr><w:del w:id="2"><w:r><w:delText>Gone</w:delText></w:r></w:del></w:p><w:p><w:pPr><w:tabs><w:tab w:val="left"/></w:tabs>${num(1)}</w:pPr>${words("Two")}</w:p><w:p><w:pPr><w:pPrChange w:id="3"><w:pPr>${num(1)}</w:pPr></w:pPrChange></w:pPr>${words("Plain")}</w:p>`));
  assert.equal((await docxPages("t.docx", Buffer.from(await zip.close())))[0].text, "1. One\n\n2. Two\nPlain");
});
