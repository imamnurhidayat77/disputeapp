// The reading part of a document page: the page panel (thumbnails), find in document, pages that render
// as they come into view, runs of scanned or empty pages folded into one line, and the text itself.
// Nothing here changes the stored text: every offset on screen still matches it, so selections, evidence
// and important passages line up.
import { readI } from "../../shared/readI";
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, fileUrl } from "../api";
import { flowText } from "../flowText";
import { SearchInput } from "../ui";
import { ChevronDown, ChevronRight, ChevronUp, Crop, External, ScanText } from "../icons";

/** True while the screen is at most `px` wide (the document page stacks to one column at 1100 px). */
export function useNarrow(px = 1100) {
  const q = `(max-width: ${px}px)`;
  const [narrow, setNarrow] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const m = matchMedia(q), on = () => setNarrow(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [q]);
  return narrow;
}

export type Page = { n: number; label: string; text: string; meta?: any };
export type Hit = { page: number; start: number; end: number };
/** A passage the AI pointed to (a summary point or a found passage), shown on the page until the panel closes. */
export type AiMark = { page: number; start: number; end: number; k: string };

/** What a page holds, for the panel marker and the folded rows. */
export function pageState(p: Page): "text" | "ocr" | "pending" | "empty" {
  if (p.meta?.ocr === "pending") return "pending";
  if (!p.text.trim()) return "empty";
  return p.meta?.ocr === "done" ? "ocr" : "text";
}
const STATE_LABEL = { text: "Text", ocr: "OCR", pending: "Reading", empty: "No text" } as const;

export type Block = { kind: "page"; page: Page } | { kind: "gap"; pages: Page[]; pending: boolean };
/** Pages in reading order, with each run of pages that have no text yet (scanned or blank) folded into one block. */
export function blocksOf(pages: Page[], isPdf: boolean): Block[] {
  const out: Block[] = [];
  for (const p of pages) {
    const st = pageState(p);
    if (!isPdf || st === "text" || st === "ocr") { out.push({ kind: "page", page: p }); continue; }
    const last = out[out.length - 1];
    if (last?.kind === "gap" && last.pending === (st === "pending") && last.pages[last.pages.length - 1].n === p.n - 1) last.pages.push(p);
    else out.push({ kind: "gap", pages: [p], pending: st === "pending" });
  }
  return out;
}
export const blockId = (b: Block) => `pg-${b.kind === "page" ? b.page.n : b.pages[0].n}`;

/** The text as shown: soft line breaks of a PDF become spaces (same length, so offsets still match). */
// Table pages (meta.layout "table") keep every line as laid out: each row holds a label and its amounts.
export const shownText = (p: Page, isPdf: boolean) => readI(isPdf && p.meta?.layout !== "table" ? flowText(p.text) : p.text);

/** Every place the query occurs, page by page (case-insensitive, at most 1000). */
export function findHits(pages: Page[], isPdf: boolean, q: string): Hit[] {
  const needle = q.trim().toLowerCase();
  if (needle.length < 2) return [];
  const out: Hit[] = [];
  for (const p of pages) {
    const hay = shownText(p, isPdf).toLowerCase();
    for (let i = hay.indexOf(needle); i >= 0 && out.length < 1000; i = hay.indexOf(needle, i + needle.length)) out.push({ page: p.n, start: i, end: i + needle.length });
  }
  return out;
}

/* ------------------------------------------------------------------ find bar */

export function FindBar({ query, onQuery, hits, cur, onStep, inputRef, pages, onJump, children }: {
  query: string; onQuery: (q: string) => void; hits: number; cur: number; onStep: (d: 1 | -1) => void;
  inputRef: React.RefObject<HTMLInputElement | null>; pages?: Page[]; onJump: (n: number) => void; children?: React.ReactNode;
}) {
  const searching = query.trim().length >= 2;
  return (
    <div className="findbar" role="search">
      <SearchInput value={query} onChange={onQuery} label="Find in this document" placeholder="Find in this document" inputRef={inputRef}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onStep(e.shiftKey ? -1 : 1); } }} />
      {searching && <span className="findcount" role="status" aria-live="polite">{hits ? `${cur + 1} of ${hits}` : "No matches"}</span>}
      {searching && hits > 0 && <span className="row nowrap">
        <button type="button" className="iconbtn" aria-label="Previous match" title="Previous match (Shift+Enter)" onClick={() => onStep(-1)}><ChevronUp size={16} /></button>
        <button type="button" className="iconbtn" aria-label="Next match" title="Next match (Enter)" onClick={() => onStep(1)}><ChevronDown size={16} /></button>
      </span>}
      {/* On narrow screens there is no page panel: a page list takes its place. */}
      {pages && pages.length > 1 && <select className="pagejump" aria-label="Go to page" value="" onChange={(e) => e.target.value && onJump(Number(e.target.value))}>
        <option value="">Go to page…</option>
        {pages.map((p) => <option key={p.n} value={p.n}>Page {p.n} · {STATE_LABEL[pageState(p)]}</option>)}
      </select>}
      {children}
    </div>
  );
}

/* ------------------------------------------------------------------ page panel */

