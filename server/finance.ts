import { all, get, run, J } from "./db.ts";
import { fail, HttpError } from "./errors.ts";
import { text, num, idsInCase } from "./validate.ts";
import { fromIso } from "../web/dates.ts";

export type ScenarioConfig = {
  period: { from: string; to: string };
  source_document_ids?: number[];            // empty = all financial records in the case
  lines: { key: string; label: string; category: string; multiplier?: number; basis?: string }[];
  less?: { key: string; label: string; category: string; basis?: string }[];
  adjustments?: { key: string; label: string; amount: number; reason?: string }[];
  interest?: { rate_pa: number; from: string; to: string; basis?: string } | null;
  assumptions?: string[];
};

const r2 = (n: number) => Math.round(n * 100) / 100;

/** The ledger files that count: a new version replaces the older one, so its rows are never added twice. */
export const LEDGER_DOCS = `SELECT d.id FROM documents d WHERE d.deleted_at IS NULL
  AND d.version_no=(SELECT MAX(version_no) FROM documents x WHERE x.version_group=d.version_group AND x.deleted_at IS NULL)`;

function checkDates(from: unknown, to: unknown, what: string) {
  for (const d of [from, to]) if (typeof d !== "string" || !fromIso(d)) fail(400, `Set the start and end date of ${what}.`);
  if ((from as string) > (to as string)) fail(400, `${what[0].toUpperCase()}${what.slice(1)} must start before it ends.`);
}

/** Turns numbers sent as text into numbers. Checked when a scenario is saved, and again when it is run: older ones were saved without these checks. */
export function checkScenario(cfg: any, caseId: number) {
  if (!cfg || typeof cfg !== "object") fail(400, "Set the period the scenario covers.");
  checkDates(cfg.period?.from, cfg.period?.to, "the period");
  for (const [k, what] of [["lines", "Included amounts"], ["less", "Deductions"], ["adjustments", "Adjustments"]] as const) {
    if (cfg[k] == null && k !== "lines") continue;
    if (!Array.isArray(cfg[k]) || cfg[k].length > 200) fail(400, `${what} must be a list.`);
    for (const l of cfg[k]) {
      for (const f of ["key", "label", ...(k === "adjustments" ? [] : ["category"])]) if (typeof l?.[f] !== "string" || !l[f].trim()) fail(400, `${what}: each line needs a ${f}.`);
      for (const f of ["key", "label", "category", "basis", "reason"]) text(l[f], 2000, what);
      if (k === "lines") l.multiplier = num(l.multiplier, "Multiplier") ?? 1;
      if (k === "adjustments" && (l.amount = num(l.amount, "Adjustment amount")) == null) fail(400, "Each adjustment needs an amount.");
    }
  }
  if (cfg.assumptions != null && (!Array.isArray(cfg.assumptions) || cfg.assumptions.length > 200)) fail(400, "Assumptions must be a list.");
  for (const a of cfg.assumptions ?? []) if (typeof a !== "string") fail(400, "Assumptions must be text.");
  if (cfg.interest) {
    cfg.interest.rate_pa = num(cfg.interest.rate_pa, "Interest rate"); text(cfg.interest.basis, 2000, "Interest basis");
    if (cfg.interest.rate_pa) checkDates(cfg.interest.from, cfg.interest.to, "the interest period");
  }
  idsInCase("documents", cfg.source_document_ids, caseId, "Financial records");
}

