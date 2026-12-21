// UI components: one vocabulary for buttons, fields, dates, tables, dialogs and status.
// Native elements are used wherever they carry the right semantics (select, checkbox, dialog);
// they are styled in styles.css so every page looks the same even without these wrappers.
import React, { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { Calendar, ChevronLeft, ChevronRight, ChevronDown, ChevronUp, ChevronsUpDown, Dots, Search, X } from "./icons";

/* ------------------------------------------------------------------ Button */

type BtnProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md";
  loading?: boolean;
  icon?: React.ReactNode;
};
export function Button({ variant = "primary", size = "md", loading, icon, children, className = "", disabled, ...p }: BtnProps) {
  const cls = [variant === "primary" ? "" : variant, size === "sm" ? "sm" : "", loading ? "is-loading" : "", className].filter(Boolean).join(" ");
  return (
    <button className={cls || undefined} disabled={disabled || loading} aria-busy={loading || undefined} {...p}>
      {loading ? <Spinner /> : icon}
      {children}
    </button>
  );
}
export const Spinner = ({ size = 14 }: { size?: number }) => <span className="spinner" style={{ width: size, height: size }} aria-hidden="true" />;

/* ------------------------------------------------------------------ Field: label + control + hint/error */

type FieldCtx = { id: string; describedBy?: string; invalid: boolean };
const FieldContext = createContext<FieldCtx | null>(null);
/** Wraps one control: gives it a label, an optional hint and an error, all wired for screen readers. */
export function Field({ label, hint, error, optional, required, children, className = "" }: {
  label: React.ReactNode; hint?: React.ReactNode; error?: React.ReactNode; optional?: boolean | string; required?: boolean; children: React.ReactNode; className?: string;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined, errId = error ? `${id}-err` : undefined;
  return (
    <FieldContext.Provider value={{ id, describedBy: [hintId, errId].filter(Boolean).join(" ") || undefined, invalid: !!error }}>
      <div className={`field ${error ? "has-error" : ""} ${className}`}>
        <label className="field-label" htmlFor={id}>
          {label}
          {required && <span className="req" aria-hidden="true">*</span>}
          {optional && <span className="opt">{optional === true ? "optional" : optional}</span>}
        </label>
        {children}
        {hint && !error && <div className="hint" id={hintId}>{hint}</div>}
        {error && <div className="field-error" id={errId} role="alert">{error}</div>}
      </div>
    </FieldContext.Provider>
  );
}
/** Props a control needs to join the surrounding Field. */
function useFieldProps(id?: string) {
  const f = useContext(FieldContext);
  return { id: id ?? f?.id, "aria-describedby": f?.describedBy, "aria-invalid": f?.invalid || undefined };
}

/* ------------------------------------------------------------------ Inputs */

type InputProps = React.InputHTMLAttributes<HTMLInputElement> & { icon?: React.ReactNode; suffix?: React.ReactNode };
export const Input = React.forwardRef<HTMLInputElement, InputProps>(function Input({ icon, suffix, className = "", id, ...p }, ref) {
  const fp = useFieldProps(id);
  if (!icon && !suffix) return <input ref={ref} className={className} {...fp} {...p} />;
  return (
    <span className={`inputwrap ${icon ? "has-icon" : ""} ${suffix ? "has-suffix" : ""} ${className}`}>
      {icon && <span className="inputicon" aria-hidden="true">{icon}</span>}
      <input ref={ref} {...fp} {...p} />
      {suffix && <span className="inputsuffix">{suffix}</span>}
    </span>
  );
});

/** Search box with a magnifier and a clear button. */
export function SearchInput({ value, onChange, placeholder = "Search", label = "Search", className = "", onKeyDown, inputRef }: { value: string; onChange: (v: string) => void; placeholder?: string; label?: string; className?: string; onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void; inputRef?: React.Ref<HTMLInputElement> }) {
  return (
    <span className={`inputwrap has-icon search ${className}`}>
      <span className="inputicon" aria-hidden="true"><Search size={15} /></span>
      <input ref={inputRef} type="search" aria-label={label} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape" && value) { e.preventDefault(); onChange(""); return; } onKeyDown?.(e); }} />
      {value && <button type="button" className="inputclear" aria-label="Clear search" onClick={() => onChange("")}><X size={13} /></button>}
    </span>
  );
}

/** Money / number input with a currency prefix. Value is a string so the field can be empty. */
export function MoneyInput({ value, onChange, currency = "$", ...p }: Omit<InputProps, "onChange" | "value"> & { value: string | number | null | undefined; onChange: (v: string) => void; currency?: string }) {
  return <Input type="number" step="0.01" inputMode="decimal" icon={<span className="cur">{currency}</span>} value={value ?? ""} onChange={(e) => onChange(e.target.value)} {...p} />;
}

/** Textarea that grows with its content (up to maxRows). */
export function Textarea({ autoGrow = true, maxRows = 24, id, onChange, ...p }: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { autoGrow?: boolean; maxRows?: number }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const fp = useFieldProps(id);
  const fit = useCallback(() => {
    const el = ref.current;
    if (!el || !autoGrow) return;
    const lh = parseFloat(getComputedStyle(el).lineHeight) || 20;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight + 2, lh * maxRows + 18) + "px";
  }, [autoGrow, maxRows]);
  useEffect(fit, [p.value, fit]);
  return <textarea ref={ref} {...fp} {...p} onChange={(e) => { onChange?.(e); fit(); }} />;
}

