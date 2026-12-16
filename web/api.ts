export async function api<T = any>(url: string, opts: { method?: string; body?: any } = {}): Promise<T> {
  const isForm = opts.body instanceof FormData;
  const r = await fetch("/api" + url, {
    method: opts.method || (opts.body ? "POST" : "GET"),
    headers: opts.body && !isForm ? { "content-type": "application/json" } : {},
    body: isForm ? opts.body : opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && !url.startsWith("/auth/")) window.dispatchEvent(new Event("signed-out"));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
export const fileUrl = (path: string) => `/api${path}`;
export const money = (n: number | null | undefined) => (n == null ? "" : `$${Number(n).toLocaleString("en-NZ", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
export const LIBS: Record<string, string> = {
  correspondence: "Correspondence", contracts: "Contracts", legal: "Legal Framework", reports: "General Reports & Information", financial: "Financial", strategy: "Strategy & Ideas",
};