/** Thumbnails of a PDF's pages with what each holds; the page in view is marked, a click goes to it. */
export function PageRail({ docId, pages, current, onJump }: { docId: number; pages: Page[]; current: number; onJump: (n: number) => void }) {
  const rail = useRef<HTMLElement>(null);
  // Keep the current page visible in the panel without moving the document.
  useEffect(() => {
    const r = rail.current, el = r?.querySelector<HTMLElement>(`[data-n="${current}"]`);
    if (!r || !el) return;
    // Measured on screen: offsetTop of a sticky panel counts the page's own scroll, which sent the panel to the top.
    const top = el.getBoundingClientRect().top - r.getBoundingClientRect().top + r.scrollTop;
    if (top < r.scrollTop || top + el.offsetHeight > r.scrollTop + r.clientHeight) r.scrollTo({ top: top - r.clientHeight / 3 });
  }, [current]);
  return (
    <nav className="pagerail" ref={rail} aria-label="Pages">
      <ol>
        {pages.map((p) => {
          const st = pageState(p);
          return (
            <li key={p.n}>
              <button type="button" className={`ghost thumb ${p.n === current ? "on" : ""}`} data-n={p.n} aria-current={p.n === current ? "page" : undefined}
                aria-label={`Page ${p.n}, ${STATE_LABEL[st].toLowerCase()}`} onClick={() => onJump(p.n)}>
                <RailThumb src={fileUrl(`/documents/${docId}/thumbs/${p.n}?upright=1`)} />
                <span className="thumb-meta"><span>{p.n}</span><span className={`pmark ${st}`}>{STATE_LABEL[st]}</span></span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** A thumbnail in the page panel, asked for once it is in view and scrolling has paused (like the page images). */
function RailThumb({ src }: { src: string }) {
  const ref = useRef<HTMLImageElement>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || on) return;
    const io = new IntersectionObserver((es) => {
      if (es[es.length - 1].isIntersecting) whenSettled(el, () => { io.disconnect(); setOn(true); });
      else settled.delete(el);
    }, { rootMargin: "200px 0px" });
    io.observe(el);
    return () => { io.disconnect(); settled.delete(el); };
  }, [on]);
  return <img ref={ref} src={on ? src : undefined} alt="" decoding="async" width={84} height={119} />;
}

/* ------------------------------------------------------------------ pages */

/** Renders its content once it comes near the view (and from then on), so long PDFs open fast. */
function Lazy({ estimate, force, children }: { estimate: number; force: boolean; children: () => React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(force);
  useEffect(() => { if (force) setSeen(true); }, [force]);
  useEffect(() => {
    if (seen || !ref.current) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setSeen(true); }, { rootMargin: "1500px 0px" });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [seen]);
  if (seen) return <>{children()}</>;
  return <div ref={ref} className="page-placeholder" style={{ height: estimate }} aria-hidden="true" />;
}
// A rough height before a page is drawn, from its length, so the scroll bar and jumps stay steady.
const estimateHeight = (p: Page) => Math.min(1400, Math.max(160, 64 + Math.ceil(p.text.length / 85) * 26));

/** Area marks (evidence and important areas) on page n of a document. */
export function areaMarks(doc: any, n: number): AreaMark[] {
  return [
    ...doc.evidence.filter((e: any) => e.location.region && e.location.page === n).map((e: any) => ({ key: `e${e.id}`, region: e.location.region, kind: "ev" as const, label: e.ref, ev: e.id })),
    ...doc.highlights.filter((h: any) => h.region && h.page === n).map((h: any) => ({ key: `h${h.id}`, region: h.region, kind: "hl" as const, label: "Important area", hl: h.id })),
  ];
}

export function DocPages({ doc, hits, cur, force, onPage, areaPages, onAreaPage, onTurn, picking, selected, onPick, ai = [] }: {
  doc: any; hits: Hit[]; cur: number; force: Set<number>; onPage: (n: number) => void; ai?: AiMark[];
  /** PDF pages shown as their image, where areas can be chosen (instead of as text). */
  areaPages: Set<number>; onAreaPage: (n: number) => void;
  /** Told the upright turn of each PDF page shown as text, once it comes near the screen. */
  onTurn?: (n: number, turn: number) => void;
  picking: boolean; selected: { page: number; region: Region } | null; onPick: (page: number, r: Region) => void;
}) {
  const isPdf = doc.kind === "pdf";
  const blocks = useMemo(() => blocksOf(doc.pages, isPdf), [doc.pages, isPdf]);
  // Turns the server already knows need no request of their own.
  useMemo(() => { for (const [n, t] of Object.entries(doc.turns ?? {})) if (!turns.has(`${doc.id}:${n}`)) turns.set(`${doc.id}:${n}`, Promise.resolve(Number(t))); }, [doc.id, doc.turns]);
  const box = useRef<HTMLDivElement>(null);
  // The page in view: the last block whose top has passed a line a little below the top bar.
  useEffect(() => {
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const line = 140;
        let n = doc.pages[0]?.n ?? 1;
        for (const el of box.current?.querySelectorAll<HTMLElement>("[data-first]") ?? []) {
          if (el.getBoundingClientRect().top > line) break;
          n = Number(el.dataset.first);
          const last = Number(el.dataset.last);
          if (el.getBoundingClientRect().bottom > line && last > n) break;
        }
        onPage(n);
      });
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => { cancelAnimationFrame(raf); window.removeEventListener("scroll", onScroll); };
  }, [doc.pages, onPage]);
  return (
    <div ref={box} className="pages">
      {blocks.map((b) => b.kind === "gap"
        ? <GapRow key={blockId(b)} doc={doc} b={b} />
        : doc.forwarded && b.page.meta?.part === "header" ? <FoldedHeader key={blockId(b)} doc={doc} page={b.page} hits={hits} cur={cur} />
        : <article key={blockId(b)} id={blockId(b)} className="paper" data-first={b.page.n} data-last={b.page.n} aria-label={b.page.label}>
            <header className="paper-head">
              {b.page.meta?.ocr === "done" && <span className="ocr-tag" title="Text read from a scanned image: check names, dates and amounts against the original"><ScanText size={12} />OCR</span>}
              <span className="paper-no">{isPdf ? `Page ${b.page.n}` : b.page.label}</span>
              {isPdf && (() => {
                const n = areaMarks(doc, b.page.n).length, on = areaPages.has(b.page.n);
                return <button type="button" className={`ghost area-toggle ${on ? "on" : ""}`} aria-pressed={on} onClick={() => onAreaPage(b.page.n)}
                  title={on ? "Show the text of this page" : picking ? "Show the page image to choose an area (a table, signature or picture)" : "Show the page image"}>
                  <Crop size={13} />{on ? "Show text" : picking ? "Select area" : "Page image"}{n > 0 && !on && <span className="count">{n}</span>}
                </button>;
              })()}
              {isPdf && <a className="iconbtn sm" href={fileUrl(`/documents/${doc.id}/file`) + `#page=${b.page.n}`} target="_blank" rel="noreferrer" aria-label={`Open page ${b.page.n} in the original`} title="Open this page in the original"><External size={13} /></a>}
            </header>
            {isPdf && areaPages.has(b.page.n) ? <>
              <PageImage docId={doc.id} n={b.page.n} alt={`Page ${b.page.n} of ${doc.title}`} marks={areaMarks(doc, b.page.n)} picking={picking}
                selected={selected?.page === b.page.n ? selected.region : null} onPick={(r) => onPick(b.page.n, r)}
                drawn={doc.shapes?.[b.page.n]} known={doc.turns?.[b.page.n]}
                text={{ hits: hits.flatMap((h, i) => (h.page === b.page.n ? [{ ...h, i }] : [])), cur,
                  evidence: doc.evidence.filter((e: any) => e.location.page === b.page.n && e.location.end > e.location.start).map((e: any) => ({ start: e.location.start, end: e.location.end, id: e.id, ref: e.ref })),
                  highlights: doc.highlights.filter((h: any) => h.page === b.page.n && !h.region),
                  ai: ai.filter((a) => a.page === b.page.n) }} />
            </> : <Lazy estimate={estimateHeight(b.page)} force={force.has(b.page.n)}>
              {() => <>{isPdf && onTurn && <TurnProbe docId={doc.id} n={b.page.n} onTurn={onTurn} />}{b.page.meta?.part === "body" && !b.page.text.trim()
                ? <p className="pagetext muted">This email has no readable text. Use <a href={fileUrl(`/documents/${doc.id}/file`)} target="_blank" rel="noreferrer">Open original</a>.</p>
                : <PageText page={b.page} flow={isPdf}
                    evidence={doc.evidence.filter((e: any) => e.location.page === b.page.n && e.location.end > e.location.start)}
                    highlights={doc.highlights.filter((h: any) => h.page === b.page.n && !h.region)}
                    hits={hits.flatMap((h, i) => (h.page === b.page.n ? [{ ...h, i }] : []))} cur={cur}
                    ai={ai.filter((a) => a.page === b.page.n)} />}</>}
            </Lazy>}
          </article>)}
    </div>
  );
}

/**
 * A forwarded email's own header (the forward that reached us): its original's header is shown above, so this one
 * folds into a line that opens. It opens by itself when a find match or a mark is in it.
 */
function FoldedHeader({ doc, page, hits, cur }: { doc: any; page: Page; hits: Hit[]; cur: number }) {
  const evidence = doc.evidence.filter((e: any) => e.location.page === page.n && e.location.end > e.location.start);
  const highlights = doc.highlights.filter((h: any) => h.page === page.n);
  const mine = hits.flatMap((h, i) => (h.page === page.n ? [{ ...h, i }] : []));
  const field = (k: string) => page.text.match(new RegExp(`^${k}:[ \\t]*(.*)$`, "im"))?.[1].replace(/\s*<[^>]*>\s*$/, "").trim();
  const [open, setOpen] = useState(false);
  const shown = open || mine.length > 0 || evidence.length > 0 || highlights.length > 0;
  return (
    <details id={`pg-${page.n}`} className="paper paper-fold" data-first={page.n} data-last={page.n} open={shown}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary><ChevronRight size={14} className="fold-chev" aria-hidden="true" /><span className="paper-no">{page.label}</span><span className="fold-sum">Forward received from {field("From") || "—"}{field("Date") ? ` · ${field("Date")}` : ""}</span></summary>
      <PageText page={page} evidence={evidence} highlights={highlights} hits={mine} cur={cur} />
    </details>
  );
}

/** One thin row for a run of pages with no text yet: scanned images waiting for OCR, or pages with nothing to read. */
function GapRow({ doc, b }: { doc: any; b: Extract<Block, { kind: "gap" }> }) {
  const a = b.pages[0].n, z = b.pages[b.pages.length - 1].n;
  const which = a === z ? `Page ${a}` : `Pages ${a}–${z}`;
  const ocrNone = b.pages.every((p) => p.meta?.ocr === "none");
  // "broken": the file has a text layer, but its letters come out as nonsense, so the page is read from its image.
  const broken = b.pages.every((p) => p.meta?.layer === "broken");
  const what = b.pending ? (broken ? "the text in the file is unreadable, reading it with OCR" : "scanned image, OCR pending")
    : ocrNone ? (broken ? "the text in the file is unreadable and OCR found no words" : "scanned image, no words found by OCR") : "no text (scanned image or blank)";
  return (
    <div id={blockId(b)} className={`gaprow ${b.pending ? "pending" : ""}`} data-first={a} data-last={z} role={b.pending ? "status" : undefined}>
      <ScanText size={15} aria-hidden="true" />
      <span><b>{which}</b>: {what}</span>
      <a href={fileUrl(`/documents/${doc.id}/file`) + `#page=${a}`} target="_blank" rel="noreferrer">Open in the original <External size={12} /></a>
    </div>
  );
}

/** The scroll target for page n: its own page, or the folded row that holds it. */
export function pageElement(pages: Page[], isPdf: boolean, n: number): HTMLElement | null {
  const b = blocksOf(pages, isPdf).find((x) => (x.kind === "page" ? x.page.n === n : x.pages.some((p) => p.n === n)));
  return b ? document.getElementById(blockId(b)) : null;
}

/* ------------------------------------------------------------------ text */

// An email's footer (unsubscribe, notification preferences) after its last separator line: shown dimmed, never changed.
const SEPARATOR = /^[ \t]*(?:_{10,}|-{10,}|={10,})[ \t]*$/gm;
const FOOTER = /unsubscribe|notification preferences|manage (?:your )?(?:email |subscription )?preferences|opt[ -]out|you (?:are )?receiv(?:ed|ing) this/i;
function footerStart(page: Page): number {
  if (page.meta?.part !== "body") return -1;
  const seps = [...page.text.matchAll(SEPARATOR)];
  const last = seps[seps.length - 1];
  if (!last) return -1;
  const rest = page.text.slice(last.index! + last[0].length);
  return FOOTER.test(rest) && rest.length < 4000 ? last.index! : -1;
}

/**
 * Email bodies, above all Outlook forwards, carry runs of empty lines. On screen a run shows as one blank line
 * (and blank lines before the first words not at all). The extra lines stay in the page, hidden, so the stored
 * text is not changed and offsets of evidence, marks and new selections still match it.
 */
function squeezeBlank(s: string, atStart: boolean): React.ReactNode {
  const out: React.ReactNode[] = [];
  let last = 0;
  const lead = atStart ? /^(?:[^\S\n]*\n)+/.exec(s) : null;
  if (lead) { out.push(<span key="lead" className="sq">{lead[0]}</span>); last = lead[0].length; }
  // A run of two or more blank lines: the first line break and one blank line stay, the rest is hidden.
  const base = last;
  for (const m of s.slice(base).matchAll(/\n[^\S\n]*\n(?:[^\S\n]*\n)+/g)) {
    const at = base + m.index!, keep = m[0].indexOf("\n", 1) + 1;
    out.push(s.slice(last, at + keep), <span key={at} className="sq">{m[0].slice(keep)}</span>);
    last = at + m[0].length;
  }
  if (!out.length) return s;
  out.push(s.slice(last));
  return out;
}

export function PageText({ page, evidence, highlights = [], flow, hits = [], cur = -1, ai = [] }: {
  page: Page; evidence: any[]; highlights?: any[]; flow?: boolean; hits?: (Hit & { i: number })[]; cur?: number; ai?: AiMark[];
}) {
  // Split the text into segments at every boundary; the container's textContent stays exactly page.text long
  // (flowText only swaps soft line breaks for spaces, so every offset still matches the stored text).
  const table = page.meta?.layout === "table";
  const text = useMemo(() => readI(flow && !table ? flowText(page.text) : page.text), [page, flow, table]);
  const show = (s: number, e: number) => (page.meta?.part === "body" ? squeezeBlank(text.slice(s, e), s === 0) : text.slice(s, e));
  const parts = useMemo(() => {
    const cuts = new Set([0, page.text.length]);
    for (const e of evidence) { cuts.add(e.location.start); cuts.add(e.location.end); }
    for (const h of highlights) { cuts.add(h.start); cuts.add(h.end); }
    for (const h of hits) { cuts.add(h.start); cuts.add(h.end); }
    for (const a of ai) { cuts.add(a.start); cuts.add(a.end); }
    const foot = footerStart(page);
    if (foot > 0) cuts.add(foot);
    const pts = [...cuts].sort((a, b) => a - b);
    return pts.slice(0, -1).map((s, i) => ({ s, e: pts[i + 1], foot: foot >= 0 && s >= foot,
      evs: evidence.filter((x) => x.location.start <= s && x.location.end >= pts[i + 1]),
      hls: highlights.filter((h) => h.start <= s && h.end >= pts[i + 1]),
      hit: hits.find((h) => h.start <= s && h.end >= pts[i + 1]),
      ai: ai.filter((a) => a.start <= s && a.end >= pts[i + 1]) }));
  }, [page, evidence, highlights, hits, ai]);
  return (
    <div className={table ? "pagetext table" : "pagetext"} data-page={page.n}>
      {parts.map((p) => {
        // Where an important passage starts, the panel's "show in document" lands here.
        const starts = p.hls.filter((h) => h.start === p.s).map((h) => h.id).join(" ") || undefined;
        const find = p.hit ? `find${p.hit.i === cur ? " cur" : ""}` : "";
        const hitAttr = p.hit && p.hit.start === p.s ? p.hit.i : undefined;
        // Evidence stays yellow; an important passage is blue with a dashed underline (the underline also shows it on yellow).
        if (p.evs.length) return <mark key={p.s} id={p.s === p.evs[0].location.start ? `ev-${p.evs[0].id}` : undefined} className={[p.hls.length ? "imp-under" : "", find].filter(Boolean).join(" ") || undefined} data-hl={starts} data-hit={hitAttr} tabIndex={starts ? -1 : undefined} title={p.evs.map((e) => e.ref).join(", ") + (p.hls.length ? " · important" : "")}>{show(p.s, p.e)}</mark>;
        if (p.hls.length) return <mark key={p.s} className={["imp", find].filter(Boolean).join(" ")} data-hl={starts} data-hit={hitAttr} tabIndex={starts ? -1 : undefined} title="Important passage">{show(p.s, p.e)}</mark>;
        if (p.hit) return <mark key={p.s} className={find} data-hit={hitAttr}>{show(p.s, p.e)}</mark>;
        const aiAt = p.ai.filter((a) => a.start === p.s).map((a) => a.k).join(" ") || undefined;
        if (p.ai.length) return <mark key={p.s} className="ai" data-ai={aiAt} title="Pointed out by AI: check it">{show(p.s, p.e)}</mark>;
        return <span key={p.s} className={p.foot ? "mailfoot" : undefined}>{show(p.s, p.e)}</span>;
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ selection popover */

/**
 * Small actions next to selected text. It follows the selection while the page scrolls and sits above it
 * (below it on touch screens, where the system's own selection menu is above).
 */
export function SelectionPopover({ range, children, onClose }: { range: Range; children: React.ReactNode; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; below: boolean } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const r = range.getBoundingClientRect(), el = box.current;
      if (!el || (!r.width && !r.height)) return;
      const w = el.offsetWidth, h = el.offsetHeight, gap = 8;
      const touch = matchMedia("(pointer: coarse)").matches;
      let top = touch ? r.bottom + gap : r.top - h - gap;
      if (top < 64) top = r.bottom + gap;
      if (top + h > innerHeight - 8) top = Math.max(64, r.top - h - gap);
      const left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), innerWidth - w - 8);
      const below = top > r.top;
      setPos((p) => (p && Math.abs(p.top - top) < .5 && Math.abs(p.left - left) < .5 ? p : { top, left, below }));
    };
    // Follow the words every frame while open: scrolling, resizing and pages drawing nearby all move them.
    let raf = 0;
    const loop = () => { place(); raf = requestAnimationFrame(loop); };
    loop();
    return () => cancelAnimationFrame(raf);
  }, [range]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector("dialog[open]")) onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  // In <body>: a transformed ancestor would otherwise become the frame that position: fixed is measured from.
  return createPortal(
    <div ref={box} className={`selpop ${pos?.below ? "below" : ""}`} role="toolbar" aria-label="Selected text" style={pos ? { top: pos.top, left: pos.left } : { visibility: "hidden" }}
      onMouseDown={(e) => e.preventDefault() /* keep the text selected while a button is pressed */}>
      {children}
    </div>,
    document.body,
  );
}

/* ------------------------------------------------------------------ areas of a page image */

/** An area in fractions of a page image; `turn` is how far that image was turned upright (degrees clockwise). */
export type Region = { x: number; y: number; w: number; h: number; turn?: number };
export type AreaMark = { key: string; region: Region; kind: "ev" | "hl"; label: string; ev?: number; hl?: number };
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const pct = (r: Region) => ({ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` });
/** The image of an area of page `page`, cut by the server from the stored file. */
export const areaUrl = (docId: number, page: number, r: Region) => fileUrl(`/documents/${docId}/area?page=${page}&x=${r.x}&y=${r.y}&w=${r.w}&h=${r.h}${r.turn ? `&turn=${r.turn}` : ""}`);

/** A region of an image, given for that image turned clockwise by `from` degrees, for the image turned by `to`. */
export function turnRegion(r: Region, from: number, to: number): Region {
  let out = { x: r.x, y: r.y, w: r.w, h: r.h };
  // Each quarter turn clockwise moves the point (x, y) to (1 - y, x).
  for (let q = (((to - from) % 360) + 360) % 360 / 90; q > 0; q--) out = { x: 1 - (out.y + out.h), y: out.x, w: out.h, h: out.w };
  return { ...out, ...(to ? { turn: to } : {}) };
}

// The upright turn of each page, asked for once per page while the document is open.
const turns = new Map<string, Promise<number>>();
function turnOf(docId: number, n: number) {
  const k = `${docId}:${n}`;
  if (!turns.has(k)) turns.set(k, few(() => api(`/documents/${docId}/turn?page=${n}`)).then((r: any) => r.turn || 0, () => 0));
  return turns.get(k)!;
}
// At most two of these slow requests (they wait on the server's page checks) at a time, in the order asked: the
// browser's few connections to the server stay free for the page images themselves.
let running = 0;
const queued: (() => void)[] = [];
async function few<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= 2) await new Promise<void>((r) => queued.push(r));
  running++;
  try { return await fn(); } finally { running--; queued.shift()?.(); }
}
/** Reports a text page's turn, so a page that lies sideways can open as its upright image instead. */
function TurnProbe({ docId, n, onTurn }: { docId: number; n: number; onTurn: (n: number, turn: number) => void }) {
  useEffect(() => { let live = true; turnOf(docId, n).then((t) => { if (live) onTurn(n, t); }); return () => { live = false; }; }, [docId, n]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

/**
 * A PDF page as its image, turned upright the way the OCR orientation check found it, with its marked areas.
 * New areas are drawn (and later cut) on this upright image; older ones are moved onto it.
 */
function PageImage({ docId, n, alt, marks, picking, selected, onPick, text, drawn, known }: {
  docId: number; n: number; alt: string; marks: AreaMark[]; picking: boolean; selected: Region | null; onPick: (r: Region) => void;
  text: Omit<LayerProps, "n" | "words">;
  /** The page's shape as drawn (width / height) and its upright turn, when the server already knows them. */
  drawn?: number; known?: number;
}) {
  const [turn, setTurn] = useState<number | null>(known ?? null);
  const [go, setGo] = useState(false);
  const [words, setWords] = useState<Word[]>([]);
  // The box has the page's final shape from the start (as drawn, turned upright once the turn is known), so
  // nothing below it moves when the image arrives. Without a size from the server: the last page seen.
  const [seenShape, setSeenShape] = useState<number | null>(null);
  const ratio = seenShape ?? (drawn ? (turn ?? 0) % 180 ? 1 / drawn : drawn : lastShape.get(docId) ?? 1 / 1.414);
  const shape = (img: HTMLImageElement) => { if (img.naturalWidth) { const r = img.naturalWidth / img.naturalHeight; lastShape.set(docId, r); setSeenShape(r); } };
  const holder = useRef<HTMLDivElement>(null);
  // Loading starts about two and a half pages before the page comes into view, so it is usually ready when it
  // arrives. Pages are asked for only when scrolling pauses, nearest to the middle of the screen first: a fast
  // scroll through a long document does not queue every page it passes.
  useEffect(() => {
    const el = holder.current;
    if (!el) return;
    const load = () => { io.disconnect(); setGo(true); turnOf(docId, n).then(setTurn); };
    const margin = Math.round((el.getBoundingClientRect().height || window.innerHeight) * 2.5);
    const io = new IntersectionObserver((es) => {
      if (es[es.length - 1].isIntersecting) whenSettled(el, load);
      else settled.delete(el);
    }, { rootMargin: `${margin}px 0px` });
    io.observe(el);
    return () => { io.disconnect(); settled.delete(el); };
  }, [docId, n]);
  // The words (text layer) are asked for once the page image is on screen, so they never hold up the image.
  const [shown, setShown] = useState(false);
  useEffect(() => { if (shown) wordsOf(docId, n).then(setWords); }, [docId, n, shown]);
  // While the page image loads, its small upright thumbnail shows, stretched and blurred.
  const thumb = fileUrl(`/documents/${docId}/thumbs/${n}?upright=1`);
  // The full image is asked for once the thumbnail is in, and only two at a time: the browser's few connections
  // to the server then carry the previews first and the nearest pages' images next.
  const [full, setFull] = useState(false);
  const release = useRef<(() => void) | null>(null);
  const afterThumb = () => { if (!release.current) release.current = imageTurn(holder.current, () => setFull(true)); };
  useEffect(() => () => release.current?.(), []);
  if (!go || turn === null || !full) return <div ref={holder} className="area-wrap loading" style={{ aspectRatio: ratio }} aria-busy="true" aria-label={`Loading ${alt}`}>
    {go && <img className="page-lqip" src={thumb} alt="" onLoad={afterThumb} onError={afterThumb} />}
  </div>;
  const here = (r: Region) => turnRegion(r, r.turn || 0, turn);
  return <AreaPicker src={areaUrl(docId, n, { x: 0, y: 0, w: 1, h: 1, ...(turn ? { turn } : {}) })} alt={alt} picking={picking}
    ratio={ratio} backdrop={thumb} onShape={(img) => { shape(img); setShown(true); release.current?.(); }}
    marks={marks.map((m) => ({ ...m, region: here(m.region) }))} selected={selected ? here(selected) : null}
    onPick={(r) => onPick(turn ? { ...r, turn } : r)}>
    {words.length > 0 && <TextLayer n={n} words={words} {...text} />}
  </AreaPicker>;
}

// Full page images being loaded: at most two at a time, in the order asked. `imageTurn` calls `start` when it is
// this page's turn and returns the function that frees the place (once its image is in, or the page is gone).
let loadingImages = 0;
const nextImages = new Map<() => void, Element | null>();
const fromMiddle = (el: Element | null) => { if (!el) return Infinity; const r = el.getBoundingClientRect(); return Math.abs(r.top + r.height / 2 - window.innerHeight / 2); };
// The waiting page nearest the middle of the screen goes next.
function nextImage() {
  const [begin] = [...nextImages].sort(([, a], [, b]) => fromMiddle(a) - fromMiddle(b))[0] ?? [];
  if (begin) { nextImages.delete(begin); begin(); }
}
function imageTurn(el: Element | null, start: () => void) {
  let state: "waiting" | "loading" | "done" = "waiting";
  const begin = () => { if (state !== "waiting") return; state = "loading"; loadingImages++; start(); };
  if (loadingImages < 2) begin(); else nextImages.set(begin, el);
  return () => {
    if (state === "loading") { loadingImages--; nextImage(); }
    else if (state === "waiting") nextImages.delete(begin);
    state = "done";
  };
}

// Pages waiting for scrolling to pause before they are asked for.
const settled = new Map<Element, () => void>();
let scrollTimer: ReturnType<typeof setTimeout> | undefined;
function flushSettled() {
  const mid = window.innerHeight / 2;
  const far = (el: Element) => { const r = el.getBoundingClientRect(); return Math.abs(r.top + r.height / 2 - mid); };
  const ready = [...settled].sort(([a], [b]) => far(a) - far(b));
  settled.clear();
  for (const [, load] of ready) load();
}
function whenSettled(el: Element, load: () => void) {
  settled.set(el, load);
  if (!scrollTimer) scrollTimer = setTimeout(() => { scrollTimer = undefined; flushSettled(); }, 150);
}
if (typeof window !== "undefined") window.addEventListener("scroll", () => {
  clearTimeout(scrollTimer);
  scrollTimer = setTimeout(() => { scrollTimer = undefined; flushSettled(); }, 150);
}, { passive: true });

// The shape (width / height) of the last page image seen in each document.
const lastShape = new Map<number, number>();

type Word = { x: number; y: number; w: number; h: number; t: string; s: number; e: number };
// The words of each page shown as an image (read from the upright image), asked for once per page.
const wordCache = new Map<string, Promise<Word[]>>();
function wordsOf(docId: number, n: number) {
  const k = `${docId}:${n}`;
  if (!wordCache.has(k)) wordCache.set(k, few(() => api(`/documents/${docId}/words?page=${n}`)).then((r: any) => r.words || [], () => { wordCache.delete(k); return []; }));
  return wordCache.get(k)!;
}

type Span = { start: number; end: number };
type LayerProps = {
  n: number; words: Word[]; hits: (Hit & { i: number })[]; cur: number;
  evidence: (Span & { id: number; ref: string })[]; highlights: (Span & { id: number })[]; ai: AiMark[];
};
/**
 * The page's words laid over its image, invisible but selectable and searchable, like the text layer of a PDF
 * reader. Each word carries its place in the page text, so a selection here saves the same quote as on the text
 * page, and search matches, evidence and AI quotes are painted over the words on the image.
 */
type Bar = { cls: string; x: number; y: number; r: number; b: number };
/** One continuous bar per marked line: neighbouring words of the same kind join; a wide blank (a table column) stays open. */
function markBars(words: Word[], kind: (w: Word) => string): Bar[] {
  const bars: Bar[] = [];
  let last: Bar | null = null;
  for (const w of words) {
    const cls = kind(w);
    if (!cls) { last = null; continue; }
    const mid = w.y + w.h / 2, gap = last ? w.x - last.r : 0;
    if (last && last.cls === cls && mid > last.y && mid < last.b && gap > -0.01 && gap < 0.025) {
      last.r = Math.max(last.r, w.x + w.w); last.y = Math.min(last.y, w.y); last.b = Math.max(last.b, w.y + w.h);
    } else bars.push(last = { cls, x: w.x, y: w.y, r: w.x + w.w, b: w.y + w.h });
  }
  return bars;
}
function TextLayer({ n, words, hits, cur, evidence, highlights, ai }: LayerProps) {
  const first = new Set<string>();
  // The first word of a passage carries its id, so "show in document" and Next/Previous land on it.
  const once = (key: string) => (first.has(key) ? undefined : (first.add(key), true));
  const touches = (w: Word, xs: Span[]) => w.s >= 0 && xs.some((a) => a.start < w.e && a.end > w.s);
  const bars = useMemo(() => markBars(words, (w) => (touches(w, evidence) ? "ev" : touches(w, highlights) ? "imp" : touches(w, ai) ? "ai" : "")), [words, evidence, highlights, ai]);
  return (
    <div className="textlayer" data-page={n} data-layer="">
      {bars.map((b, i) => <span key={`b${i}`} className={`tl-bar ${b.cls}`} aria-hidden="true" style={pct({ x: b.x, y: b.y, w: b.r - b.x, h: b.b - b.y })} />)}
      {words.map((w, i) => {
        const on = <T extends Span>(xs: T[]) => (w.s < 0 ? [] : xs.filter((a) => a.start < w.e && a.end > w.s));
        const hit = on(hits)[0], evs = on(evidence), hls = on(highlights), ais = on(ai);
        const cls = ["tl-word", evs.length ? "ev" : hls.length ? "imp" : ais.length ? "ai" : "", hit ? `find${hit.i === cur ? " cur" : ""}` : ""].filter(Boolean).join(" ");
        const hl = hls.filter((h) => once(`h${h.id}`)).map((h) => h.id).join(" ") || undefined;
        const aiK = ais.filter((a) => once(`a${a.k}`)).map((a) => a.k).join(" ") || undefined;
        return <React.Fragment key={i}>
          <span className={cls} data-s={w.s} data-e={w.e}
            id={evs[0] && once(`e${evs[0].id}`) ? `ev-${evs[0].id}` : undefined}
            data-hit={hit && once(`f${hit.i}`) ? hit.i : undefined} data-hl={hl} data-ai={aiK} tabIndex={hl ? -1 : undefined}
            title={evs.length ? evs.map((e) => e.ref).join(", ") : ais.length ? "Pointed out by AI: check it" : undefined}
            style={{ left: `${w.x * 100}%`, top: `${w.y * 100}%`, width: `${w.w * 100}%`, height: `${w.h * 100}%`, fontSize: `${w.h * 100}cqh` }}>{w.t}</span>{" "}
        </React.Fragment>;
      })}
    </div>
  );
}

/** Where a selection over a text layer starts and ends in the page text: from the first to the last word it touches. */
export function layerSpan(layer: Element, r: Range): Span | null {
  let start = Infinity, end = -1;
  for (const el of layer.querySelectorAll<HTMLElement>(".tl-word")) {
    const s = Number(el.dataset.s), e = Number(el.dataset.e);
    if (s < 0 || !r.intersectsNode(el.firstChild ?? el)) continue;
    start = Math.min(start, s); end = Math.max(end, e);
  }
  return end > start ? { start, end } : null;
}
/** The id of the chosen area's box, which the action popover sits next to. */
export const AREA_SEL = "area-sel";

/**
 * A page image with its marked areas. While `picking`, a box dragged over it (or placed with the keyboard: Enter,
 * the arrow keys to move, Shift with the arrow keys to resize, Enter to choose) is passed to `onPick`.
 */
export function AreaPicker({ src, alt, marks, picking, selected, onPick, children, ratio, backdrop, onShape }: {
  src: string; alt: string; marks: AreaMark[]; picking: boolean; selected?: Region | null; onPick: (r: Region) => void; children?: React.ReactNode;
  /** While the image loads: the box keeps this shape and shows `backdrop` (a small copy) in it. */
  ratio?: number; backdrop?: string; onShape?: (img: HTMLImageElement) => void;
}) {
  const [loaded, setLoaded] = useState(!backdrop);
  const box = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<Region | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const at = (e: React.PointerEvent) => {
    const b = box.current!.getBoundingClientRect();
    return { x: clamp((e.clientX - b.left) / b.width, 0, 1), y: clamp((e.clientY - b.top) / b.height, 0, 1) };
  };
  const span = (a: { x: number; y: number }, b: { x: number; y: number }): Region => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });
  const round = (r: Region): Region => {
    const f = (v: number) => Math.round(v * 10000) / 10000;
    return { x: f(r.x), y: f(r.y), w: f(Math.min(r.w, 1 - r.x)), h: f(Math.min(r.h, 1 - r.y)) };
  };
  const down = (e: React.PointerEvent) => {
    if (!picking || e.button !== 0) return;
    // A drag that starts on a word selects words (text layer); one from a blank part draws an area.
    if ((e.target as Element).closest(".tl-word")) return;
    e.preventDefault();
    box.current!.setPointerCapture(e.pointerId);
    start.current = at(e);
    setDraft({ ...start.current, w: 0, h: 0 });
  };
  const move = (e: React.PointerEvent) => { if (start.current) setDraft(span(start.current, at(e))); };
  const up = (e: React.PointerEvent) => {
    if (!start.current) return;
    const r = span(start.current, at(e));
    start.current = null; setDraft(null);
    // A click without a drag chooses nothing.
    if (r.w >= 0.01 && r.h >= 0.01) onPick(round(r));
  };
  const key = (e: React.KeyboardEvent) => {
    if (!picking) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (draft) { onPick(round(draft)); setDraft(null); } else setDraft({ x: 0.3, y: 0.4, w: 0.4, h: 0.2 });
      return;
    }
    if (e.key === "Escape" && draft) { e.stopPropagation(); setDraft(null); return; }
    const d = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>)[e.key];
    if (!d || !draft) return;
    e.preventDefault();
    const s = 0.02;
    setDraft((r) => {
      if (!r) return r;
      if (e.shiftKey) { const w = clamp(r.w + d[0] * s, 0.02, 1 - r.x), h = clamp(r.h + d[1] * s, 0.02, 1 - r.y); return { ...r, w, h }; }
      return { ...r, x: clamp(r.x + d[0] * s, 0, 1 - r.w), y: clamp(r.y + d[1] * s, 0, 1 - r.h) };
    });
  };
  return (
    <div ref={box} className={`area-wrap ${picking ? "picking" : ""}`} style={!loaded && ratio ? { aspectRatio: ratio } : undefined} aria-busy={!loaded || undefined} tabIndex={picking ? 0 : undefined}
      role={picking ? "application" : undefined}
      aria-label={picking ? `${alt}. Drag to draw a box around an area, or press Enter to place one, the arrow keys to move it, Shift with the arrow keys to resize it, and Enter to choose it.` : undefined}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { start.current = null; setDraft(null); }} onKeyDown={key}>
      {backdrop && !loaded && <img className="page-lqip" src={backdrop} alt="" />}
      <img src={src} alt={picking ? "" : alt} draggable={false} className={backdrop ? `page-full${loaded ? " in" : ""}` : undefined}
        onLoad={(e) => { onShape?.(e.currentTarget); setLoaded(true); }} onError={(e) => onShape?.(e.currentTarget)} />
      {children}
      {marks.map((m) => (
        <span key={m.key} className={`area-box ${m.kind}`} style={pct(m.region)} id={m.ev ? `ev-${m.ev}` : undefined} data-hl={m.hl} tabIndex={-1} title={m.label}>
          {m.kind === "ev" && <span className="area-tag">{m.label}</span>}
        </span>
      ))}
      {selected && !draft && <span id={AREA_SEL} className="area-box sel" style={pct(selected)} />}
      {draft && <span className="area-box draft" style={pct(draft)} />}
    </div>
  );
}