/** Native select (keyboard, mobile pickers and forms all work), styled with a chevron. */
export function Select({ options, placeholder, id, children, ...p }: React.SelectHTMLAttributes<HTMLSelectElement> & {
  options?: { value: string | number; label: string; disabled?: boolean }[]; placeholder?: string;
}) {
  const fp = useFieldProps(id);
  return (
    <select {...fp} {...p}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options?.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
      {children}
    </select>
  );
}

export function Checkbox({ label, hint, className = "", ...p }: React.InputHTMLAttributes<HTMLInputElement> & { label: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <label className={`checkbox ${p.disabled ? "is-disabled" : ""} ${className}`}>
      <input type="checkbox" {...p} />
      <span className="checkbox-text">{label}{hint && <span className="hint">{hint}</span>}</span>
    </label>
  );
}

/** On/off switch for settings that apply immediately. */
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: React.ReactNode; disabled?: boolean }) {
  return (
    <label className={`switch ${disabled ? "is-disabled" : ""}`}>
      <button type="button" role="switch" aria-checked={checked} disabled={disabled} className={`switch-track ${checked ? "on" : ""}`} onClick={() => onChange(!checked)}><span className="switch-thumb" /></button>
      <span>{label}</span>
    </label>
  );
}

/** Segmented control: a small set of mutually exclusive options shown side by side. */
export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; label: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => <button key={o.value} type="button" role="radio" aria-checked={value === o.value} className={`seg ${value === o.value ? "on" : ""}`} onClick={() => onChange(o.value)}>{o.label}</button>)}
    </div>
  );
}

