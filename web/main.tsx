import React from "react";
import { useLoad, MeCtx, CaseCtx, type Me } from "./shared";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Routes, Route, NavLink, Link, Outlet, useParams } from "react-router-dom";
import { api, userId, LIBS } from "./api";
import "./styles.css";
import { CaseList, CaseHome, Members } from "./pages/cases";
import { Library, DocumentView } from "./pages/library";
import { EvidenceRegister } from "./pages/evidence";
import { Strategy } from "./pages/strategy";
import { Financial, ReportView } from "./pages/financial";
import { Claims, ClaimBuilder } from "./pages/claims";
import { Packs } from "./pages/packs";

function Shell() {
  const [me] = useLoad<Me>(() => api("/me"), []);
  if (!me) return <div className="pad">Loading…</div>;
  return (
    <MeCtx.Provider value={me}>
      <header className="top">
        <Link to="/" className="brand">Dispute Evidence &amp; Claim Platform</Link>
        <span className={`pill ${me.ai.enabled ? "ok" : "warn"}`} title="Drafting engine">{me.ai.enabled ? `AI: ${me.ai.model}` : "AI: offline template (set ANTHROPIC_API_KEY)"}</span>
        <label className="user">Acting as{" "}
          <select value={userId()} onChange={(e) => { localStorage.setItem("uid", e.target.value); location.reload(); }}>
            {me.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </label>
      </header>
      <Outlet />
    </MeCtx.Provider>
  );
}

function CaseLayout() {
  const { cid } = useParams();
  const [kase, reload, err] = useLoad<any>(() => api(`/cases/${cid}`), [cid]);
  if (err) return <div className="pad error">{err}</div>;
  if (!kase) return <div className="pad">Loading…</div>;
  const n = (k: string) => (kase.counts[k] ? <span className="count">{kase.counts[k]}</span> : null);
  return (
    <CaseCtx.Provider value={{ kase, reload }}>
      <div className="layout">
        <nav className="side">
          <div className="case-title"><Link to={`/cases/${cid}`}>{kase.title}</Link><div className="muted small">{kase.reference} · your role: {kase.role}</div></div>
          <div className="navhead">Libraries</div>
          {["correspondence", "contracts", "legal", "reports", "financial"].map((l) => (
            <NavLink key={l} to={`/cases/${cid}/library/${l}`}>{LIBS[l]} {n(l)}</NavLink>
          ))}
          <NavLink to={`/cases/${cid}/strategy`}>Strategy &amp; Ideas {n("strategy")}</NavLink>
          <div className="navhead">Work</div>
          <NavLink to={`/cases/${cid}/evidence`}>Evidence register <span className="count">{kase.stats.evidence}</span></NavLink>
          <NavLink to={`/cases/${cid}/scenarios`}>Financial scenarios <span className="count">{kase.stats.reports}</span></NavLink>
          <NavLink to={`/cases/${cid}/claims`}>Claim Builder <span className="count">{kase.stats.claims}</span></NavLink>
          <NavLink to={`/cases/${cid}/packs`}>Dispute pack <span className="count">{kase.stats.packs}</span></NavLink>
          <div className="navhead">Case</div>
          <NavLink to={`/cases/${cid}/members`}>Access &amp; permissions</NavLink>
        </nav>
        <main className="main"><Outlet /></main>
      </div>
    </CaseCtx.Provider>
  );
}

createRoot(document.getElementById("root")!).render(
  <BrowserRouter>
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<CaseList />} />
        <Route path="cases/:cid" element={<CaseLayout />}>
          <Route index element={<CaseHome />} />
          <Route path="library/:lib" element={<Library />} />
          <Route path="documents/:id" element={<DocumentView />} />
          <Route path="evidence" element={<EvidenceRegister />} />
          <Route path="strategy" element={<Strategy />} />
          <Route path="scenarios" element={<Financial />} />
          <Route path="reports/:id" element={<ReportView />} />
          <Route path="claims" element={<Claims />} />
          <Route path="claims/:id" element={<ClaimBuilder />} />
          <Route path="packs" element={<Packs />} />
          <Route path="members" element={<Members />} />
        </Route>
      </Route>
    </Routes>
  </BrowserRouter>,
);
