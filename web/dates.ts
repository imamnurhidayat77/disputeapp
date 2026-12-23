// Dates as people type them. No React here: the server reads ledger dates with the same rules.
export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MON3 = MONTHS.map((m) => m.slice(0, 3).toLowerCase());
const pad = (n: number) => String(n).padStart(2, "0");
export const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const fromIso = (s?: string | null) => {
  const m = s && /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getMonth() === +m[2] - 1 ? d : null;
};
export const displayDate = (s?: string | null) => {
  const d = fromIso(s);
  return d ? `${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)} ${d.getFullYear()}` : "";
};
/** Reads what people type: 2025-03-03, 3/3/2025, 3.3.25, 3 Mar 2025, Mar 3 2025, "today". Day comes before month (NZ). */
export function parseDate(text: string): string | null {
  const t = text.trim().toLowerCase();
  if (!t) return null;
  if (t === "today") return iso(new Date());
  if (fromIso(t)) return t;
  const ymd = /^(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})$/.exec(t);
  if (ymd) { const v = `${ymd[1]}-${pad(+ymd[2])}-${pad(+ymd[3])}`; return fromIso(v) ? v : null; }
  const y2 = (y: string) => (y.length === 2 ? 2000 + +y : +y);
  let m = /^(\d{1,2})[\/.\-\s](\d{1,2})[\/.\-\s](\d{2}|\d{4})$/.exec(t);
  if (m) { const d = new Date(y2(m[3]), +m[2] - 1, +m[1]); return d.getDate() === +m[1] && d.getMonth() === +m[2] - 1 ? iso(d) : null; }
  m = /^(\d{1,2})\s*([a-z]{3,})\.?,?\s*(\d{2}|\d{4})$/.exec(t) || null;
  const m2 = /^([a-z]{3,})\.?\s*(\d{1,2}),?\s*(\d{2}|\d{4})$/.exec(t);
  const [day, mon, yr] = m ? [m[1], m[2], m[3]] : m2 ? [m2[2], m2[1], m2[3]] : [];
  if (day) {
    const mi = MON3.indexOf(mon!.slice(0, 3));
    if (mi < 0) return null;
    const d = new Date(y2(yr!), mi, +day);
    return d.getDate() === +day ? iso(d) : null;
  }
  return null;
}
