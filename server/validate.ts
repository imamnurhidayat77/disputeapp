// Input checks shared by the routes. Every failure is a 400 with a message the user can act on.
import { all } from "./db.ts";
import { fail } from "./errors.ts";

/** Optional string field: undefined/null pass through, anything else must be a string of at most `max` characters. */
export function text(v: unknown, max: number, field: string): string | null | undefined {
  if (v === undefined || v === null) return v as undefined | null;
  if (typeof v !== "string") fail(400, `${field} must be text.`);
  if ((v as string).length > max) fail(400, `${field} is too long (at most ${max.toLocaleString("en")} characters).`);
  return v as string;
}
/** Optional enum field. */
export function oneOf<T extends string>(v: unknown, allowed: readonly T[], field: string): T | undefined {
  if (v === undefined || v === null) return undefined;
  if (!allowed.includes(v as T)) fail(400, `${field} must be one of: ${allowed.join(", ")}.`);
  return v as T;
}
/** Optional finite number (amounts, rates). */
export function num(v: unknown, field: string): number | null | undefined {
  if (v === undefined || v === null || v === "") return v === "" ? null : (v as undefined | null);
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n) || Math.abs(n) > 1e13) fail(400, `${field} must be a number.`);
  return n;
}
const TABLES = { claims: "claims", evidence: "evidence", reports: "reports", notes: "notes", documents: "documents" } as const;
/** Every id must be a row of `table` in this case: stops a request from linking another case's data. */
export function idsInCase(table: keyof typeof TABLES, ids: unknown, caseId: number, field: string): number[] {
  if (ids === undefined || ids === null) return [];
  const list = (Array.isArray(ids) ? ids : [ids]).map(Number);
  if (list.some((n) => !Number.isInteger(n) || n <= 0) || list.length > 1000) fail(400, `${field} is not a valid list of ids.`);
  if (!list.length) return [];
  // Items in the Trash cannot be linked to (reports go with their scenario).
  const live = table === "notes" ? "" : table === "reports" ? " AND scenario_id IN (SELECT id FROM scenarios WHERE deleted_at IS NULL)" : " AND deleted_at IS NULL";
  const found = all(`SELECT id FROM ${TABLES[table]} WHERE case_id=?${live} AND id IN (${list.map(() => "?").join(",")})`, caseId, ...list).length;
  if (found !== new Set(list).size) fail(400, `${field} refers to something that is not in this case.`);
  return list;
}

/** Last line of defence for request bodies: no huge strings or deeply nested objects anywhere. */
export function bodyIsSane(v: unknown, depth = 0): boolean {
  if (typeof v === "string") return v.length <= 200_000;
  if (v === null || typeof v !== "object") return true;
  if (depth > 8) return false;
  const vals = Array.isArray(v) ? v : Object.values(v);
  return vals.length <= 5000 && vals.every((x) => bodyIsSane(x, depth + 1));
}
