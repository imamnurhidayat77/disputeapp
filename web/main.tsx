import React, { useCallback, useContext, useEffect, useState } from "react";
import { Briefcase, Home, Mail, FileText, Scale, Clipboard, Coins, Lightbulb, Highlighter, Chart, PenLine, Package, Users, Sidebar, LogOut, Eye, Grid } from "./icons";
import { SignIn, Setup, Account, Users as UsersPage } from "./pages/account";
import { useLoad, MeCtx, CaseCtx, type Me } from "./shared";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Routes, Route, NavLink, Link, Outlet, useParams, useLocation } from "react-router-dom";
import { api, LIBS } from "./api";
import "./styles.css";
import { CaseList, CaseHome, Members } from "./pages/cases";
import { Library, DocumentView } from "./pages/library";
import { EvidenceRegister } from "./pages/evidence";
import { Strategy, NotePage } from "./pages/strategy";
import { Financial, ReportView, ScenarioPage } from "./pages/financial";
import { Claims, ClaimBuilder } from "./pages/claims";
import { Packs } from "./pages/packs";
import { Gallery } from "./pages/gallery";
import { DialogProvider, ToastProvider } from "./ui";

const PAGE: Record<string, string> = {
  library: "Library", documents: "Document", evidence: "Evidence register", strategy: "Strategy & Ideas", scenarios: "Financial scenarios",
  reports: "Financial scenarios", claims: "Claims", packs: "Dispute pack", members: "Access & permissions",
};
const LIB_ICON: Record<string, React.ComponentType<any>> = { correspondence: Mail, contracts: FileText, legal: Scale, reports: Clipboard, financial: Coins };

function Shell() {
  const [s, setS] = useState<{ setupNeeded: boolean; me: Me | null } | null>(null);
  const refresh = useCallback(async () => {
    const st = await api("/auth/state");
    setS({ setupNeeded: st.setupNeeded, me: st.user ? await api<Me>("/me") : null });
  }, []);
  useEffect(() => {
    refresh().catch(() => setS({ setupNeeded: false, me: null }));
    const out = () => setS((x) => (x ? { ...x, me: null } : x));
    window.addEventListener("signed-out", out);
    return () => window.removeEventListener("signed-out", out);
  }, [refresh]);
  if (!s) return <div className="pad muted">Loading…</div>;
  if (s.setupNeeded) return <Setup onDone={refresh} />;
  if (!s.me) return <SignIn onDone={refresh} />;
  return <MeCtx.Provider value={s.me}><Outlet /></MeCtx.Provider>;
}

async function signOut() {
  await api("/auth/logout", { method: "POST" }).catch(() => {});
  location.assign("/");
}

/** App frame: light sidebar, breadcrumb top bar, content column. */
function Frame({ nav, crumbs, title, note, children }: { nav?: React.ReactNode; crumbs: React.ReactNode[]; title: string; note?: React.ReactNode; children: React.ReactNode }) {
  const me = useContext(MeCtx)!;
  const [open, setOpen] = useState(() => localStorage.getItem("sidebar") !== "closed");
  useEffect(() => { document.title = `${title} · Dispute Platform`; }, [title]);
  useEffect(() => { localStorage.setItem("sidebar", open ? "open" : "closed"); }, [open]);
  // Small screens: the sidebar is an overlay that closes after each navigation.
  const [mobileNav, setMobileNav] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setMobileNav(false), [pathname]);
  const toggle = () => (window.matchMedia("(max-width: 800px)").matches ? setMobileNav(!mobileNav) : setOpen(!open));
  return (
    <div className={`app ${open ? "" : "collapsed"} ${mobileNav ? "navopen" : ""}`}>
      {mobileNav && <div className="scrim" onClick={() => setMobileNav(false)} aria-hidden="true" />}
      <aside className="side" aria-label="Main navigation">
        <Link to="/" className="brand"><span className="mark" aria-hidden="true">DP</span>Dispute Platform</Link>
        <div className="navhead">Platform</div>
        <NavLink to="/" end><Briefcase />Cases</NavLink>
        {me.user.is_admin ? <NavLink to="/admin/users"><Users />Users</NavLink> : null}
        {me.user.is_admin ? <NavLink to="/ui"><Grid />UI components</NavLink> : null}
        {nav}
        <div className="sidefoot">
          <span className={`aistate ${me.ai.enabled ? "ok" : "warn"}`} title={me.ai.enabled ? "" : "Set ANTHROPIC_API_KEY to draft with Claude"}>
            <span className="dot" aria-hidden="true" />{me.ai.enabled ? `AI drafting: ${me.ai.model}` : "AI drafting: offline template"}
          </span>
          <div className="user">
            <NavLink to="/account" className="userlink" title="Your account">
              <span className="avatar" aria-hidden="true">{me.user.name.charAt(0)}</span>
              <span className="who"><span className="nm">{me.user.name}</span><span className="em">{me.user.email}</span></span>
            </NavLink>
            <button className="iconbtn" onClick={signOut} aria-label="Sign out" title="Sign out"><LogOut /></button>
          </div>
        </div>
      </aside>
      <div className="content">
        <header className="topbar">
          <button className="iconbtn" onClick={toggle} aria-label="Toggle navigation"><Sidebar /></button>
          <span className="sep" aria-hidden="true" />
          <ol className="crumbs">
            <li><Link to="/">Dispute Platform</Link></li>
            {crumbs.map((c, i) => <li key={i} aria-current={i === crumbs.length - 1 ? "page" : undefined}>{c}</li>)}
          </ol>
          {note && <span className="topnote">{note}</span>}
        </header>
        <main className="main">{children}</main>
      </div>
    </div>
  );
}

