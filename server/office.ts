// Reads the text of Word (.docx) and Excel (.xlsx) files, so they can be searched, quoted and cited like a PDF.
// The file itself is stored unchanged; only what these functions return becomes the document's text.
import type { Page } from "./ingest.ts";
import { HttpError } from "./errors.ts";
import { zipParts } from "./unzip.ts";
import { wordNumbers, type NumberOf } from "./wordnumbers.ts";

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const plain = (s: string) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (m, hex, dec, name) => {
  const code = hex ? parseInt(hex, 16) : dec ? Number(dec) : 0;
  return code ? (code <= 0x10ffff ? String.fromCodePoint(code) : m) : NAMED[name] ?? m;
});
const attrOf = (tag: string, name: string) => { const m = tag.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`)); return m ? plain(m[1]) : undefined; };
const notRead = (name: string, what: string) => new HttpError(400, `${name} is not ${what} that can be read. If it has a password, remove it, or save the file as PDF and try again.`);

/** The words of one Word part: paragraphs on their own lines behind their number, table rows on one line, deleted tracked changes left out. */
function wordText(xml: string, numberOf: NumberOf): string {
  // A text box is stored twice (the second copy is for old programs), and moved text where it was and where it went.
  const once = xml.replace(/<mc:Fallback\b[\s\S]*?<\/mc:Fallback>/g, "").replace(/<w:moveFrom\b[\s\S]*?<\/w:moveFrom>/g, "");
  let out = "", cells = 0;
  // The settings (pPr) of the paragraph being read; `gone` is one whose end was deleted, which has a number only if it still has words.
  type Par = { style?: string; numId?: string; ilvl?: string; gone?: boolean };
  let par = null as Par | null, gone = null as Par | null, old = false;
  const number = (p: Par) => { const n = numberOf(p.style, p.numId, p.ilvl); if (n) out += `${n} `; };
  for (const m of once.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<(\/?w:(?:p|tab|br|cr|noBreakHyphen|tc|pPr|pPrChange|pStyle|numId|ilvl|del))(?=[\s/>])[^>]*>/g)) {
    if (m[2]?.endsWith("w:pPrChange")) old = m[2][0] !== "/";   // the settings before a tracked change
    else if (old) continue;
    else if (m[2] === "w:pPr") par = m[0].endsWith("/>") ? null : {};
    else if (par) {
      if (m[2] === "w:pStyle") par.style = attrOf(m[0], "w:val");
      else if (m[2] === "w:numId") par.numId = attrOf(m[0], "w:val");
      else if (m[2] === "w:ilvl") par.ilvl = attrOf(m[0], "w:val");
      else if (m[2] === "w:del") par.gone = true;
      else if (m[2] === "/w:pPr") { if (par.gone) gone = par; else number(par); par = null; }
    }
    else if (m[1] !== undefined) { if (gone) { number(gone); gone = null; } out += plain(m[1]); }
    else if (m[2] === "w:tab") out += "\t";
    else if (m[2] === "w:br" || m[2] === "w:cr") out += "\n";
    else if (m[2] === "w:noBreakHyphen") out += "-";
    else if (m[2] === "w:tc") cells++;
    else if (m[2] === "/w:p") { gone = null; out += cells ? " " : "\n"; }
    else if (m[2] === "/w:tc") { cells--; out = `${out.trimEnd()} | `; }
  }
  return out;
}

export async function docxPages(name: string, buf: Buffer): Promise<Page[]> {
  const parts = await zipParts(buf, /^word\/(document|footnotes|endnotes|styles|numbering)\.xml$/).catch(() => null);
  const body = parts?.get("word/document.xml");
  if (!body) throw notRead(name, "a Word document");
  // End of a table row: the last separator becomes the line break.
  let numbered = false;
  const text = (xml?: string) => {
    const next = wordNumbers(parts!.get("word/numbering.xml"), parts!.get("word/styles.xml"));
    return wordText((xml ?? "").replace(/<\/w:tr>/g, "</w:tr><w:br/>"), (...p) => { const n = next(...p); numbered ||= !!n; return n; }).replace(/ \| *\n/g, "\n").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
  };
  const main = text(body);
  const pages = [
    // Word works out automatic numbers when it shows the file, and so do we: the label says that they are not stored as text.
    { label: numbered ? "Text (automatic numbers worked out from the file)" : "Text", text: main },
    { label: "Footnotes", text: text(parts!.get("word/footnotes.xml")) },
    { label: "Endnotes", text: text(parts!.get("word/endnotes.xml")) },
  ];
  return pages.filter((p, i) => !i || p.text).map((p, i) => ({ n: i + 1, ...p }));
}

const DATE_FORMATS = new Set([14, 15, 16, 17, 22]);
/** A day count as Excel keeps dates (from 1900, or 1904 in some Mac files) as YYYY-MM-DD, with the time when there is one. */
function excelDate(serial: number, from1904: boolean): string {
  const iso = new Date(Math.round((serial + (from1904 ? 1462 : 0) - 25569) * 86_400_000)).toISOString();
  return serial % 1 ? iso.slice(0, 16).replace("T", " ") : iso.slice(0, 10);
}
const MAX_SHEET_CHARS = 2_000_000;

/** One page per sheet, each row on one line as "a | b | c": the values as saved, dates as YYYY-MM-DD. */
export async function xlsxPages(name: string, buf: Buffer): Promise<Page[]> {
  const parts = await zipParts(buf, /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/).catch(() => null);
  const book = parts?.get("xl/workbook.xml");
  if (!book) throw notRead(name, "an Excel file");
  const runs = (xml: string) => [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => plain(m[1])).join("");
  const strings = [...(parts!.get("xl/sharedStrings.xml") ?? "").matchAll(/<si\s*\/>|<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => runs(m[1] ?? ""));
  const styles = parts!.get("xl/styles.xml") ?? "";
  const custom = new Set([...styles.matchAll(/<numFmt\s[^>]*>/g)].filter((m) => /[dy]/i.test((attrOf(m[0], "formatCode") ?? "").replace(/"[^"]*"|\[[^\]]*\]|\\./g, ""))).map((m) => Number(attrOf(m[0], "numFmtId"))));
  const dates = [...(styles.match(/<cellXfs\b[\s\S]*?<\/cellXfs>/)?.[0] ?? "").matchAll(/<xf\s[^>]*>/g)].map((m) => { const id = Number(attrOf(m[0], "numFmtId")); return DATE_FORMATS.has(id) || custom.has(id); });
  const from1904 = /<workbookPr\b[^>]*date1904="(1|true)"/.test(book);
  const files = new Map([...(parts!.get("xl/_rels/workbook.xml.rels") ?? "").matchAll(/<Relationship\s[^>]*>/g)].map((m) => [attrOf(m[0], "Id"), (attrOf(m[0], "Target") ?? "").replace(/^\/?(xl\/)?/, "xl/")]));

  const value = (tag: string, inner: string): string => {
    const type = attrOf(tag, "t"), v = plain(inner.match(/<v[^>]*>([^<]*)<\/v>/)?.[1] ?? "");
    if (type === "s") return strings[Number(v)] ?? "";
    if (type === "inlineStr") return runs(inner);
    if (type === "b") return v === "1" ? "TRUE" : v ? "FALSE" : "";
    if (type || v === "") return v;
    const n = Number(v);
    if (!Number.isFinite(n)) return v;
    if (dates[Number(attrOf(tag, "s") ?? 0)] && n > 0 && n < 2_958_466) return excelDate(n, from1904);
    return String(Number(n.toPrecision(15)));   // 0.1+0.2 is stored as 0.30000000000000004
  };
  const column = (ref: string | undefined, next: number) => { const l = ref?.match(/^[A-Z]{1,3}/)?.[0]; return l ? [...l].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1 : next; };

  const pages = [...book.matchAll(/<sheet\s[^>]*>/g)].map((s, i) => {
    const xml = parts!.get(files.get(attrOf(s[0], "r:id")) ?? "") ?? "";
    const lines: string[] = [];
    let size = 0;
    for (const row of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells: string[] = [];
      for (const c of row[1].matchAll(/<c((?:\s[^>]*?)?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const at = column(attrOf(c[1], "r"), cells.length), v = value(c[1], c[2] ?? "").replace(/\s*\n\s*/g, " ");
        if (v) cells[at] = v;
      }
      if (!cells.length) continue;
      const line = Array.from(cells, (v) => v ?? "").join(" | ");
      if ((size += line.length) > MAX_SHEET_CHARS) { lines.push("(The rest of this sheet is too long to show here. Use Open original.)"); break; }
      lines.push(line);
    }
    return { n: i + 1, label: `Sheet: ${attrOf(s[0], "name") ?? i + 1}${attrOf(s[0], "state")?.includes("idden") ? " (hidden in Excel)" : ""}`, text: lines.join("\n") };
  });
  if (!pages.length) throw notRead(name, "an Excel file");
  return pages;
}

export const officePages = (name: string, buf: Buffer) => (/\.xlsx$/i.test(name) ? xlsxPages : docxPages)(name, buf);
