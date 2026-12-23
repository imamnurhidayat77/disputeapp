// Checks for rules that protect money, case boundaries and what a pack may say. Runs on its own scratch data: npm test
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, after } from "node:test";
import assert from "node:assert/strict";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "checks-"));
process.env.DATA_DIR = dir;
process.env.AI_OFFLINE = "1";
const { app } = await import("../server/index.ts");
const { run } = await import("../server/db.ts");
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
