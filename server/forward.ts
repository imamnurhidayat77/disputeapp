// Forwarded emails ("FW:", "Fwd:"): the email that matters is the original one inside the body. Its From, To,
// Sent and Subject become the email's sender, recipients, date and subject; the forwards around it are kept as
// a chain. The file and the stored text are never changed: only those fields, and the chain beside them.
import { all, run, audit, J } from "./db.ts";

/** One message's header: the outer email, a forward in the chain, or the original. */
export type Hop = { from: string; to: string; cc: string; sent: string; day: string | null; subject: string };
/** chain: the forwards from the outermost (the email file itself) inwards; outer: the fields as imported. */
export type Forward = { original: Hop; chain: Hop[]; outer: { sender: string; recipients: string; doc_date: string | null; subject: string } };

const FORWARD_SUBJECT = /^\s*(fw|fwd)\s*:/i;
// Lines mail clients put above a forwarded message's header.
const MARKER = /^\s*(-{2,}\s*(original message|forwarded message)\s*-{2,}|begin forwarded message:?)\s*$/i;
const KEYS: Record<string, keyof Hop> = { from: "from", to: "to", cc: "cc", sent: "sent", date: "sent", subject: "subject" };
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "Name <a@b.nz <mailto:a@b.nz> >", "<mailto:a@b.nz> a@b.nz" and "'Name' <a@b.nz>" as plain "Name <a@b.nz>". */
export function cleanPeople(s: string): string {
  // Bodies are stored with links tidied, so "<mailto:x>" may also appear bare as "mailto:x".
  return s.replace(/\s*<mailto:[^>]*>\s*|\s*\bmailto:[^\s<>]+/gi, " ").replace(/<\s*([^<>\s]+)\s*>/g, "<$1>")
    .split(/\s*;\s*|,\s*(?=[^,]*(?:<|@))/).map((p) => {
      const m = p.trim().replace(/^['"]+|['"]+$/g, "").match(/^['"]?(.*?)['"]?\s*<([^<>]+)>$/);
      if (!m) return p.trim();
      const name = m[1].trim().replace(/^['"]+|['"]+$/g, "");
      return name && name.toLowerCase() !== m[2].toLowerCase() ? `${name} <${m[2]}>` : m[2];
    }).filter(Boolean).join(", ");
}

/** The calendar day written in a forwarded header ("Tuesday, August 4, 2026 1:49 PM", "27 July 2026 11:05 am"). */
export function sentDay(s: string): string | null {
  const month = (w: string) => MONTHS.indexOf(w.slice(0, 3).toLowerCase()) + 1;
  const iso = s.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  let y = 0, m = 0, d = 0;
  if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else {
    const dmy = s.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,})\.?,?\s+(\d{4})\b/);
    const mdy = s.match(/\b([A-Za-z]{3,})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/);
    if (dmy && month(dmy[2])) [y, m, d] = [Number(dmy[3]), month(dmy[2]), Number(dmy[1])];
    else if (mdy && month(mdy[1])) [y, m, d] = [Number(mdy[3]), month(mdy[1]), Number(mdy[2])];
  }
  const day = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return y && m && d >= 1 && d <= 31 && !isNaN(Date.parse(day)) ? day : null;
}

/** Every quoted message header in a body, in order: a From line followed closely by Sent or Date, and Subject. */
export function headerBlocks(body: string): Hop[] {
  const lines = body.replace(/\r/g, "").split("\n");
  const out: Hop[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*\**from\s*:\**/i.test(lines[i])) continue;
    const hop: Hop = { from: "", to: "", cc: "", sent: "", day: null, subject: "" };
    let key: keyof Hop | null = null, j = i;
    for (; j < Math.min(lines.length, i + 14); j++) {
      const line = lines[j].replace(/^\s*\*+|\*+(?=\s*:)/g, "");
      const kv = line.match(/^\s*([A-Za-z]+)\s*:\**\s*(.*)$/);
      const k = kv && KEYS[kv[1].toLowerCase()];
      if (k && !(hop as any)[k]) { key = k; (hop as any)[k] = (kv![2] || "").trim(); continue; }
      // A long To or Cc wraps onto the next lines; a blank line ends the header.
      if (!line.trim()) { if (hop.subject || hop.sent) break; continue; }
      if (key === "to" || key === "cc") (hop as any)[key] += " " + line.trim();
      else break;
    }
    if (!hop.from || !hop.sent) continue;
    out.push({ ...hop, from: cleanPeople(hop.from), to: cleanPeople(hop.to), cc: cleanPeople(hop.cc), day: sentDay(hop.sent) });
    i = j;
  }
  return out;
}

