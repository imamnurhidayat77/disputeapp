import React, { useContext } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, money } from "../api";
import { areaTile } from "../areas";
import { useLoad, MeCtx, PageHead, ErrorBox, useAction } from "../shared";
import { ACTION, when } from "./cases";
import { EmptyState, SkeletonCards } from "../ui";
import { TodoList } from "../todo";
import { Briefcase, Check, Plus, Sparkle } from "../icons";

/** Home: what needs attention across all your cases, and what happened recently. */
export function HomePage() {
  const me = useContext(MeCtx)!;
  const nav = useNavigate();
  const { busy, err: sampleErr, run } = useAction();
  // A ready-made case with a contract, an email and a ledger, to try every step without real files.
  const trySample = () => run(async () => { const r = await api("/sample-case", { method: "POST" }); nav(`/cases/${r.id}`); });
  const [d, , err] = useLoad<any>(() => api("/home"), []);
  const hour = new Date().getHours();
  const hello = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const byCase = new Map<number, { title: string; items: any[] }>();
  for (const t of d?.todo || []) {
    if (!byCase.has(t.case_id)) byCase.set(t.case_id, { title: t.case_title, items: [] });
    byCase.get(t.case_id)!.items.push(t);
  }
  return (
    <div className="pad">
      <PageHead icon={areaTile("home")} title={`${hello}, ${me.user.name.split(" ")[0]}`} lead="What needs your attention across your cases, and what happened recently.">
        <button className="secondary" disabled={!!busy} onClick={trySample}><Sparkle size={15} />{busy ? "Creating…" : "Try a sample case"}</button>
        <Link className="btn secondary" to="/cases"><Briefcase size={15} />All cases</Link>
      </PageHead>
      <ErrorBox msg={err || sampleErr || ""} />
      {!d && !err && <SkeletonCards count={4} />}
      {d && d.cases === 0 && (
        <EmptyState icon={<Briefcase size={20} />} title="You are not on any case yet"
          action={<><Link className="btn" to="/cases?new=1"><Plus size={15} />New case</Link><button className="secondary" disabled={!!busy} onClick={trySample}><Sparkle size={15} />Try a sample case</button></>}>
          Create a case to start collecting documents, or try a sample case with a contract, an email and a ledger already in it.
        </EmptyState>
      )}
      {d && d.cases > 0 && (
        <div className="casecards">
          {d.cards.map((k: any) => (
            <Link key={k.id} to={`/cases/${k.id}`} className="casecard">
              <div className="cc-head">{areaTile("cases")}<div style={{ minWidth: 0 }}><div className="cc-title">{k.title}</div><div className="cc-meta">{k.reference || "No reference"}{k.last_activity ? ` · active ${when(k.last_activity)}` : ""}</div></div></div>
              <div className="cc-nums">
                <span><b>{k.documents}</b>documents</span><span><b>{k.approved}/{k.claims}</b>claims approved</span><span><b>{k.total ? money(k.total).replace(/\.\d\d$/, "") : "–"}</b>claimed</span>
              </div>
              <span className="cc-meter" aria-hidden="true"><span style={{ width: `${k.claims ? (k.approved / k.claims) * 100 : 0}%` }} /></span>
            </Link>
          ))}
        </div>
      )}
      {d && d.cases > 0 && (
        <div className="homegrid">
          <section>
            <div className="sectionhead"><div className="h3 nomb">To do</div>{d.todo.length > 0 && <span className="muted small">{d.todo.length} {d.todo.length === 1 ? "item" : "items"}</span>}</div>
            {!d.todo.length && <div className="card alldone"><Check size={18} /> Nothing waiting. Every claim is approved and the latest pack is issued.</div>}
            {[...byCase.entries()].map(([cid, g]) => (
              <div key={cid} className="card todo">
                <Link to={`/cases/${cid}`} className="todo-case">{g.title}</Link>
                <TodoList items={g.items} />
              </div>
            ))}
          </section>
          <section>
            <div className="sectionhead"><div className="h3 nomb">Recent activity</div></div>
            <div className="card">
              {!d.activity.length ? <div className="muted small">Nothing yet.</div> : (
                <ul className="activity">
                  {d.activity.map((a: any) => (
                    <li key={a.id} className="act2">
                      <span><b>{a.name || "Someone"}</b> {ACTION[a.action] || a.action.replace(".", " ")}</span>
                      <span className="muted small"><Link to={`/cases/${a.case_id}`} className="act-case">{a.case_title}</Link> · {when(a.at)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