function HomeLayout() {
  const { pathname } = useLocation();
  const crumb = pathname.startsWith("/account") ? "Your account" : pathname.startsWith("/admin/users") ? "Users" : pathname.startsWith("/ui") ? "UI components" : "Cases";
  return <Frame crumbs={[crumb]} title={crumb}><Outlet /></Frame>;
}

function CaseLayout() {
  const { cid } = useParams();
  const { pathname } = useLocation();
  const [kase, reload, err] = useLoad<any>(() => api(`/cases/${cid}`), [cid]);
  if (err) return <Frame crumbs={["Case"]} title="Case"><div className="pad"><div className="error">{err}</div><Link to="/">Back to your cases</Link></div></Frame>;
  if (!kase) return <Frame crumbs={["Case"]} title="Case"><div className="pad muted">Loading…</div></Frame>;
  const n = (k: string) => (kase.counts[k] ? <span className="count">{kase.counts[k]}</span> : null);
  const seg = pathname.split("/")[3];
  const lib = seg === "library" ? pathname.split("/")[4] : null;
  const caseLink = <Link to={`/cases/${cid}`}>{kase.title}</Link>;
  const sub = pathname.split("/")[4];
  const formPage = (seg === "strategy" || seg === "scenarios") && sub ? (sub === "new" ? (seg === "strategy" ? "New note" : "New scenario") : "Edit") : null;
  const crumbs = !seg ? [kase.title] : formPage ? [caseLink, <Link to={`/cases/${cid}/${seg}`}>{PAGE[seg]}</Link>, formPage] : [caseLink, lib ? LIBS[lib] : PAGE[seg] || seg];
  const nav = (
    <>
      <div className="case-title">
        <NavLink to={`/cases/${cid}`} end><Home />Case overview</NavLink>
        <div className="muted small casemeta">{[kase.reference, `you: ${kase.role}`].filter(Boolean).join(" · ")}</div>
      </div>
      <div className="navhead">Libraries</div>
      {["correspondence", "contracts", "legal", "reports", "financial"].map((l) => {
        const Ic = LIB_ICON[l];
        return <NavLink key={l} to={`/cases/${cid}/library/${l}`}><Ic />{LIBS[l]} {n(l)}</NavLink>;
      })}
      <NavLink to={`/cases/${cid}/strategy`}><Lightbulb />Strategy &amp; Ideas {n("strategy")}</NavLink>
      <div className="navhead">Work</div>
      <NavLink to={`/cases/${cid}/evidence`}><Highlighter />Evidence register <span className="count">{kase.stats.evidence}</span></NavLink>
      <NavLink to={`/cases/${cid}/scenarios`}><Chart />Financial scenarios <span className="count">{kase.stats.reports}</span></NavLink>
      <NavLink to={`/cases/${cid}/claims`}><PenLine />Claims <span className="count">{kase.stats.claims}</span></NavLink>
      <NavLink to={`/cases/${cid}/packs`}><Package />Dispute pack <span className="count">{kase.stats.packs}</span></NavLink>
      <div className="navhead">Case</div>
      <NavLink to={`/cases/${cid}/members`}><Users />Access &amp; permissions</NavLink>
    </>
  );
  return (
    <CaseCtx.Provider value={{ kase, reload }}>
      <Frame nav={nav} crumbs={crumbs} title={`${seg ? (lib ? LIBS[lib] : PAGE[seg] || seg) + " · " : ""}${kase.title}`}
        note={kase.role === "viewer" ? <><Eye size={14} />Read-only access</> : undefined}><Outlet /></Frame>
    </CaseCtx.Provider>
  );
}

createRoot(document.getElementById("root")!).render(
  <BrowserRouter>
    <ToastProvider><DialogProvider>
    <Routes>
      <Route element={<Shell />}>
        <Route element={<HomeLayout />}>
          <Route index element={<CaseList />} />
          <Route path="account" element={<Account />} />
          <Route path="admin/users" element={<UsersPage />} />
          <Route path="ui" element={<Gallery />} />
        </Route>
        <Route path="cases/:cid" element={<CaseLayout />}>
          <Route index element={<CaseHome />} />
          <Route path="library/:lib" element={<Library />} />
          <Route path="documents/:id" element={<DocumentView />} />
          <Route path="evidence" element={<EvidenceRegister />} />
          <Route path="strategy" element={<Strategy />} />
          <Route path="strategy/new" element={<NotePage />} />
          <Route path="strategy/:noteId/edit" element={<NotePage />} />
          <Route path="scenarios" element={<Financial />} />
          <Route path="scenarios/new" element={<ScenarioPage />} />
          <Route path="scenarios/:scenarioId/edit" element={<ScenarioPage />} />
          <Route path="reports/:id" element={<ReportView />} />
          <Route path="claims" element={<Claims />} />
          <Route path="claims/:id" element={<ClaimBuilder />} />
          <Route path="packs" element={<Packs />} />
          <Route path="members" element={<Members />} />
        </Route>
      </Route>
    </Routes>
    </DialogProvider></ToastProvider>
  </BrowserRouter>,
);