/**
 * The original email inside a forward: from the outer email, each forward leads to the next quoted header,
 * until a message that is not itself a forward. A reply quoted below the original (its history) is not followed.
 */
export function forwardOf(outer: Hop, body: string): { original: Hop; chain: Hop[] } | null {
  const forwarded = FORWARD_SUBJECT.test(outer.subject) || body.split("\n").slice(0, 40).some((l) => MARKER.test(l));
  if (!forwarded) return null;
  const blocks = headerBlocks(body);
  const chain: Hop[] = [outer];
  let cur = outer;
  for (const b of blocks) {
    chain.push(b);
    cur = b;
    if (!FORWARD_SUBJECT.test(b.subject)) break;
  }
  if (cur === outer) return null;
  chain.pop();
  return { original: cur, chain };
}

/** The outer header as stored in the "Message header" page at import. */
export function outerHop(headerText: string): Hop {
  const field = (k: string) => headerText.match(new RegExp(`^${k}:[ \\t]*(.*)$`, "im"))?.[1].trim() ?? "";
  const sent = field("Date");
  return { from: field("From"), to: field("To"), cc: field("Cc"), sent, day: sent.match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? null, subject: field("Subject") };
}

const names = (h: Hop) => [h.from, h.to, h.cc].join(", ").split(/,\s*/).map((p) => p.replace(/\s*<[^>]*>$/, "").replace(/^['"]+|['"]+$/g, "").trim()).filter(Boolean);

/** The people in some headers, each as its lower-case name and address (either may be empty). */
function people(hops: Hop[]) {
  return hops.flatMap((h) => [h.from, h.to, h.cc]).filter(Boolean).join(", ").split(/,\s*(?=[^,]*(?:<|@))|;\s*/).map((p) => {
    const email = (p.match(/[^\s<>"']+@[^\s<>"']+/)?.[0] ?? "").toLowerCase();
    const name = p.replace(/<[^>]*>/g, "").replace(/[^\s<>"']+@[^\s<>"']+/g, "").replace(/['"()]/g, "").trim().toLowerCase();
    return { name: name.length >= 3 ? name : "", email };
  }).filter((x) => x.name || x.email);
}
const mentions = (party: string, x: { name: string; email: string }) => {
  const p = party.toLowerCase();
  return (!!x.email && p.includes(x.email)) || (!!x.name && p.includes(x.name));
};

/**
 * Parties of a forwarded email: people who appear only in the chain of forwards (whoever forwarded it, and to
 * whom) are not parties to it; the original's sender and recipients are.
 */
export function partiesOfForward(parties: string[], f: { original: Hop; chain: Hop[] }): string[] {
  const orig = people([f.original]);
  const chainOnly = people(f.chain).filter((c) => !orig.some((o) => (c.email && c.email === o.email) || (c.name && c.name === o.name)));
  const kept = parties.filter((p) => orig.some((o) => mentions(p, o)) || !chainOnly.some((c) => mentions(p, c)));
  return [...new Set([...names(f.original), ...kept])].filter((p, i, all) => !all.some((q, j) => j !== i && q.length > p.length && q.toLowerCase().includes(p.toLowerCase())));
}

/** Forwards checked before partiesOfForward existed kept the forwarders as parties: take them out once. */
export function cleanForwardParties() {
  for (const d of all<{ id: number; case_id: number; parties: string; forwarded: string }>("SELECT id, case_id, parties, forwarded FROM documents WHERE forwarded LIKE '{%'")) {
    const f = J(d.forwarded, null) as (Forward & { partiesChecked?: boolean }) | null;
    if (!f || f.partiesChecked) continue;
    const before = J(d.parties, []) as string[], after = partiesOfForward(before, f);
    run("UPDATE documents SET parties = ?, forwarded = ? WHERE id = ?", JSON.stringify(after), JSON.stringify({ ...f, partiesChecked: true }), d.id);
    if (JSON.stringify(before) !== JSON.stringify(after)) audit(d.case_id, null, "document.forward_parties", { document: d.id, removed: before.filter((p) => !after.includes(p)) });
  }
}

/**
 * Emails imported before this existed: fill in the original's fields once (forwarded is NULL until checked).
 * An email whose sender or subject was edited by hand is left as it is.
 */
export function applyForwards() {
  const rows = all<{ id: number; case_id: number; sender: string; recipients: string; doc_date: string | null; subject: string; parties: string; pages: string }>(
    "SELECT id, case_id, sender, recipients, doc_date, subject, parties, pages FROM documents WHERE kind = 'email' AND forwarded IS NULL");
  for (const d of rows) {
    const pages = J(d.pages, []) as { text: string; meta?: any }[];
    const head = pages.find((p) => p.meta?.part === "header"), body = pages.find((p) => p.meta?.part === "body");
    const outer = head ? outerHop(head.text) : null;
    const f = outer && body && outer.from === (d.sender ?? "") && outer.subject === (d.subject ?? "") ? forwardOf(outer, body.text) : null;
    if (!f) { run("UPDATE documents SET forwarded = '' WHERE id = ?", d.id); continue; }
    const fwd: Forward = { ...f, outer: { sender: d.sender, recipients: d.recipients, doc_date: d.doc_date, subject: d.subject } };
    setOriginal(d.id, { ...fwd, partiesChecked: true } as Forward, partiesOfForward(J(d.parties, []), f));
    audit(d.case_id, null, "document.forward_original", { document: d.id, sender: f.original.from, date: f.original.day });
  }
}

/** Writes the original's fields to an email and to its attachments that still carry the outer email's sender and date. */
function setOriginal(id: number, f: Forward, parties: string[]) {
  const o = f.original, date = o.day ?? f.outer.doc_date;
  run("UPDATE documents SET sender = ?, recipients = ?, doc_date = ?, subject = ?, parties = ?, forwarded = ? WHERE id = ?",
    o.from, [o.to, o.cc].filter(Boolean).join("; "), date, o.subject, JSON.stringify(parties), JSON.stringify(f), id);
  run("UPDATE documents SET sender = ? WHERE parent_id = ? AND sender IS ?", o.from, id, f.outer.sender);
  run("UPDATE documents SET doc_date = ? WHERE parent_id = ? AND doc_date IS ?", date, id, f.outer.doc_date);
}

/** At import: the fields an email row gets when it is a forward (none when it is not). */
export function forwardFields(outer: Hop, body: string, doc: { sender: string; recipients: string; doc_date: string | null; subject: string; parties: string[] }) {
  const f = forwardOf(outer, body);
  if (!f) return { forwarded: "" };
  const o = f.original;
  const fwd: Forward = { ...f, outer: { sender: doc.sender, recipients: doc.recipients, doc_date: doc.doc_date, subject: doc.subject } };
  return {
    sender: o.from, recipients: [o.to, o.cc].filter(Boolean).join("; "), doc_date: o.day ?? doc.doc_date, subject: o.subject,
    parties: partiesOfForward(doc.parties, f), forwarded: JSON.stringify({ ...fwd, partiesChecked: true }),
  };
}
