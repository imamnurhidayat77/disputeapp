import { areaTile } from "../areas";
import { usePrompt, Modal, Field, Input, Checkbox, Button } from "../ui";
import { Plus } from "../icons";
import React, { useContext, useState } from "react";
import { api } from "../api";
import { useLoad, MeCtx, PageHead } from "../shared";

/** Shared submit helper: runs fn, shows its error, tracks busy state. */
function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const submit = (fn: () => Promise<void>) => async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr("");
    try { await fn(); } catch (x: any) { setErr(x.message); } finally { setBusy(false); }
  };
  return { busy, err, setErr, submit };
}

function AuthCard({ title, lead, children }: { title: string; lead: string; children: React.ReactNode }) {
  return (
    <div className="auth split">
      <aside className="auth-art" aria-hidden="true">
        <div className="brand"><span className="mark">DP</span>Dispute Platform</div>
        <div>
          <h2>Every claim, backed by the evidence behind it.</h2>
          <p>Collect correspondence and contracts, mark the passages that matter, calculate the amounts and issue a final document your team can stand behind.</p>
          <ul className="auth-points">
            <li><span>1</span>Every passage links back to its source page</li>
            <li><span>2</span>Amounts recalculate when the ledger changes</li>
            <li><span>3</span>Approvals and pack versions are recorded</li>
          </ul>
        </div>
        <p className="small">Private workspace · access by invitation</p>
      </aside>
      <div className="auth-form">
        <div className="authcard">
          <div className="brand"><span className="mark" aria-hidden="true">DP</span>Dispute Platform</div>
          <h1>{title}</h1>
          <p className="muted">{lead}</p>
          {children}
        </div>
      </div>
    </div>
  );
}