/* ------------------------------------------------------------------ Date picker */

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MON3 = MONTHS.map((m) => m.slice(0, 3).toLowerCase());
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromIso = (s?: string | null) => {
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

type DateProps = {
  value?: string | null; defaultValue?: string; onChange?: (v: string) => void;
  name?: string; id?: string; required?: boolean; disabled?: boolean; min?: string; max?: string; placeholder?: string; "aria-label"?: string; className?: string;
};
/** Date field: type a date in any common format or pick it from a calendar. Value is ISO (YYYY-MM-DD) or "". */
export function DateInput({ value: controlled, defaultValue = "", onChange, name, id, required, disabled, min, max, placeholder = "Pick or type a date", className = "", ...rest }: DateProps) {
  const [inner, setInner] = useState(defaultValue);
  const value = controlled !== undefined ? controlled || "" : inner;
  const [text, setText] = useState(displayDate(value));
  const [open, setOpen] = useState(false);
  const [bad, setBad] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const fp = useFieldProps(id);
  useEffect(() => { setText(displayDate(value)); setBad(false); }, [value]);
  const commit = (v: string) => { if (controlled === undefined) setInner(v); onChange?.(v); setText(displayDate(v)); setBad(false); };
  const onBlurText = () => {
    if (!text.trim()) { if (value) commit(""); return; }
    const v = parseDate(text);
    if (v && (!min || v >= min) && (!max || v <= max)) { if (v !== value) commit(v); else setText(displayDate(v)); }
    else setBad(true);
  };
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  return (
    <span ref={wrap} className={`dateinput ${bad ? "is-bad" : ""} ${className}`}>
      <input ref={inputRef} {...fp} aria-invalid={bad || fp["aria-invalid"]} aria-label={rest["aria-label"]} type="text" inputMode="text" autoComplete="off"
        value={text} placeholder={placeholder} required={required} disabled={disabled}
        onChange={(e) => { setText(e.target.value); setBad(false); }} onBlur={onBlurText}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); onBlurText(); }
          if (e.key === "ArrowDown" && e.altKey) { e.preventDefault(); setOpen(true); }
        }} />
      {name && <input type="hidden" name={name} value={value} />}
      <button type="button" className="dateinput-btn" disabled={disabled} aria-label={open ? "Close calendar" : "Open calendar"} aria-expanded={open} onClick={() => setOpen(!open)}><Calendar size={15} /></button>
      {bad && <span className="dateinput-bad" role="alert">Not a valid date{min || max ? " in range" : ""}. Try 3 Mar 2025.</span>}
      {open && <CalendarPopover value={value} min={min} max={max} onPick={(v) => { commit(v); setOpen(false); inputRef.current?.focus(); }} onClose={() => { setOpen(false); inputRef.current?.focus(); }} />}
    </span>
  );
}

function CalendarPopover({ value, min, max, onPick, onClose }: { value: string; min?: string; max?: string; onPick: (v: string) => void; onClose: () => void }) {
  const sel = fromIso(value);
  const [focus, setFocus] = useState<Date>(() => sel || new Date());
  const grid = useRef<HTMLDivElement>(null);
  const today = iso(new Date());
  const y = focus.getFullYear(), mo = focus.getMonth();
  const days = useMemo(() => {
    const first = new Date(y, mo, 1);
    const start = new Date(y, mo, 1 - ((first.getDay() + 6) % 7)); // weeks start on Monday
    return Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  }, [y, mo]);
  useEffect(() => { grid.current?.querySelector<HTMLButtonElement>(`[data-d="${iso(focus)}"]`)?.focus(); }, [focus]);
  const move = (n: number, unit: "d" | "m" | "y" = "d") => setFocus((f) => unit === "d" ? new Date(f.getFullYear(), f.getMonth(), f.getDate() + n)
    : unit === "m" ? new Date(f.getFullYear(), f.getMonth() + n, Math.min(f.getDate(), new Date(f.getFullYear(), f.getMonth() + n + 1, 0).getDate()))
    : new Date(f.getFullYear() + n, f.getMonth(), f.getDate()));
  const out = (d: Date) => (min && iso(d) < min) || (max && iso(d) > max);
  const years = Array.from({ length: 31 }, (_, i) => new Date().getFullYear() - 20 + i);
  if (!years.includes(y)) years.push(y), years.sort();
  return (
    <div className="calendar" role="dialog" aria-label="Choose a date" onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
      <div className="cal-head">
        <button type="button" className="iconbtn sm" aria-label="Previous month" onClick={() => move(-1, "m")}><ChevronLeft size={16} /></button>
        <div className="cal-title">
          <select aria-label="Month" value={mo} onChange={(e) => setFocus(new Date(y, +e.target.value, 1))}>{MONTHS.map((m, i) => <option key={m} value={i}>{m}</option>)}</select>
          <select aria-label="Year" value={y} onChange={(e) => setFocus(new Date(+e.target.value, mo, 1))}>{years.map((yy) => <option key={yy}>{yy}</option>)}</select>
        </div>
        <button type="button" className="iconbtn sm" aria-label="Next month" onClick={() => move(1, "m")}><ChevronRight size={16} /></button>
      </div>
      <div className="cal-grid" role="grid" ref={grid}
        onKeyDown={(e) => {
          const k = e.key;
          const map: Record<string, () => void> = {
            ArrowLeft: () => move(-1), ArrowRight: () => move(1), ArrowUp: () => move(-7), ArrowDown: () => move(7),
            PageUp: () => move(-1, e.shiftKey ? "y" : "m"), PageDown: () => move(1, e.shiftKey ? "y" : "m"),
            Home: () => move(-((focus.getDay() + 6) % 7)), End: () => move(6 - ((focus.getDay() + 6) % 7)),
          };
          if (map[k]) { e.preventDefault(); map[k](); }
        }}>
        {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((d) => <span key={d} className="cal-dow" role="columnheader">{d}</span>)}
        {days.map((d) => {
          const k = iso(d), other = d.getMonth() !== mo, isSel = k === value;
          return (
            <button type="button" key={k} data-d={k} role="gridcell" aria-selected={isSel} disabled={!!out(d)} tabIndex={k === iso(focus) ? 0 : -1}
              className={`cal-day ${other ? "other" : ""} ${isSel ? "sel" : ""} ${k === today ? "today" : ""}`}
              onClick={() => onPick(k)}>{d.getDate()}</button>
          );
        })}
      </div>
      <div className="cal-foot">
        <button type="button" className="link small" disabled={!!out(new Date())} onClick={() => onPick(today)}>Today</button>
        {value && <button type="button" className="link small" onClick={() => onPick("")}>Clear</button>}
      </div>
    </div>
  );
}

