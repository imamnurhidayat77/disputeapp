// Reads the rows of a ledger CSV. An amount or date that cannot be read stops the import and names its row:
// a row left out or read as zero would change what a claim adds up to.
import { fail } from "./errors.ts";
import { parseDate } from "../web/dates.ts";

export type LedgerRow = { row: number; date: string; reference: string; description: string; category: string; amount: number };

/** "1,234.50", "$100", "(400.00)", "-400", "400-" -> a number; null when it is not an amount. */
export function parseAmount(v: string): number | null {
  let t = v.replace(/\s|NZD|\$/gi, "").replace(/\u2212/g, "-");
  const negative = /^\(.*\)$/.test(t) || /^-|-$/.test(t);
  t = t.replace(/^\((.*)\)$/, "$1").replace(/^-|-$/, "");
  if (!/^(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?$/.test(t) || !/\d/.test(t)) return null;
  const n = Number(t.replace(/,/g, ""));
  return negative && n ? -n : n;
}

/** Dates are read day first (NZ), with or without a time after them. */
const ledgerDate = (v: string) => (/\d/.test(v) ? parseDate(v.trim().replace(/[T ]\d{1,2}:\d{2}.*$/, "")) : null);

const heading = (c: string) => c.replace(/^\ufeff/, "").replace(/\(.*?\)/g, "").trim().toLowerCase();

/** `table` holds every row of the file, blank ones too, so row numbers match the spreadsheet. Bank exports put a few lines above the headings, so the headings are looked for. */
export function readLedger(name: string, table: string[][]): { head: string[]; rows: LedgerRow[] } {
  const isHead = (h: string[]) => h.includes("date") && (h.includes("amount") || (h.includes("debit") && h.includes("credit")));
  const head = table.findIndex((r) => isHead(r.map(heading)));
  if (head < 0) fail(400, `${name} was not imported: no heading row with the columns date and amount (or debit and credit) was found. Rename the columns in the spreadsheet, save it as CSV and import it again.`);
  const h = table[head].map(heading);
  const problems: string[] = [];
  const rows: LedgerRow[] = [];
  table.slice(head + 1).forEach((r, i) => {
    const row = head + i + 2;
    const cell = (n: string) => (r[h.indexOf(n)] ?? "").trim();
    const money = (h.includes("amount") ? ["amount"] : ["debit", "credit"]).filter((n) => cell(n));
    if (!money.length && !cell("date")) return;   // a note or a blank line: nothing to add up
    const date = ledgerDate(cell("date"));
    if (!date) problems.push(`row ${row}: ${cell("date") ? `the date "${cell("date").slice(0, 40)}" cannot be read (use day/month/year)` : "the date is missing"}`);
    const amounts = money.map((side) => ({ side, amount: parseAmount(cell(side)) }));
    const bad = amounts.find((a) => a.amount === null);
    // Bank exports may fill the unused side with 0.00.
    const used = amounts.length > 1 ? amounts.filter((a) => a.amount !== 0) : amounts;
    if (bad) problems.push(`row ${row}: the amount "${cell(bad.side).slice(0, 40)}" cannot be read`);
    else if (!amounts.length) problems.push(`row ${row}: the amount is missing`);
    else if (used.length > 1) problems.push(`row ${row}: it has both a debit and a credit`);
    if (!date || bad || !amounts.length || used.length > 1) return;
    const { side, amount } = used[0] ?? amounts[0];
    // Which side means "paid" differs between banks and ledgers, so the side goes in the category and a person chooses.
    const category = side === "amount" ? cell("category") || "uncategorised" : [cell("category"), side].filter(Boolean).join("_");
    rows.push({ row, date, reference: cell("reference"), description: cell("description"), category, amount: amount! });
  });
  if (problems.length) fail(400, `${name} was not imported. Fix ${problems.length === 1 ? "this row" : "these rows"} and import it again: ${problems.slice(0, 5).join("; ")}${problems.length > 5 ? `; and ${problems.length - 5} more` : ""}.`);
  return { head: table[head], rows };
}
