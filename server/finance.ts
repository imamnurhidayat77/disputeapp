import { HttpError } from "./errors.ts";
import { all, get, run, J } from "./db.ts";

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

/** Run a scenario against the case's financial records and save the result as a new immutable report version. */
export function runScenario(scenarioId: number, userId: number) {
  const sc = get("SELECT * FROM scenarios WHERE id=?", scenarioId);
  if (!sc) throw new HttpError(404, "Scenario not found");
  const cfg: ScenarioConfig = J(sc.config);
  const srcIds = cfg.source_document_ids?.length
    ? cfg.source_document_ids
    : all("SELECT DISTINCT document_id FROM transactions WHERE case_id=? AND document_id IN (SELECT id FROM documents WHERE deleted_at IS NULL)", sc.case_id).map((r) => r.document_id);
  const sources = srcIds.map((id) => {
    const d = get("SELECT id, title, version_no, version_label, sha256 FROM documents WHERE id=?", id);
    return { document_id: d.id, title: d.title, version: d.version_label, sha256: d.sha256 };
  });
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
    const value = r2(-rows.reduce((a, t) => a + t.amount, 0));
    total += value;
    calc.push({ key: l.key, label: l.label, kind: "less", formula: `− Σ ${l.category} (${rows.length} rows)`, basis: l.basis ?? "", value, rows: rows.map((t) => t.row_no) });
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
