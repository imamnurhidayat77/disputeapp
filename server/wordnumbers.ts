// Works out the automatic numbers of a Word file (1., 1.1, (a), Schedule 2 ...). The file only stores the rules
// (numbering.xml, and styles.xml for numbered headings) and which rule each paragraph follows, never the numbers.

export type NumberOf = (style: string | undefined, numId: string | undefined, ilvl: string | undefined) => string;

type Level = { start: number; format: string; text: string; restart?: number; style?: string; legal: boolean };
type Style = { basedOn?: string; numId?: string; ilvl?: string };
const LEVELS = 9;

const val = (xml: string, tag: string) => xml.match(new RegExp(`<w:${tag}\\s(?:[^>]*\\s)?w:val="([^"]*)"`))?.[1];
const attr = (xml: string, name: string) => xml.match(new RegExp(`^[^>]*\\sw:${name}="([^"]*)"`))?.[1];
const on = (xml: string, tag: string) => new RegExp(`<w:${tag}(?=[\\s/>])`).test(xml) && !/^(0|false|off)$/.test(val(xml, tag) ?? "");
/** Each <w:tag> element with what is inside it. Splitting keeps this quick on a damaged file, where a search for the end tag would not be. */
const each = (xml: string, tag: string) => xml.split(new RegExp(`<w:${tag}(?=[\\s>])`)).slice(1).map((s) => s.split(`</w:${tag}>`)[0]);

const ROMAN: [number, string][] = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
const roman = (n: number) => { let s = ""; for (const [v, r] of ROMAN) while (n >= v) { s += r; n -= v; } return s; };
// After z comes aa, bb, cc: Word repeats the letter.
const letter = (n: number) => String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.ceil(n / 26));
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
function show(n: number, format: string): string {
  if (format === "none") return "";
  if (format === "decimalZero") return String(n).padStart(2, "0");
  if (n < 1 || n > 5000) return String(n);
  if (format === "lowerLetter" || format === "upperLetter") return format[0] === "u" ? letter(n).toUpperCase() : letter(n);
  if (format === "lowerRoman" || format === "upperRoman") return format[0] === "u" ? roman(n).toUpperCase() : roman(n);
  return format === "ordinal" ? ordinal(n) : String(n);
}

const readLevel = (xml: string): Level => ({
  start: Number(val(xml, "start") ?? 0) || 0, format: val(xml, "numFmt") ?? "decimal", text: val(xml, "lvlText") ?? "",
  restart: val(xml, "lvlRestart") === undefined ? undefined : Number(val(xml, "lvlRestart")), style: val(xml, "pStyle"), legal: on(xml, "isLgl"),
});
const readLevels = (xml: string) => new Map(each(xml, "lvl").map((l) => [Number(attr(l, "ilvl")), readLevel(l)]));

/** Returns a function to call once for every paragraph, in order: it gives that paragraph's number as Word shows it, or "". */
export function wordNumbers(numbering = "", stylesXml = ""): NumberOf {
  const styles = new Map<string, Style>();
  let normal: string | undefined;
  for (const s of each(stylesXml, "style")) {
    const id = attr(s, "styleId");
    if (!id) continue;
    styles.set(id, { basedOn: val(s, "basedOn"), numId: val(s, "numId"), ilvl: val(s, "ilvl") });
    if (attr(s, "type") === "paragraph" && /^(1|true)$/.test(attr(s, "default") ?? "")) normal = id;
  }
  /** The style and those it is based on, nearest first. */
  const chain = (id: string | undefined) => { const out: string[] = []; while (id && styles.has(id) && !out.includes(id)) { out.push(id); id = styles.get(id)!.basedOn; } return out; };

  // A format newer programs know comes with a plain one for the others; the plain one is what we can show.
  const rules = numbering.split("<mc:Choice").map((s, i) => (i ? s.split("</mc:Choice>").slice(1).join("") : s)).join("");
  const lists = new Map(each(rules, "abstractNum").map((a) => [attr(a, "abstractNumId"), { levels: readLevels(a), link: val(a, "numStyleLink") }]));
  const nums = new Map(each(rules, "num").map((n) => [attr(n, "numId"), {
    list: val(n, "abstractNumId"),
    starts: new Map(each(n, "lvlOverride").flatMap((o) => { const s = val(o, "startOverride"); return s === undefined ? [] : [[Number(attr(o, "ilvl")), Number(s)] as const]; })),
    levels: readLevels(n),
  }]));
  /** The list a number id uses; a list can point to a list style that holds the real rules. */
  const listOf = (id: string | undefined, hops = 0): string | undefined => {
    const list = nums.get(id)?.list, link = lists.get(list)?.link;
    return link && hops < 5 ? listOf(styles.get(link)?.numId, hops + 1) ?? list : list;
  };

  const counts = new Map<string, (number | undefined)[]>();   // by list: number ids of one list count on together
  const used = new Set<string>();
  return (style, ownNum, ownLevel) => {
    const from = chain(style ?? normal), inherited = <K extends "numId" | "ilvl">(k: K) => from.map((s) => styles.get(s)![k]).find((v) => v !== undefined);
    const numId = ownNum ?? inherited("numId"), num = nums.get(numId);
    if (!numId || !num) return "";   // "0" means: no number here, whatever the style says
    const listId = listOf(numId)!, base = lists.get(listId)?.levels;
    if (!base) return "";
    const levelOf = (l: number) => num.levels.get(l) ?? base.get(l);
    const byStyle = ownNum === undefined ? [...base].find(([, l]) => l.style && from.includes(l.style))?.[0] : undefined;
    const at = Number(ownLevel ?? byStyle ?? (ownNum === undefined ? inherited("ilvl") : undefined) ?? 0);
    const level = levelOf(at);
    if (!level || !(at >= 0 && at < LEVELS)) return "";

    if (!counts.has(listId)) counts.set(listId, []);
    const n = counts.get(listId)!;
    // A list that starts again ("Restart at 1") says so once, on a number id of its own.
    if (!used.has(numId)) { used.add(numId); for (const l of num.starts.keys()) n[l] = undefined; }
    const first = (l: number) => num.starts.get(l) ?? levelOf(l)?.start ?? 1;
    n[at] = n[at] === undefined ? first(at) : n[at]! + 1;
    for (let l = 0; l < at; l++) n[l] ??= first(l);
    for (let l = at + 1; l < LEVELS; l++) { const r = levelOf(l)?.restart; if (r === undefined || at < r) n[l] = undefined; }

    if (level.format === "bullet") return "•";
    return level.text.replace(/%([1-9])/g, (_, d) => { const l = Number(d) - 1, f = levelOf(l)?.format ?? "decimal"; return show(n[l] ?? first(l), level.legal && f !== "none" ? "decimal" : f); }).trim();
  };
}
