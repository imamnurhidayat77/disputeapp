import { useConfirm, SearchInput, DataTable, Modal, Button, Field, Input, Textarea, Select } from "../ui";
import React, { useContext, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useLoad, useCase, MeCtx, canWrite, PageHead } from "../shared";
import { Plus, Pencil, Check } from "../icons";

export const ACTION: Record<string, string> = {
  "case.create": "created the case", "case.update": "edited case details", "member.set": "changed case access", "document.import": "imported a document",
  "document.update": "updated a document", "evidence.create": "extracted evidence", "report.run": "ran a financial scenario", "ai.summarise": "summarised a claim",
  "ai.draft": "drafted a claim", "claim.approve": "approved a claim", "pack.issue": "issued a dispute pack", "note.create": "added a strategy note", "note.delete": "deleted a strategy note",
  "scenario.create": "created a financial scenario", "claim.create": "created a claim",
};
export const when = (s: string | null) => (s ? new Date(s.replace(" ", "T") + "Z").toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const ROLE_HINT: Record<string, string> = {
  editor: "Can import, review, extract evidence and draft claims.", viewer: "Can read everything but change nothing.", owner: "Full access, including managing who is on the case.",
};
const blankCase = { title: "", reference: "", claimant: "", respondent: "", description: "", outcome_sought: "" };

/** Title, reference, parties, description and outcome: used for both new and edited cases. */
function CaseFields({ f, set }: { f: typeof blankCase; set: (f: typeof blankCase) => void }) {
  const on = (k: keyof typeof blankCase) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => set({ ...f, [k]: e.target.value });
  return (
    <>
      <Field label="Case title" required><Input required value={f.title} onChange={on("title")} placeholder="e.g. Totara Civil Ltd v Rimu Bay Developments Ltd" /></Field>
      <div className="grid2">
        <Field label="Claimant" optional><Input value={f.claimant} onChange={on("claimant")} /></Field>
        <Field label="Respondent" optional><Input value={f.respondent} onChange={on("respondent")} /></Field>
      </div>
      <Field label="Reference" optional hint="Your file number or the tribunal's reference."><Input value={f.reference} onChange={on("reference")} /></Field>
      <Field label="What the dispute is about" optional><Textarea rows={2} value={f.description} onChange={on("description")} /></Field>
      <Field label="Outcome sought" optional><Textarea rows={2} value={f.outcome_sought} onChange={on("outcome_sought")} /></Field>
    </>
  );
}
const toBody = (f: typeof blankCase) => ({
  title: f.title, reference: f.reference || null, description: f.description || null, outcome_sought: f.outcome_sought || null,
  parties: [f.claimant && { name: f.claimant, role: "Claimant" }, f.respondent && { name: f.respondent, role: "Respondent" }].filter(Boolean),
});

export function CaseList() {
  const [cases, , loadErr] = useLoad<any[]>(() => api("/cases"), []);
  const [params, setParams] = useSearchParams();
  const [creating, setCreatingRaw] = useState(params.get("new") === "1");
  const setCreating = (v: boolean) => { setCreatingRaw(v); if (!v && params.get("new")) setParams({}, { replace: true }); };
  useEffect(() => { if (params.get("new") === "1") setCreatingRaw(true); }, [params]);
  const [f, setF] = useState(blankCase);
  const [q, setQ] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();
  const shown = cases?.filter((c) => !q || `${c.title} ${c.reference} ${c.parties.map((p: any) => p.name).join(" ")}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="pad">
      <div className="pagetitle">
        <div><h1>All cases</h1><p className="muted">Each dispute has its own libraries, evidence, claims and access list. You see the cases you are a member of.</p></div>
        {!creating && <button onClick={() => setCreating(true)}><Plus size={15} />New case</button>}
      </div>
      {creating && (
        <Modal title="New case" description="You become the owner and can add your team afterwards." busy={busy}
          onClose={() => { setCreating(false); setF(blankCase); setErr(""); }}
          onSubmit={async () => {
            setBusy(true); setErr("");
            try { const r = await api("/cases", { body: toBody(f) }); nav(`/cases/${r.id}`); } catch (x: any) { setErr(x.message); setBusy(false); }
          }}
          footer={<><Button type="button" variant="secondary" disabled={busy} onClick={() => { setCreating(false); setF(blankCase); }}>Cancel</Button><Button loading={busy}>{busy ? "Creating…" : "Create case"}</Button></>}>
          {err && <div className="error" role="alert">{err}</div>}
          <CaseFields f={f} set={setF} />
        </Modal>
      )}
      {loadErr && <div className="error">{loadErr}</div>}
      {!cases && !loadErr && <div className="muted">Loading cases…</div>}
      {cases && cases.length > 0 && (
        <>
          <div className="toolbar"><SearchInput placeholder="Search by title, reference or party" value={q} onChange={setQ} label="Search cases" /></div>
          <DataTable rows={shown} rowKey={(c: any) => c.id} onRowClick={(c: any) => nav(`/cases/${c.id}`)} caption="Cases"
            defaultSort={{ key: "activity", dir: "desc" }} empty={<>No case matches "{q}".</>}
            columns={[
              { key: "title", header: "Case", sort: (c: any) => c.title, render: (c: any) => <><Link to={`/cases/${c.id}`} className="strong">{c.title}</Link><div className="muted small">{c.reference || "No reference"}</div></> },
              { key: "parties", header: "Parties", className: "small", render: (c: any) => c.parties.map((p: any) => p.name).join(" v ") || <span className="muted">Not set</span> },
              { key: "docs", header: "Documents", align: "right", sort: (c: any) => c.documents, render: (c: any) => c.documents },
              { key: "claims", header: "Claims", align: "right", sort: (c: any) => c.claims, render: (c: any) => c.claims },
              { key: "role", header: "Your role", sort: (c: any) => c.role, render: (c: any) => <span className="badge nodot">{c.role[0].toUpperCase() + c.role.slice(1)}</span> },
              { key: "activity", header: "Last activity", className: "muted small nowrap", sort: (c: any) => c.last_activity || c.created_at, render: (c: any) => when(c.last_activity || c.created_at) },
            ]} />
        </>
      )}
      {cases && !cases.length && !creating && (
        <div className="empty">You are not a member of any case yet. Create one with <b>New case</b>, or ask a case owner to add you.</div>
      )}
    </div>
  );
}

/** The workflow as a checklist that ticks itself from the case data, with one "next step" button. */
function CaseSteps({ kase }: { kase: any }) {
  const st = kase.stats, cid = kase.id;
  const docs = Object.entries(kase.counts).filter(([k]) => k !== "strategy").reduce((n, [, v]) => n + Number(v), 0);
  const firstLib = (["correspondence", "contracts", "legal", "reports", "financial"].find((l) => kase.counts[l])) || "correspondence";
  const steps = [
    { done: docs > 0, title: "Import documents", body: "Add emails, contracts, legal material, reports and the financial ledger to the libraries.", to: `library/${firstLib}`, cta: "Import documents" },
    { done: st.claims > 0, title: "List the claims", body: "Create one claim for each thing you are asking for, e.g. unpaid amounts or an extension of time.", to: "claims", cta: "Create a claim" },
    { done: st.evidence > 0, title: "Mark the evidence", body: "Open a document and select the passage that proves a point, then link it to a claim.", to: `library/${firstLib}`, cta: "Open the documents" },
    { done: st.fin_claims === 0 || st.reports > 0, optional: st.fin_claims === 0, title: "Calculate the amounts", body: st.transactions ? "Set up a financial scenario on the ledger and run it to get a citable figure." : "Import the ledger (CSV) into the Financial library, then run a financial scenario.", to: st.transactions ? "scenarios" : "library/financial", cta: st.transactions ? "Set up a scenario" : "Import the ledger" },
    { done: st.claims > 0 && st.approved === st.claims && !st.stale, title: st.stale ? "Recheck approved claims" : "Draft and approve each claim",
      body: st.stale ? `${st.stale} approved ${st.stale === 1 ? "claim relies" : "claims rely"} on evidence, notes or reports that changed since approval. Review and approve again.` : "Write each claim yourself or with AI, check it, then approve it.",
      to: "claims", cta: "Go to claims", sub: st.stale ? "" : st.claims ? `${st.approved} of ${st.claims} approved` : "" },
    { done: st.packs > 0 && !st.pack_outdated, title: "Issue the dispute pack", body: st.packs ? "Claims changed since the last pack. Issue a new version." : "Generate the Word and PDF pack from the approved claims.", to: "packs", cta: "Issue the pack" },
  ];
  const next = steps.findIndex((s) => !s.done);
  const doneN = steps.filter((s) => s.done).length;
  const [open, setOpen] = useState(next !== -1);
  return (
    <section className="card steps">
      <div className="steps-head">
        <div>
          <div className="h3 nomb">{next === -1 ? "All steps complete" : `Next step: ${steps[next].title}`}</div>
          <div className="muted small">{doneN} of {steps.length} steps done{next !== -1 ? ` · ${steps[next].body}` : ". The latest dispute pack includes every approved claim."}</div>
        </div>
        <div className="row gap">
          {next !== -1 && canWrite(kase.role) && <Link className="btn" to={`/cases/${cid}/${steps[next].to}`}>{steps[next].cta}</Link>}
          <button type="button" className="secondary sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide steps" : "Show steps"}</button>
        </div>
      </div>
      <div className="progress" aria-hidden="true"><span style={{ width: `${(doneN / steps.length) * 100}%` }} /></div>
      {open && (
        <ol className="steplist">
          {steps.map((s, i) => (
            <li key={i} className={s.done ? "done" : i === next ? "current" : ""}>
              <span className="stepdot">{s.done ? <Check size={13} /> : i + 1}</span>
              <div className="steptext">
                <Link to={`/cases/${cid}/${s.to}`} className="steptitle">{s.title}</Link>{s.optional && <span className="opt">not needed: no financial claims</span>}
                <div className="muted small">{s.sub || s.body}</div>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export function CaseHome() {
  const { kase, reload } = useCase();
  const [activity] = useLoad<any[]>(() => api(`/cases/${kase.id}/audit`), [kase.id]);
  const [editing, setEditing] = useState(false);
  const [f, setF] = useState(blankCase);
  const [err, setErr] = useState("");
  const docs = Object.entries(kase.counts).filter(([k]) => k !== "strategy").reduce((n, [, v]) => n + Number(v), 0);
  const stats = [
    ["Documents", docs, "In the five libraries", "library/correspondence"],
    ["Evidence items", kase.stats.evidence, "Extracted and referenced", "evidence"],
    ["Claims", kase.stats.claims, `${kase.stats.approved} approved`, "claims"],
    ["Financial reports", kase.stats.reports, "Saved scenario runs", "scenarios"],
    ["Dispute packs", kase.stats.packs, "Issued versions", "packs"],
  ] as const;
  // Name the claim an activity concerns, when the audit detail records one.
  const subject = (a: any) => {
    let d: any = null; try { d = JSON.parse(a.detail || "null"); } catch { /* plain text */ }
    const ref = d?.claim && kase.claims.find((c: any) => c.id === Number(d.claim))?.ref;
    return ref ? <> {ref}</> : d?.ref ? <> {d.ref}</> : null;
  };
  const party = (role: string) => kase.parties.find((p: any) => p.role.toLowerCase().startsWith(role))?.name || "";
  const startEdit = () => {
    setF({ title: kase.title, reference: kase.reference || "", claimant: party("claimant"), respondent: party("respondent"), description: kase.description || "", outcome_sought: kase.outcome_sought || "" });
    setErr(""); setEditing(true);
  };
  return (
    <div className="pad">
      <div className="pagetitle">
        <div><h1>{kase.title}</h1><p className="muted">{kase.reference || "No reference"} · you are {kase.role === "owner" ? "an owner" : `an ${kase.role}`}</p></div>
        {canWrite(kase.role) && <button className="secondary" onClick={startEdit}><Pencil size={14} />Edit details</button>}
      </div>
      <CaseSteps kase={kase} />
      <div className="stats">
        {stats.map(([label, n, sub, to]) => (
          <Link key={label} to={`/cases/${kase.id}/${to}`} className="stat">
            <span className="lbl">{label}</span><span className="val">{n}</span><span className="sub">{sub}</span>
          </Link>
        ))}
      </div>
      {editing && (
        <Modal title="Edit case details" onClose={() => setEditing(false)}
          onSubmit={async () => {
            try { await api(`/cases/${kase.id}`, { method: "PATCH", body: toBody(f) }); setEditing(false); reload(); } catch (x: any) { setErr(x.message); }
          }}
          footer={<><Button type="button" variant="secondary" onClick={() => setEditing(false)}>Cancel</Button><Button>Save details</Button></>}>
          {err && <div className="error" role="alert">{err}</div>}
          <CaseFields f={f} set={setF} />
        </Modal>
      )}
      {(
        <div className="grid2 top">
          <div className="card">
            <div className="h3">Case details</div>
            <dl className="dl">
              {kase.parties.map((p: any) => <React.Fragment key={p.name + p.role}><dt>{p.role}</dt><dd>{p.name}</dd></React.Fragment>)}
              <dt>About</dt><dd className="prewrap">{kase.description || <span className="muted">Not set</span>}</dd>
              <dt>Outcome sought</dt><dd className="prewrap">{kase.outcome_sought || <span className="muted">Not set</span>}</dd>
              <dt>Team</dt><dd>{kase.members.map((m: any) => m.name).join(", ")} · <Link to={`/cases/${kase.id}/members`}>manage access</Link></dd>
            </dl>
          </div>
          <div className="card">
            <div className="h3">Recent activity</div>
            {!activity ? <div className="muted small">Loading…</div> : activity.length === 0 ? <div className="muted small">Nothing yet. Import correspondence or a contract to start.</div> : (
              <ul className="activity">
                {activity.slice(0, 8).map((a) => (
                  <li key={a.id}><span><b>{a.name || "Someone"}</b> {ACTION[a.action] || a.action.replace(".", " ")}{subject(a)}</span><span className="muted small">{when(a.at)}</span></li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function Members() {
  const confirm = useConfirm();
  const { kase, reload } = useCase();
  const me = useContext(MeCtx)!;
  const [err, setErr] = useState("");
  const set = async (user_id: number, role: string | null) => {
    try { await api(`/cases/${kase.id}/members`, { method: "PUT", body: { user_id, role } }); setErr(""); reload(); } catch (e: any) { setErr(e.message); }
  };
  const [users] = useLoad<any[]>(() => api("/users"), []);
  const [pick, setPick] = useState({ user_id: "", role: "editor" });
  const [adding, setAdding] = useState(false);
  const others = (users || []).filter((u) => !u.disabled && !kase.members.some((m: any) => m.id === u.id));
  return (
    <div className="pad">
      <PageHead title="Access & permissions" lead="Owners manage who can see this case. Editors can import, review, extract evidence and draft claims. Viewers can read everything but change nothing.">
        {kase.role === "owner" && <Button icon={<Plus size={15} />} onClick={() => setAdding(true)}>Add person</Button>}
      </PageHead>
      {err && <div className="error">{err}</div>}
      <table className="tbl">
        <thead><tr><th>Member</th><th>Role</th><th /></tr></thead>
        <tbody>
          {kase.members.map((m: any) => (
            <tr key={m.id}>
              <td><span className="strong">{m.name}</span>{m.id === me.user.id && <span className="muted small"> (you)</span>}<div className="muted small">{m.email}</div></td>
              <td>
                <select aria-label={`Role for ${m.name}`} disabled={kase.role !== "owner"} value={m.role} onChange={(e) => set(m.id, e.target.value)}>
                  <option value="owner">Owner</option><option value="editor">Editor</option><option value="viewer">Viewer</option>
                </select>
              </td>
              <td className="rowactions">{kase.role === "owner" && m.id !== me.user.id && <button className="link danger" onClick={async () => { if (await confirm({ title: `Remove ${m.name} from this case?`, body: "They lose access to this case immediately. You can add them again later.", confirmLabel: "Remove", tone: "danger" })) set(m.id, null); }}>Remove</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {adding && (
        <Modal size="sm" title="Add someone to this case" onClose={() => setAdding(false)}
          onSubmit={async () => { if (pick.user_id) { await set(Number(pick.user_id), pick.role); setPick({ ...pick, user_id: "" }); setAdding(false); } }}
          footer={others.length ? <><Button type="button" variant="secondary" onClick={() => setAdding(false)}>Cancel</Button><Button>Add to case</Button></> : <Button type="button" variant="secondary" onClick={() => setAdding(false)}>Close</Button>}>
          {others.length === 0 ? <p className="muted small">Everyone in the workspace is already on this case.{me.user.is_admin ? <> Add new people under <Link to="/admin/users">Users</Link>.</> : " Ask an administrator to add new people."}</p> : <>
            <Field label="Person" required>
              <Select required placeholder="Choose a person…" value={pick.user_id} onChange={(e) => setPick({ ...pick, user_id: e.target.value })}
                options={others.map((u) => ({ value: u.id, label: `${u.name} (${u.email})` }))} />
            </Field>
            <Field label="Role" hint={ROLE_HINT[pick.role]}>
              <Select value={pick.role} onChange={(e) => setPick({ ...pick, role: e.target.value })}
                options={[{ value: "editor", label: "Editor" }, { value: "viewer", label: "Viewer" }, { value: "owner", label: "Owner" }]} />
            </Field>
          </>}
        </Modal>
      )}
    </div>
  );
}