/** From–to date pair that keeps the end on or after the start. */
export function DateRange({ from, to, onChange, labels = ["From", "To"] }: { from: string; to: string; onChange: (from: string, to: string) => void; labels?: [string, string] }) {
  return (
    <span className="daterange">
      <DateInput aria-label={labels[0]} placeholder={labels[0]} value={from} max={to || undefined} onChange={(v) => onChange(v, to)} />
      <span className="daterange-sep" aria-hidden="true">–</span>
      <DateInput aria-label={labels[1]} placeholder={labels[1]} value={to} min={from || undefined} onChange={(v) => onChange(from, v)} />
    </span>
  );
}

/* ------------------------------------------------------------------ Data table */

export type Column<T> = {
  key: string; header: React.ReactNode; render: (row: T) => React.ReactNode;
  sort?: (row: T) => string | number | null | undefined; align?: "left" | "right" | "center"; width?: string; className?: string;
};
/** Table with sortable headers, loading skeleton, empty state and optional row click. */
export function DataTable<T>({ columns, rows, rowKey, onRowClick, loading, empty, defaultSort, caption, footer, rowClassName, compact }: {
  columns: Column<T>[]; rows: T[] | null | undefined; rowKey: (row: T) => string | number; onRowClick?: (row: T) => void;
  loading?: boolean; empty?: React.ReactNode; defaultSort?: { key: string; dir: "asc" | "desc" }; caption?: string; footer?: React.ReactNode; rowClassName?: (row: T) => string; compact?: boolean;
}) {
  const [sort, setSort] = useState(defaultSort ?? null);
  const sorted = useMemo(() => {
    if (!rows || !sort) return rows;
    const col = columns.find((c) => c.key === sort.key);
    if (!col?.sort) return rows;
    const v = (r: T) => col.sort!(r);
    return [...rows].sort((a, b) => {
      const x = v(a), y = v(b);
      if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1;
      const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: "base" });
      return sort.dir === "asc" ? c : -c;
    });
  }, [rows, sort, columns]);
  const toggle = (k: string) => setSort((s) => (s?.key === k ? (s.dir === "asc" ? { key: k, dir: "desc" } : null) : { key: k, dir: "asc" }));
  const showSkeleton = loading || rows == null;
  return (
    <div className="tablewrap">
      <table className={`tbl datatable ${compact ? "compact" : ""}`}>
        {caption && <caption className="sr">{caption}</caption>}
        <thead>
          <tr>{columns.map((c) => {
            const active = sort?.key === c.key;
            return (
              <th key={c.key} style={{ width: c.width, textAlign: c.align }} className={c.className} aria-sort={active ? (sort!.dir === "asc" ? "ascending" : "descending") : undefined}>
                {c.sort ? (
                  <button type="button" className={`sortbtn ${active ? "on" : ""} ${c.align === "right" ? "right" : ""}`} onClick={() => toggle(c.key)}>
                    {c.header}{active ? (sort!.dir === "asc" ? <ChevronUp size={13} /> : <ChevronDown size={13} />) : <ChevronsUpDown size={13} className="sorthint" />}
                  </button>
                ) : c.header}
              </th>
            );
          })}</tr>
        </thead>
        <tbody>
          {showSkeleton && Array.from({ length: 3 }, (_, i) => (
            <tr key={`sk${i}`} className="skeleton-row" aria-hidden="true">{columns.map((c) => <td key={c.key}><span className="skeleton" /></td>)}</tr>
          ))}
          {!showSkeleton && sorted!.map((r) => (
            <tr key={rowKey(r)} className={`${onRowClick ? "clickrow" : ""} ${rowClassName?.(r) ?? ""}`}
              onClick={onRowClick ? (e) => { if (!(e.target as HTMLElement).closest("a,button,input,select,label")) onRowClick(r); } : undefined}>
              {columns.map((c) => <td key={c.key} style={{ textAlign: c.align }} className={c.className}>{c.render(r)}</td>)}
            </tr>
          ))}
          {!showSkeleton && sorted!.length === 0 && <tr className="emptyrow"><td colSpan={columns.length}>{empty ?? "Nothing to show."}</td></tr>}
        </tbody>
        {footer && !showSkeleton && sorted!.length > 0 && <tfoot>{footer}</tfoot>}
      </table>
    </div>
  );
}