export function SignIn({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const { busy, err, submit } = useSubmit();
  return (
    <AuthCard title="Sign in" lead="Use the email and password your administrator gave you.">
      <form onSubmit={submit(async () => { await api("/auth/login", { body: { email, password } }); onDone(); })}>
        {err && <div className="error" role="alert">{err}</div>}
        <label className="block">Email<input type="email" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label className="block">Password<input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        <button className="wide" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>
      <p className="muted small">Forgot your password? Ask an administrator to reset it.</p>
    </AuthCard>
  );
}

export function Setup({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState({ name: "", email: "", password: "", confirm: "" });
  const { busy, err, setErr, submit } = useSubmit();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <AuthCard title="Set up your workspace" lead="Create the administrator account. You can add the rest of your team after this.">
      <form onSubmit={submit(async () => {
        if (f.password !== f.confirm) { setErr("The two passwords do not match."); return; }
        await api("/auth/setup", { body: f }); onDone();
      })}>
        {err && <div className="error" role="alert">{err}</div>}
        <label className="block">Full name<input required autoFocus autoComplete="name" value={f.name} onChange={set("name")} /></label>
        <label className="block">Work email<input type="email" required autoComplete="username" value={f.email} onChange={set("email")} /></label>
        <label className="block">Password<input type="password" required minLength={10} autoComplete="new-password" value={f.password} onChange={set("password")} /></label>
        <div className="hint">At least 10 characters.</div>
        <label className="block">Confirm password<input type="password" required autoComplete="new-password" value={f.confirm} onChange={set("confirm")} /></label>
        <button className="wide" disabled={busy}>{busy ? "Creating…" : "Create administrator account"}</button>
      </form>
    </AuthCard>
  );
}

export function Account() {
  const me = useContext(MeCtx)!;
  const [f, setF] = useState({ current: "", password: "", confirm: "" });
  const [done, setDone] = useState(false);
  const { busy, err, setErr, submit } = useSubmit();
  return (
    <div className="pad">
      <PageHead title="Your account" lead={<>{me.user.name} · {me.user.email}{me.user.is_admin ? " · administrator" : ""}</>} />
      <form className="card formcard" onSubmit={submit(async () => {
        if (f.password !== f.confirm) { setErr("The two new passwords do not match."); return; }
        await api("/auth/password", { body: { current: f.current, password: f.password } });
        setF({ current: "", password: "", confirm: "" }); setDone(true);
      })}>
        <div className="h3">Change password</div>
        <p className="muted small">Changing your password signs you out on every other device.</p>
        {err && <div className="error" role="alert">{err}</div>}
        {done && <div className="okmsg" role="status">Password changed.</div>}
<div className="grid3">
        <label className="block">Current password<input type="password" required autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></label>
        <label className="block">New password<input type="password" required minLength={10} autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></label>
        <label className="block">Confirm new password<input type="password" required autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></label>
        </div>
        <div className="mt"><button disabled={busy}>{busy ? "Saving…" : "Change password"}</button></div>
      </form>
    </div>
  );
}

export function Users() {
  const prompt = usePrompt();
  const me = useContext(MeCtx)!;
  const [users, reload] = useLoad<any[]>(() => api("/users"), []);
  const [f, setF] = useState({ name: "", email: "", password: "", is_admin: false });
  const [msg, setMsg] = useState("");
  const [adding, setAdding] = useState(false);
  const { busy, err, setErr, submit } = useSubmit();
  const add = useSubmit();
  if (!me.user.is_admin) return <div className="pad"><div className="error">Only an administrator can manage users.</div></div>;
  const patch = async (u: any, body: any, note: string) => {
    try { await api(`/users/${u.id}`, { method: "PATCH", body }); setMsg(note); setErr(""); reload(); } catch (x: any) { setErr(x.message); }
  };
  const reset = async (u: any) => {
    const pw = await prompt({ title: `Reset password for ${u.name}`, body: "Share the new password with them privately; they should change it after signing in. Their other sessions are signed out.", input: { label: "New temporary password", type: "text", minLength: 10, hint: "At least 10 characters." }, confirmLabel: "Reset password" });
    if (pw) patch(u, { password: pw }, `Password reset for ${u.name}. Their other sessions were signed out.`);
  };
  return (
    <div className="pad">
      <PageHead icon={areaTile("members")} title="Users" lead="Everyone who can sign in to this workspace. Access to each case is granted separately by that case's owners.">
        <Button icon={<Plus size={15} />} onClick={() => { setAdding(true); add.setErr(""); }}>Add user</Button>
      </PageHead>
      {err && <div className="error" role="alert">{err}</div>}
      {msg && <div className="okmsg" role="status">{msg}</div>}
      <table className="tbl">
        <thead><tr><th>Name</th><th>Email</th><th>Access</th><th>Last sign-in</th><th /></tr></thead>
        <tbody>
          {users?.map((u) => (
            <tr key={u.id} className={u.disabled ? "dim" : ""}>
              <td>{u.name}{u.id === me.user.id && <span className="muted small"> (you)</span>}</td>
              <td className="muted">{u.email}</td>
              <td>
                {u.disabled ? <span className="badge">Disabled</span> : !u.can_sign_in ? <span className="badge in_review">No password yet</span>
                  : u.is_admin ? <span className="badge approved">Administrator</span> : <span className="badge">Member</span>}
              </td>
              <td className="muted small nowrap">{u.last_login_at ? new Date(u.last_login_at.replace(" ", "T") + "Z").toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "Never"}</td>
              <td className="rowactions">
                <button className="link" onClick={() => reset(u)}>{u.can_sign_in ? "Reset password" : "Set password"}</button>
                {u.id !== me.user.id && <>
                  <button className="link" onClick={() => patch(u, { is_admin: !u.is_admin }, u.is_admin ? `${u.name} is no longer an administrator.` : `${u.name} is now an administrator.`)}>{u.is_admin ? "Remove admin" : "Make admin"}</button>
                  <button className={`link ${u.disabled ? "" : "danger"}`} onClick={() => patch(u, { disabled: !u.disabled }, u.disabled ? `${u.name} can sign in again.` : `${u.name} was disabled and signed out.`)}>{u.disabled ? "Enable" : "Disable"}</button>
                </>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {adding && (
        <Modal title="Add a user" description="They sign in with this email and the temporary password, then change it under Your account." busy={add.busy}
          onClose={() => { setAdding(false); setF({ name: "", email: "", password: "", is_admin: false }); }}
          onSubmit={add.submit(async () => {
            await api("/users", { body: f });
            setMsg(`${f.name} was added. Share the temporary password with them privately.`);
            setF({ name: "", email: "", password: "", is_admin: false }); setAdding(false); reload();
          })}
          footer={<><Button type="button" variant="secondary" onClick={() => setAdding(false)} disabled={add.busy}>Cancel</Button><Button loading={add.busy}>{add.busy ? "Adding…" : "Add user"}</Button></>}>
          {add.err && <div className="error" role="alert">{add.err}</div>}
          <Field label="Full name" required><Input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Email" required><Input type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label="Temporary password" required hint="At least 10 characters. Share it with them privately."><Input type="text" required minLength={10} autoComplete="off" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
          <div className="mt"><Checkbox label="Administrator" hint="Can add users and reset passwords." checked={f.is_admin} onChange={(e) => setF({ ...f, is_admin: e.target.checked })} /></div>
        </Modal>
      )}
    </div>
  );
}
