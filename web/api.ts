export async function api<T = any>(url: string, opts: { method?: string; body?: any; signal?: AbortSignal } = {}): Promise<T> {
  const isForm = opts.body instanceof FormData;
  const r = await fetch("/api" + url, {
    method: opts.method || (opts.body ? "POST" : "GET"),
    headers: opts.body && !isForm ? { "content-type": "application/json" } : {},
    body: isForm ? opts.body : opts.body ? JSON.stringify(opts.body) : undefined,
    signal: opts.signal,
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && !url.startsWith("/auth/")) window.dispatchEvent(new Event("signed-out"));
  // `code` marks errors the page handles in a set way (for example a zip that needs its password).
  if (!r.ok) throw Object.assign(new Error(j.error || r.statusText), { status: r.status, code: j.code as string | undefined });
  return j;
}
export const fileUrl = (path: string) => `/api${path}`;
export const money = (n: number | null | undefined) => (n == null ? "" : `${n < 0 ? "−" : ""}$${Math.abs(Number(n)).toLocaleString("en-NZ", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
export const LIBS: Record<string, string> = {
  correspondence: "Correspondence", contracts: "Contracts", legal: "Legal Framework", reports: "General Reports & Information", financial: "Financial", strategy: "Strategy & Ideas",
};

/** Dates from the server are ISO dates (YYYY-MM-DD) or SQLite UTC timestamps (YYYY-MM-DD HH:MM:SS). */
const toDate = (s: string) => new Date(/\d{2}:\d{2}/.test(s) ? s.replace(" ", "T") + (/[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? "" : "Z") : s + "T00:00:00");
export const fmtDate = (s?: string | null) => {
  if (!s) return "";
  const d = toDate(s);
  return isNaN(+d) ? s : d.toLocaleDateString("en-NZ", { day: "numeric", month: "short", year: "numeric" });
};
export const fmtDateTime = (s?: string | null) => {
  if (!s) return "";
  const d = toDate(s);
  return isNaN(+d) ? s : d.toLocaleString("en-NZ", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
};
export const LABEL: Record<string, string> = {
  unreviewed: "Unreviewed", in_review: "In review", reviewed: "Reviewed",
  draft: "Draft", approved: "Approved",
  provisional: "Estimate", confirmed: "Final",
  financial: "Money", non_financial: "Other than money", both: "Money + other",
  independent: "Stands alone", overlaps: "Overlaps another", alternative: "Fallback",
  supports: "Supports", contradicts: "Contradicts", context: "Context",
  passage: "Passage", image: "Image", report: "Report", table: "Table", figure: "Figure", transaction: "Transaction",
  email: "Email", pdf: "PDF", text: "Text", csv: "CSV",
  owner: "Owner", editor: "Editor", viewer: "Viewer",
  "offline-template": "offline template", author: "you",
};
export const label = (k?: string | null) => (k ? LABEL[k] ?? k.replace(/_/g, " ") : "");