/* ------------------------------------------------------------------ Status, layout bits */

export function Badge({ tone = "neutral", children, dot = true }: { tone?: "neutral" | "ok" | "info" | "warn" | "bad"; children: React.ReactNode; dot?: boolean }) {
  return <span className={`badge tone-${tone} ${dot ? "" : "nodot"}`}>{children}</span>;
}
export function EmptyState({ title, children, action, icon }: { title: string; children?: React.ReactNode; action?: React.ReactNode; icon?: React.ReactNode }) {
  return (
    <div className="emptystate">
      {icon && <div className="emptystate-icon" aria-hidden="true">{icon}</div>}
      <div className="emptystate-title">{title}</div>
      {children && <div className="emptystate-body">{children}</div>}
      {action && <div className="emptystate-action">{action}</div>}
    </div>
  );
}
export function Tabs<T extends string>({ value, onChange, tabs, label }: { value: T; onChange: (v: T) => void; tabs: { value: T; label: React.ReactNode }[]; label: string }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const i = tabs.findIndex((t) => t.value === value);
  return (
    <div className="tabs" role="tablist" aria-label={label}
      onKeyDown={(e) => {
        const n = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (!n) return;
        e.preventDefault();
        const j = (i + n + tabs.length) % tabs.length;
        onChange(tabs[j].value); refs.current[j]?.focus();
      }}>
      {tabs.map((t, k) => (
        <button key={t.value} ref={(el) => { refs.current[k] = el; }} type="button" role="tab" aria-selected={t.value === value} tabIndex={t.value === value ? 0 : -1}
          className={t.value === value ? "tab on" : "tab"} onClick={() => onChange(t.value)}>{t.label}</button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ Dialogs (replace window.confirm / prompt) */

type DialogReq = {
  title: string; body?: React.ReactNode; confirmLabel?: string; cancelLabel?: string; tone?: "primary" | "danger";
  input?: { label: string; type?: string; minLength?: number; hint?: string; initial?: string };
  resolve: (v: any) => void;
};
const DialogCtx = createContext<(r: Omit<DialogReq, "resolve">) => Promise<any>>(() => Promise.resolve(false));
/** Ask the user to confirm: `if (await confirm({ title, body })) …` */
export const useConfirm = () => {
  const open = useContext(DialogCtx);
  return (o: Omit<DialogReq, "resolve" | "input">) => open(o) as Promise<boolean>;
};
/** Ask for one value (e.g. a password): resolves to the text, or null when cancelled. */
export const usePrompt = () => {
  const open = useContext(DialogCtx);
  return (o: Omit<DialogReq, "resolve">) => open(o) as Promise<string | null>;
};
export function DialogProvider({ children }: { children: React.ReactNode }) {
  const [req, setReq] = useState<DialogReq | null>(null);
  const open = useCallback((r: Omit<DialogReq, "resolve">) => new Promise<any>((resolve) => setReq({ ...r, resolve })), []);
  return (
    <DialogCtx.Provider value={open}>
      {children}
      {req && <Dialog req={req} done={(v) => { req.resolve(v); setReq(null); }} />}
    </DialogCtx.Provider>
  );
}
function Dialog({ req, done }: { req: DialogReq; done: (v: any) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [val, setVal] = useState(req.input?.initial ?? "");
  const back = useRef<Element | null>(document.activeElement);
  useEffect(() => {
    ref.current?.showModal();
    const prev = back.current as HTMLElement | null;
    return () => prev?.focus?.();
  }, []);
  const cancel = () => done(req.input ? null : false);
  const tooShort = !!req.input?.minLength && val.length < req.input.minLength;
  return (
    <dialog ref={ref} className="dialog" aria-labelledby="dlg-title" onCancel={(e) => { e.preventDefault(); cancel(); }}
      onClick={(e) => { if (e.target === ref.current) cancel(); }}>
      <form method="dialog" onSubmit={(e) => { e.preventDefault(); if (!tooShort) done(req.input ? val : true); }}>
        <h2 id="dlg-title" className="dialog-title">{req.title}</h2>
        {req.body && <div className="dialog-body">{req.body}</div>}
        {req.input && (
          <Field label={req.input.label} hint={req.input.hint}>
            <Input type={req.input.type || "text"} autoFocus value={val} minLength={req.input.minLength} onChange={(e) => setVal(e.target.value)} autoComplete="off" />
          </Field>
        )}
        <div className="dialog-actions">
          <Button type="button" variant="secondary" onClick={cancel} autoFocus={!req.input}>{req.cancelLabel || "Cancel"}</Button>
          <Button type="submit" variant={req.tone === "danger" ? "danger" : "primary"} disabled={tooShort}>{req.confirmLabel || "Confirm"}</Button>
        </div>
      </form>
    </dialog>
  );
}

/* ------------------------------------------------------------------ Toasts (short confirmations) */

type Toast = { id: number; text: React.ReactNode; tone: "ok" | "bad" };
const ToastCtx = createContext<(text: React.ReactNode, tone?: "ok" | "bad") => void>(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [list, setList] = useState<Toast[]>([]);
  const push = useCallback((text: React.ReactNode, tone: "ok" | "bad" = "ok") => {
    const id = Date.now() + Math.random();
    setList((l) => [...l.slice(-2), { id, text, tone }]);
    setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), tone === "bad" ? 7000 : 4000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {list.map((t) => (
          <div key={t.id} className={`toast ${t.tone}`}>
            <span>{t.text}</span>
            <button type="button" className="iconbtn sm" aria-label="Dismiss" onClick={() => setList((l) => l.filter((x) => x.id !== t.id))}><X size={13} /></button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/* ------------------------------------------------------------------ Modal (short forms) */

/**
 * Modal for short tasks (a handful of fields). Long forms get their own page instead.
 * Pass onSubmit to make the body a form: Enter submits, the footer holds the buttons.
 * Esc, the close button and a click on the backdrop call onClose unless `busy`.
 */
export function Modal({ title, description, onClose, onSubmit, footer, children, size = "md", busy }: {
  title: React.ReactNode; description?: React.ReactNode; onClose: () => void; onSubmit?: (e: React.FormEvent<HTMLFormElement>) => void;
  footer?: React.ReactNode; children: React.ReactNode; size?: "sm" | "md" | "lg"; busy?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    ref.current?.showModal();
    // Put the cursor in the first field, not on the close button.
    ref.current?.querySelector<HTMLElement>(".modal-body input:not([type=hidden]):not([disabled]), .modal-body select, .modal-body textarea")?.focus();
    return () => back?.focus?.();
  }, []);
  const close = () => { if (!busy) onClose(); };
  const inner = (
    <>
      <div className="modal-head">
        <div>
          <h2 id={titleId} className="dialog-title">{title}</h2>
          {description && <p className="modal-desc">{description}</p>}
        </div>
        <button type="button" className="iconbtn" aria-label="Close" onClick={close}><X size={16} /></button>
      </div>
      <div className="modal-body">{children}</div>
      {footer && <div className="modal-foot">{footer}</div>}
    </>
  );
  return (
    <dialog ref={ref} className={`dialog modal modal-${size}`} aria-labelledby={titleId}
      onCancel={(e) => { e.preventDefault(); close(); }}
      onMouseDown={(e) => { if (e.target === ref.current) close(); }}>
      {onSubmit ? <form onSubmit={(e) => { e.preventDefault(); onSubmit(e); }}>{inner}</form> : inner}
    </dialog>
  );
}

/* ------------------------------------------------------------------ Help: explains a term in place */

/** Small (?) that explains a term on hover, focus or tap. */
export function Help({ children, label = "What does this mean?" }: { children: React.ReactNode; label?: string }) {
  const id = useId();
  return (
    <span className="help" tabIndex={0} role="button" aria-label={label} aria-describedby={id}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}>
      ?
      <span className="help-tip" role="tooltip" id={id}>{children}</span>
    </span>
  );
}

/* ------------------------------------------------------------------ Identity: icon tiles and avatars */

export type Tone = "ink" | "brand" | "blue" | "violet" | "green" | "orange" | "teal" | "rose" | "slate";
/** Rounded coloured square holding an icon: gives each area of the app a recognisable colour. */
export const IconTile = ({ tone = "slate", children, size = "md" }: { tone?: Tone; children: React.ReactNode; size?: "sm" | "md" | "lg" }) => (
  <span className={`itile t-${tone} itile-${size}`} aria-hidden="true">{children}</span>
);

const AV_TONES: Tone[] = ["blue", "violet", "green", "orange", "teal", "rose"];
const toneFor = (s: string) => AV_TONES[[...s].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % AV_TONES.length];
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
/** Coloured initials; the colour is stable for a name. */
export const Avatar = ({ name, size = 28, title }: { name: string; size?: number; title?: string }) => (
  <span className={`av t-${toneFor(name)}`} style={{ width: size, height: size, fontSize: size * 0.38 }} title={title ?? name} aria-hidden="true">{initials(name)}</span>
);
export const AvatarStack = ({ names, max = 5 }: { names: string[]; max?: number }) => (
  <span className="avstack" aria-label={names.join(", ")}>
    {names.slice(0, max).map((n) => <Avatar key={n} name={n} size={28} />)}
    {names.length > max && <span className="av more">+{names.length - max}</span>}
  </span>
);

/* ------------------------------------------------------------------ loading skeletons */
// Grey placeholders shaped like the content that is coming, so the page does not jump when it arrives.
// Screen readers hear one "Loading" instead of the shapes.

/** One placeholder bar. */
export const Bone = ({ w = "70%", h = ".8rem", className = "" }: { w?: string; h?: string; className?: string }) =>
  <span className={`skeleton ${className}`} style={{ width: w, height: h }} />;

/** A few lines of text, the last one shorter. */
export function SkeletonLines({ lines = 3, label = "Loading" }: { lines?: number; label?: string }) {
  return <div className="sk-lines" role="status" aria-busy="true"><span className="sr-only">{label}</span>
    {Array.from({ length: lines }, (_, i) => <Bone key={i} w={i === lines - 1 ? "45%" : i % 2 ? "85%" : "95%"} />)}</div>;
}

/** Table body rows for a table whose header is already on screen. */
export function SkeletonRows({ cols, rows = 4 }: { cols: number; rows?: number }) {
  return <>{Array.from({ length: rows }, (_, i) => (
    <tr key={i} className="skeleton-row" aria-hidden="true">{Array.from({ length: cols }, (_, j) => <td key={j}><Bone w={j === 0 ? "80%" : j % 2 ? "45%" : "60%"} /></td>)}</tr>
  ))}<tr className="sr-only"><td role="status">Loading</td></tr></>;
}

/** Cards in a grid, such as evidence or scenarios. */
export function SkeletonCards({ count = 4, className = "sk-cards" }: { count?: number; className?: string }) {
  return <div className={className} role="status" aria-busy="true"><span className="sr-only">Loading</span>
    {Array.from({ length: count }, (_, i) => <div key={i} className="card sk-card" aria-hidden="true"><Bone w="35%" /><Bone w="95%" /><Bone w="80%" /><Bone w="55%" /></div>)}</div>;
}

/** A whole page while its data loads: the header, then a table, cards, a two-pane document or a detail form. */
export function PageSkeleton({ kind = "table" }: { kind?: "table" | "cards" | "doc" | "detail" }) {
  const head = <div className="pagetitle" aria-hidden="true"><div className="pt-main"><span className="skeleton sk-tile" /><div className="sk-head"><Bone w="14rem" h="1.4rem" /><Bone w="26rem" /></div></div><Bone w="8rem" h="2.25rem" className="sk-btn" /></div>;
  return (
    <div className={kind === "doc" ? "docview sk-page" : "pad sk-page"} role="status" aria-busy="true">
      <span className="sr-only">Loading</span>
      {kind === "doc" ? <>
        <div className="docpane" aria-hidden="true">{head}<div className="card sk-body">{Array.from({ length: 12 }, (_, i) => <Bone key={i} w={["96%", "88%", "92%", "60%"][i % 4]} />)}</div></div>
        <aside className="sk-side" aria-hidden="true"><SkeletonCards count={3} className="sk-stack" /></aside>
      </> : <>
        {head}
        {kind === "table" && <div className="card sk-table" aria-hidden="true">{Array.from({ length: 6 }, (_, i) => <div key={i} className="sk-trow"><Bone w="40%" /><Bone w="18%" /><Bone w="12%" /></div>)}</div>}
        {kind === "cards" && <SkeletonCards count={6} />}
        {kind === "detail" && <div className="sk-detail" aria-hidden="true"><div className="row gap">{[1, 2, 3, 4].map((i) => <Bone key={i} w="7rem" h="1.9rem" />)}</div>
          <div className="card sk-body"><Bone w="30%" h="1rem" /><Bone w="95%" /><Bone w="90%" /><Bone w="70%" /></div>
          <div className="card sk-body"><Bone w="25%" h="1rem" /><Bone w="92%" /><Bone w="55%" /></div></div>}
      </>}
    </div>
  );
}

/* ------------------------------------------------------------------ menu: the ⋯ button for secondary actions */

export type MenuItem = { label: React.ReactNode; onSelect?: () => void; href?: string; icon?: React.ReactNode; danger?: boolean; disabled?: boolean } | "sep";
/**
 * A "More actions" button with a small menu: arrow keys move, Escape closes and returns focus to the button,
 * a click outside closes. Links (href) open in a new tab, for files such as the original document.
 */
export function Menu({ items, label = "More actions" }: { items: MenuItem[]; label?: string }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null), btn = useRef<HTMLButtonElement>(null), list = useRef<HTMLDivElement>(null);
  const entries = () => [...(list.current?.querySelectorAll<HTMLElement>("[role=menuitem]:not([aria-disabled=true])") ?? [])];
  useEffect(() => {
    if (!open) return;
    entries()[0]?.focus();
    const off = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", off);
    return () => document.removeEventListener("pointerdown", off);
  }, [open]);
  const close = (refocus = true) => { setOpen(false); if (refocus) btn.current?.focus(); };
  const onKey = (e: React.KeyboardEvent) => {
    const all = entries(), i = all.indexOf(document.activeElement as HTMLElement);
    const go = (j: number) => { e.preventDefault(); all[(j + all.length) % all.length]?.focus(); };
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(all.length - 1);
    else if (e.key === "Escape") { e.preventDefault(); close(); }
    else if (e.key === "Tab") close(false);
  };
  return (
    <span className="menuwrap" ref={wrap}>
      <button ref={btn} type="button" className="secondary menubtn" aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label} onClick={() => setOpen(!open)}><Dots size={18} /></button>
      {open && (
        <div className="menu" role="menu" aria-label={label} ref={list} onKeyDown={onKey}>
          {items.map((it, i) => it === "sep" ? <div key={i} className="menu-sep" role="separator" /> : it.href
            ? <a key={i} role="menuitem" className="menu-item" href={it.href} target="_blank" rel="noreferrer" onClick={() => close(false)}>{it.icon}{it.label}</a>
            : <button key={i} type="button" role="menuitem" className={`ghost menu-item ${it.danger ? "menu-bad" : ""}`} aria-disabled={it.disabled || undefined}
                onClick={() => { if (it.disabled) return; close(); it.onSelect?.(); }}>{it.icon}{it.label}</button>)}
        </div>
      )}
    </span>
  );
}
