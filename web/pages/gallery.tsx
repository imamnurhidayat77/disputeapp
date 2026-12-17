import React, { useState } from "react";
import { PageHead } from "../shared";
import { money } from "../api";
import { Button, Field, Input, SearchInput, MoneyInput, Textarea, Select, Checkbox, Switch, Segmented, DateInput, DateRange, DataTable, Badge, EmptyState, Tabs, useConfirm, usePrompt, useToast, type Column } from "../ui";
import { Plus, Download, FileText, Upload } from "../icons";

type Row = { ref: string; title: string; date: string; amount: number; status: "approved" | "in_review" | "draft" };
const ROWS: Row[] = [
  { ref: "C-01", title: "Payment of amounts due under the Contract", date: "2025-09-30", amount: 374824.49, status: "approved" },
  { ref: "C-02", title: "Extension of time and delay costs", date: "2025-08-25", amount: 51450, status: "in_review" },
  { ref: "C-03", title: "Costs of the adjudication", date: "2025-10-12", amount: 12800, status: "draft" },
];
const TONE = { approved: "ok", in_review: "info", draft: "neutral" } as const;

/** Every UI component in one place: the reference for building new screens. */
export function Gallery() {
  const confirm = useConfirm();
  const prompt = usePrompt();
  const toast = useToast();
  const [q, setQ] = useState("");
  const [date, setDate] = useState("2025-03-03");
  const [range, setRange] = useState({ from: "2025-03-01", to: "2025-09-30" });
  const [amount, setAmount] = useState("48500");
  const [sw, setSw] = useState(true);
  const [seg, setSeg] = useState<"all" | "mine">("all");
  const [tab, setTab] = useState<"a" | "b" | "c">("a");
  const [loading, setLoading] = useState(false);
  const [email, setEmail] = useState("not-an-email");
  const cols: Column<Row>[] = [
    { key: "ref", header: "Ref", render: (r) => <b>{r.ref}</b>, sort: (r) => r.ref, width: "5rem" },
    { key: "title", header: "Claim", render: (r) => r.title, sort: (r) => r.title },
    { key: "date", header: "Date", render: (r) => new Date(r.date).toLocaleDateString("en-NZ", { day: "numeric", month: "short", year: "numeric" }), sort: (r) => r.date },
    { key: "amount", header: "Amount", render: (r) => money(r.amount), sort: (r) => r.amount, align: "right" },
    { key: "status", header: "Status", render: (r) => <Badge tone={TONE[r.status]}>{r.status.replace("_", " ")}</Badge>, sort: (r) => r.status },
  ];
  const shown = ROWS.filter((r) => !q || r.title.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="pad gallery">
      <PageHead title="UI components" lead="The building blocks every screen uses. Try them here: they are live." />

      <section className="card">
        <div className="h3">Buttons</div>
        <div className="gallery-row">
          <Button icon={<Plus size={15} />}>Primary</Button>
          <Button variant="secondary" icon={<Download size={15} />}>Secondary</Button>
          <Button variant="ghost">Ghost</Button>
          <Button variant="danger">Delete</Button>
          <Button loading>Saving…</Button>
          <Button disabled>Disabled</Button>
          <Button size="sm" variant="secondary">Small</Button>
          <button className="link">Text link</button>
        </div>
      </section>

      <section className="card">
        <div className="h3">Form fields</div>
        <div className="grid3">
          <Field label="Case title" required hint="Shown on the final document cover."><Input placeholder="e.g. Totara Civil Ltd v Rimu Bay" /></Field>
          <Field label="Email" error={/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? undefined : "Enter a valid email address."}><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          <Field label="Reference" optional><Input placeholder="RB2-2025-01" /></Field>
          <Field label="Amount sought"><MoneyInput value={amount} onChange={setAmount} /></Field>
          <Field label="Library"><Select placeholder="Choose a library…" options={[{ value: "correspondence", label: "Correspondence" }, { value: "contracts", label: "Contracts" }, { value: "legal", label: "Legal Framework" }]} /></Field>
          <Field label="Disabled"><Input disabled value="Read-only value" /></Field>
        </div>
        <Field label="Notes" hint="Grows as you type."><Textarea rows={3} placeholder="Write here…" /></Field>
      </section>

      <section className="card">
        <div className="h3">Dates</div>
        <p className="muted small nomt">Type a date in any common format (3/3/2025, 3 Mar 2025, 2025-03-03, today) or pick it from the calendar. Arrow keys move around the calendar, Page Up/Down change month, Esc closes.</p>
        <div className="grid3">
          <Field label="Document date" hint={date ? `Stored as ${date}` : "Empty"}><DateInput value={date} onChange={setDate} /></Field>
          <Field label="Period"><DateRange from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} /></Field>
          <Field label="Not after today"><DateInput max={new Date().toISOString().slice(0, 10)} /></Field>
        </div>
      </section>

      <section className="card">
        <div className="h3">Choices</div>
        <div className="gallery-row">
          <Checkbox label="Important only" defaultChecked />
          <Checkbox label="Whole dispute" hint="Applies to every claim." />
          <Checkbox label="Disabled" disabled />
        </div>
        <div className="gallery-row">
          <Switch checked={sw} onChange={setSw} label="Email me when a pack is issued" />
          <Segmented label="Show" value={seg} onChange={setSeg} options={[{ value: "all", label: "All cases" }, { value: "mine", label: "My cases" }]} />
        </div>
      </section>

      <section className="card">
        <div className="h3">Data table</div>
        <p className="muted small nomt">Click a column header to sort. Rows can open a record.</p>
        <div className="gallery-row">
          <SearchInput value={q} onChange={setQ} placeholder="Search claims" />
          <Button size="sm" variant="secondary" onClick={() => { setLoading(true); setTimeout(() => setLoading(false), 1500); }}>Show loading state</Button>
        </div>
        <div className="mt">
          <DataTable columns={cols} rows={shown} loading={loading} rowKey={(r) => r.ref} onRowClick={(r) => toast(`Open ${r.ref}`)}
            empty={<>No claim matches "{q}".</>}
            footer={<tr><td colSpan={3}>Total</td><td style={{ textAlign: "right" }}>{money(shown.reduce((n, r) => n + r.amount, 0))}</td><td /></tr>} />
        </div>
      </section>

      <section className="card">
        <div className="h3">Status and feedback</div>
        <div className="gallery-row">
          <Badge>Draft</Badge><Badge tone="info">In review</Badge><Badge tone="ok">Approved</Badge><Badge tone="warn">Provisional</Badge><Badge tone="bad">Overdue</Badge>
        </div>
        <div className="gallery-row">
          <Button variant="secondary" onClick={() => toast("Evidence EV-009 saved.")}>Show a toast</Button>
          <Button variant="secondary" onClick={() => toast("Could not import the file: it is larger than 50 MB.", "bad")}>Show an error toast</Button>
          <Button variant="secondary" onClick={async () => toast((await confirm({ title: "Approve C-01 as version 2?", body: "The text and the exact versions of its evidence, notes and reports will be recorded.", confirmLabel: "Approve" })) ? "Approved." : "Cancelled.")}>Confirm dialog</Button>
          <Button variant="secondary" onClick={async () => toast((await confirm({ title: "Delete this note?", body: "This cannot be undone.", confirmLabel: "Delete", tone: "danger" })) ? "Deleted." : "Kept.")}>Danger dialog</Button>
          <Button variant="secondary" onClick={async () => { const v = await prompt({ title: "Reset password", input: { label: "New temporary password", minLength: 10, hint: "At least 10 characters." }, confirmLabel: "Reset" }); toast(v ? "Password reset." : "Cancelled."); }}>Prompt dialog</Button>
        </div>
        <div className="error mt">Inline error: the file could not be read.</div>
        <div className="okmsg">Inline success: 3 documents imported.</div>
        <div className="notice">Notice: a newer version of this report exists.</div>
      </section>

      <section className="card">
        <div className="h3">Tabs</div>
        <Tabs label="Example" value={tab} onChange={setTab} tabs={[{ value: "a", label: "Claim" }, { value: "b", label: "AI drafting" }, { value: "c", label: "Approved versions (2)" }]} />
        <div className="muted small">Selected: {tab}. Left and right arrow keys move between tabs.</div>
      </section>

      <section className="card">
        <div className="h3">Empty state</div>
        <EmptyState icon={<FileText size={20} />} title="No documents in Contracts yet" action={<Button icon={<Upload size={15} />}>Import documents</Button>}>
          Import agreements, schedules and amendments as PDF or text.
        </EmptyState>
      </section>
    </div>
  );
}