/** Run a scenario against the case's financial records and save the result as a new immutable report version. */
export function runScenario(scenarioId: number, userId: number) {
  const sc = get("SELECT * FROM scenarios WHERE id=?", scenarioId);
  if (!sc) throw new HttpError(404, "Scenario not found");
  const cfg: ScenarioConfig = J(sc.config);
  checkScenario(cfg, sc.case_id);
  const srcIds = cfg.source_document_ids?.length
    ? cfg.source_document_ids
    : all(`SELECT DISTINCT document_id FROM transactions WHERE case_id=? AND document_id IN (${LEDGER_DOCS})`, sc.case_id).map((r) => r.document_id);
  const sources = srcIds.map((id) => {
    const d = get("SELECT id, title, version_no, version_label, sha256 FROM documents WHERE id=?", id);
    return { document_id: d.id, title: d.title, version: d.version_label, sha256: d.sha256 };
  });
  // Rows imported before dates were checked would fall outside every period without a word.
  const odd = srcIds.length ? get(`SELECT t.row_no, t.tx_date, d.title FROM transactions t JOIN documents d ON d.id=t.document_id
    WHERE t.case_id=? AND t.document_id IN (${srcIds.map(() => "?").join(",")}) AND t.tx_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' LIMIT 1`, sc.case_id, ...srcIds) : null;
  if (odd) fail(409, `Row ${odd.row_no} of "${odd.title}" has a date that cannot be placed in the period ("${odd.tx_date}"). Import the file again as a new version of this document, then run the scenario again.`);
  const txs = srcIds.length
    ? all(`SELECT id, document_id, row_no, tx_date, reference, description, category, amount FROM transactions
           WHERE case_id=? AND document_id IN (${srcIds.map(() => "?").join(",")}) AND tx_date BETWEEN ? AND ? ORDER BY tx_date, row_no`,
        sc.case_id, ...srcIds, cfg.period.from, cfg.period.to)
    : [];

  const calc: any[] = [];
  let total = 0;
  for (const l of cfg.lines) {
    const rows = txs.filter((t) => t.category === l.category);
    const sum = rows.reduce((a, t) => a + t.amount, 0);
    const m = l.multiplier ?? 1;
    const value = r2(sum * m);
    total += value;
    calc.push({ key: l.key, label: l.label, kind: "add", formula: `Σ ${l.category} (${rows.length} rows) = ${sum.toFixed(2)}${m !== 1 ? ` × ${m}` : ""}`, basis: l.basis ?? "", value, rows: rows.map((t) => t.row_no) });
  }
  for (const l of cfg.less ?? []) {
    const rows = txs.filter((t) => t.category === l.category);
    // Some ledgers record payments as negative amounts: a deduction always takes the money off.
    const sum = rows.reduce((a, t) => a + t.amount, 0);
    const value = r2(-Math.abs(sum));
    total += value;
    calc.push({ key: l.key, label: l.label, kind: "less", formula: `− Σ ${l.category} (${rows.length} rows${sum < 0 ? ", recorded as negative amounts" : ""})`, basis: l.basis ?? "", value, rows: rows.map((t) => t.row_no) });
  }
  for (const a of cfg.adjustments ?? []) {
    total += a.amount;
    calc.push({ key: a.key, label: a.label, kind: "adjustment", formula: "manual adjustment", basis: a.reason ?? "", value: r2(a.amount), rows: [] });
  }
  const principal = r2(total);
  calc.push({ key: "principal", label: "Net amount (before interest)", kind: "subtotal", formula: "sum of lines above", basis: "", value: principal, rows: [] });
  let result = principal;
  if (cfg.interest && cfg.interest.rate_pa) {
    const days = Math.max(0, (Date.parse(cfg.interest.to) - Date.parse(cfg.interest.from)) / 86400000);
    const interest = r2(principal * (cfg.interest.rate_pa / 100) * (days / 365));
    calc.push({ key: "interest", label: `Interest at ${cfg.interest.rate_pa}% p.a.`, kind: "interest", formula: `${principal.toFixed(2)} × ${cfg.interest.rate_pa}% × ${days} / 365 days (${cfg.interest.from} to ${cfg.interest.to})`, basis: cfg.interest.basis ?? "", value: interest, rows: [] });
    result = r2(principal + interest);
  }
  calc.push({ key: "result", label: "Result", kind: "result", formula: "net amount + interest", basis: "", value: result, rows: [] });

  const prev = get("SELECT MAX(version_no) m FROM reports WHERE scenario_id=?", scenarioId)?.m || 0;
  const version = prev + 1;
  const scenarioNo = all("SELECT id FROM scenarios WHERE case_id=? ORDER BY id", sc.case_id).findIndex((s) => s.id === scenarioId) + 1;
  const ref = `FR-${scenarioNo} v${version}`;
  const snapshot = {
    ref, scenario: { id: sc.id, name: sc.name, description: sc.description }, period: cfg.period, sources,
    assumptions: cfg.assumptions ?? [], adjustments: cfg.adjustments ?? [], interest: cfg.interest ?? null, config: cfg,
    transactions: txs, calculation: calc, result, generated_at: new Date().toISOString(),
  };
  const rep = run("INSERT INTO reports (scenario_id, case_id, ref, version_no, snapshot, result, created_by) VALUES (?,?,?,?,?,?,?)",
    scenarioId, sc.case_id, ref, version, JSON.stringify(snapshot), result, userId);
  return { id: rep.id, ref, version_no: version, result };
}
