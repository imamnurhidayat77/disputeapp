import React, { useContext } from "react";
import { Link } from "react-router-dom";
import { api, label } from "../api";
import { useLoad, MeCtx, PageHead, ErrorBox } from "../shared";
import { ACTION, when } from "./cases";
import { EmptyState, Badge } from "../ui";
import { Briefcase, FileText, PenLine, Alert, Package, Check, Plus } from "../icons";

const ITEM: Record<string, { icon: React.ComponentType<any>; text: (t: any) => React.ReactNode; to: (t: any) => string; action: string }> = {
  review: { icon: FileText, text: (t) => <>{t.n} {t.n === 1 ? "document has" : "documents have"} not been reviewed yet</>, to: (t) => `/cases/${t.case_id}/${t.to}`, action: "Review" },
  claim: { icon: PenLine, text: (t) => <><b>{t.ref}</b> {t.title} is not approved yet <Badge tone={t.status === "in_review" ? "info" : "neutral"}>{label(t.status)}</Badge></>, to: (t) => `/cases/${t.case_id}/claims/${t.claim_id}`, action: "Open claim" },
  stale: { icon: Alert, text: (t) => <><b>{t.ref}</b> was approved, but {t.n === 1 ? "a source it relies on has" : `${t.n} sources it relies on have`} changed since</>, to: (t) => `/cases/${t.case_id}/claims/${t.claim_id}`, action: "Check changes" },
  pack: { icon: Package, text: (t) => (t.first ? <>Approved claims are ready: issue the first dispute pack</> : <>Claims were approved after the last dispute pack: issue a new version</>), to: (t) => `/cases/${t.case_id}/packs`, action: "Go to pack" },
};

/** Home: what needs attention across all your cases, and what happened recently. */
export function HomePage() {
  const me = useContext(MeCtx)!;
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
      <PageHead title={`${hello}, ${me.user.name.split(" ")[0]}`} lead="What needs your attention across your cases, and what happened recently.">
        <Link className="btn secondary" to="/cases"><Briefcase size={15} />All cases</Link>
      </PageHead>
      <ErrorBox msg={err || ""} />
      {!d && !err && <div className="muted">Loading…</div>}
      {d && d.cases === 0 && (
        <EmptyState icon={<Briefcase size={20} />} title="You are not on any case yet"
          action={<Link className="btn" to="/cases?new=1"><Plus size={15} />New case</Link>}>
          Create a case to start collecting documents, or ask a case owner to add you.
        </EmptyState>
      )}
      {d && d.cases > 0 && (
        <div className="homegrid">
          <section>
            <div className="sectionhead"><div className="h3 nomb">To do</div>{d.todo.length > 0 && <span className="muted small">{d.todo.length} {d.todo.length === 1 ? "item" : "items"}</span>}</div>
            {!d.todo.length && <div className="card alldone"><Check size={18} /> Nothing waiting. Every claim is approved and the latest pack is issued.</div>}
            {[...byCase.entries()].map(([cid, g]) => (
              <div key={cid} className="card todo">
                <Link to={`/cases/${cid}`} className="todo-case">{g.title}</Link>
                <ul>
                  {g.items.map((t, i) => {
                    const it = ITEM[t.kind]; const Ic = it.icon;
                    return (
                      <li key={i} className={`todo-${t.kind}`}>
                        <Ic size={16} />
                        <span className="todo-text">{it.text(t)}</span>
                        <Link className="btn secondary sm" to={it.to(t)}>{it.action}</Link>
                      </li>
                    );
                  })}
                </ul>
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
