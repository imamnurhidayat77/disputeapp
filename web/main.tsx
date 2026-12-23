import React, { useCallback, useContext, useEffect, useState } from "react";
import { Briefcase, Home, Mail, FileText, Scale, Clipboard, Coins, Lightbulb, Highlighter, Chart, PenLine, Package, Users, Sidebar, LogOut, Eye, Inbox, Plus, ChevronsUpDown, ChevronDown, Upload } from "./icons";
import { SignIn, Setup, Account, Users as UsersPage } from "./pages/account";
import { useLoad, MeCtx, CaseCtx, claimTask, endClaimTask, canWrite, type Me } from "./shared";
import { AskAi } from "./assist";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, createRoutesFromElements, RouterProvider, Route, NavLink, Link, Outlet, Navigate, useNavigate, useParams, useLocation } from "react-router-dom";
import { api, LIBS } from "./api";
import "./styles.css";
import { CaseList, CaseHome, Members } from "./pages/cases";
import { Library, DocumentView, AddDocuments } from "./pages/library";
import { EvidenceRegister } from "./pages/evidence";
import { Strategy, NotePage } from "./pages/strategy";
import { Financial, ReportView, ScenarioPage } from "./pages/financial";
import { Claims, ClaimBuilder } from "./pages/claims";
import { Packs } from "./pages/packs";
import { TrashPage } from "./pages/trash";
import { Gallery } from "./pages/gallery";
import { HomePage } from "./pages/home";
import { DialogProvider, ToastProvider, Avatar, PageSkeleton } from "./ui";
import { areaIcon } from "./areas";

const PAGE: Record<string, string> = {
  library: "Library", documents: "Document", evidence: "Evidence register", strategy: "Strategy & Ideas", scenarios: "Financial scenarios",
  reports: "Financial scenarios", claims: "Claims", packs: "Dispute pack", members: "Access & permissions", trash: "Trash",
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
  if (!s) return <PageSkeleton />;
  if (s.setupNeeded) return <Setup onDone={refresh} />;
  if (!s.me) return <SignIn onDone={refresh} />;
  return <MeCtx.Provider value={s.me}><Outlet /></MeCtx.Provider>;
}

async function signOut() {
  await api("/auth/logout", { method: "POST" }).catch(() => {});
  location.assign("/");
}

const LAST_CASE = "lastCase";
const lastCase = () => Number(localStorage.getItem(LAST_CASE)) || 0;

const NAV_LIB: Record<string, string> = { correspondence: "Correspondence", contracts: "Contracts", legal: "Legal", reports: "Reports", financial: "Financial ledger" };

/** Sidebar navigation for one case, in the order the work is done. Counts show only when there is something. */
function CaseNav({ kase }: { kase: any }) {
  const cid = kase.id;
  const { pathname } = useLocation();
  const c = (v: number) => (v ? <span className="count">{v}</span> : null);
  const inDocs = new RegExp(`^/cases/${cid}/(library|documents)/`).test(pathname);
  const [docsOpen, setDocsOpen] = useState(() => localStorage.getItem("navDocs") !== "closed");
  useEffect(() => { if (inDocs) setDocsOpen(true); }, [inDocs]);
  const toggleDocs = () => { const o = !docsOpen; setDocsOpen(o); localStorage.setItem("navDocs", o ? "open" : "closed"); };
  const libs = ["correspondence", "contracts", "legal", "reports", "financial"];
  const total = libs.reduce((n, l) => n + (Number(kase.counts[l]) || 0), 0);
  return (
    <nav className="casenav" aria-label={`Case: ${kase.title}`}>
      <NavLink to={`/cases/${cid}`} end>{areaIcon("overview")}Overview</NavLink>
      <div className="navhead"><span className="stepno">1</span>Collect</div>
      <button type="button" className={`navgroup ${inDocs ? "has-active" : ""}`} aria-expanded={docsOpen} onClick={toggleDocs}>
        {areaIcon("contracts")}Documents{!docsOpen && c(total)}<ChevronDown size={14} className={`chev ${docsOpen ? "up" : ""}`} />
      </button>
      {docsOpen && (
        <div className="navsub">
          {libs.map((l) => <NavLink key={l} to={`/cases/${cid}/library/${l}`} title={LIBS[l]}>{areaIcon(l)}{NAV_LIB[l]}{c(Number(kase.counts[l]) || 0)}</NavLink>)}
        </div>
      )}
      <div className="navhead"><span className="stepno">2</span>Build</div>
      <NavLink to={`/cases/${cid}/evidence`}>{areaIcon("evidence")}Evidence{c(kase.stats.evidence)}</NavLink>
      <NavLink to={`/cases/${cid}/strategy`}>{areaIcon("strategy")}Strategy &amp; ideas{c(Number(kase.counts.strategy) || 0)}</NavLink>
      <NavLink to={`/cases/${cid}/scenarios`}>{areaIcon("scenarios")}Financial scenarios{c(kase.stats.reports)}</NavLink>
      <span className="navhint">Work out how much is owed</span>
      <div className="navhead"><span className="stepno">3</span>Claim</div>
      <NavLink to={`/cases/${cid}/claims`}>{areaIcon("claims")}Claims{c(kase.stats.claims)}</NavLink>
      <div className="navhead"><span className="stepno">4</span>Issue</div>
      <NavLink to={`/cases/${cid}/packs`}>{areaIcon("packs")}Dispute pack{c(kase.stats.packs)}</NavLink>
      <span className="navhint">The final document you send</span>
      <div className="navsep" />
      <NavLink to={`/cases/${cid}/members`}>{areaIcon("members")}Access</NavLink>
      <NavLink to={`/cases/${cid}/trash`}>{areaIcon("trash")}Trash</NavLink>
    </nav>
  );
}

/** Dropdown at the top of the sidebar: which case you are in, and a quick way to switch. */
function CaseSwitcher({ current, cases }: { current: any | null; cases: any[] | null }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const box = React.useRef<HTMLDivElement>(null);
  const nav = useNavigate();
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  const list = (cases || []).filter((c) => !q || `${c.title} ${c.reference || ""}`.toLowerCase().includes(q.toLowerCase()));
  const go = (to: string) => { setOpen(false); setQ(""); nav(to); };
  return (
    <div className="switcher" ref={box} onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}>
      <button type="button" className="switcher-btn" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="switcher-label">Case</span>
        <span className="switcher-name">{current ? current.title : cases && cases.length ? "Choose a case" : "No case yet"}</span>
        <ChevronsUpDown size={15} />
      </button>
      {open && (
        <div className="switcher-menu" role="listbox" aria-label="Switch case">
          {(cases?.length || 0) > 6 && <input className="switcher-search" autoFocus placeholder="Find a case" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a case" />}
          <div className="switcher-list">
            {list.map((c) => (
              <button type="button" role="option" aria-selected={current?.id === c.id} key={c.id} className={current?.id === c.id ? "ghost on" : "ghost"} onClick={() => go(`/cases/${c.id}`)}>
                <span className="sw-title">{c.title}</span><span className="sw-meta">{[c.reference, c.role].filter(Boolean).join(" · ")}</span>
              </button>
            ))}
            {cases && !list.length && <div className="muted small sw-empty">{q ? "No case matches." : "You are not on any case yet."}</div>}
          </div>
          <div className="switcher-foot">
            <button type="button" className="ghost" onClick={() => go("/cases")}><Briefcase size={15} />All cases</button>
            <button type="button" className="ghost" onClick={() => go("/cases?new=1")}><Plus size={15} />New case</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** App frame: sidebar (home, case switcher, case steps, workspace), breadcrumb top bar, content column. */
function Frame({ kase, crumbs, title, note, children }: { kase?: any; crumbs: React.ReactNode[]; title: string; note?: React.ReactNode; children: React.ReactNode }) {
  const me = useContext(MeCtx)!;
  const [open, setOpen] = useState(() => localStorage.getItem("sidebar") !== "closed");
  useEffect(() => { document.title = `${title} · Dispute Platform`; }, [title]);
  useEffect(() => { localStorage.setItem("sidebar", open ? "open" : "closed"); }, [open]);
  // Small screens: the sidebar is an overlay that closes after each navigation.
  const [mobileNav, setMobileNav] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setMobileNav(false), [pathname]);
  const toggle = () => (window.matchMedia("(max-width: 800px)").matches ? setMobileNav(!mobileNav) : setOpen(!open));
  const [cases] = useLoad<any[]>(() => api("/cases"), [kase?.id, kase?.title]);
  // Outside a case, keep showing the last case's steps so the menu does not appear and disappear.
  const last = !kase ? lastCase() : 0;
  const [lastKase] = useLoad<any>(() => (last ? api(`/cases/${last}`).catch(() => null) : Promise.resolve(null)), [last]);
  const shown = kase || lastKase;
  const [asking, setAsking] = useState(false);
  const aiOn = me.ai.enabled && !kase?.ai_off;
  return (
    <div className={`app ${open ? "" : "collapsed"} ${mobileNav ? "navopen" : ""}`}>
      {mobileNav && <div className="scrim" onClick={() => setMobileNav(false)} aria-hidden="true" />}
      <aside className="side" aria-label="Main navigation">
        <Link to="/home" className="brand"><span className="mark" aria-hidden="true">DP</span>Dispute Platform</Link>
        <NavLink to="/home"><Inbox />Home</NavLink>
        <div className="navgap" />
        <CaseSwitcher current={shown} cases={cases} />
        {shown && <CaseNav kase={shown} />}
        {me.user.is_admin ? (
          <div className="workspace">
            <div className="navhead">Workspace</div>
            <NavLink to="/admin/users"><Users />Users</NavLink>
          </div>
        ) : null}
        <div className="sidefoot">
          <span className={`aistate ${aiOn ? "ok" : "warn"}`} title={me.ai.enabled ? "" : "Set ANTHROPIC_API_KEY to draft with Claude"}>
            <span className="dot" aria-hidden="true" />{aiOn ? `AI drafting: ${me.ai.model}` : me.ai.enabled ? "AI is off for this case" : "AI drafting: offline template"}
          </span>
          <div className="user">
            <NavLink to="/account" className="userlink" title="Your account">
              <Avatar name={me.user.name} size={30} />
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
            <li><Link to="/home">Dispute Platform</Link></li>
            {crumbs.map((c, i) => <li key={i} aria-current={i === crumbs.length - 1 ? "page" : undefined}>{c}</li>)}
          </ol>
          {note && <span className="topnote">{note}</span>}
          {kase && aiOn && <button className="secondary sm askbtn" onClick={() => setAsking(true)}>Ask AI</button>}
        </header>
        {asking && kase && <AskAi caseId={kase.id} onClose={() => setAsking(false)} />}
        <main className="main">{children}</main>
      </div>
    </div>
  );
}

const HOME_CRUMB: [string, string][] = [["/account", "Your account"], ["/admin/users", "Users"], ["/ui", "UI components"], ["/cases", "All cases"], ["/home", "Home"]];
function HomeLayout() {
  const { pathname } = useLocation();
  const crumb = HOME_CRUMB.find(([p]) => pathname.startsWith(p))?.[1] || "Home";
  return <Frame crumbs={[crumb]} title={crumb}><Outlet /></Frame>;
}

/** "/" opens the case you last worked on, your only case, or Home. */
function Start() {
  const last = lastCase();
  const [cases, , err] = useLoad<any[]>(() => (last ? Promise.resolve([]) : api("/cases")), [last]);
  if (last) return <Navigate to={`/cases/${last}`} replace />;
  if (err) return <Navigate to="/home" replace />;
  if (!cases) return <PageSkeleton />;
  return <Navigate to={cases.length === 1 ? `/cases/${cases[0].id}` : "/home"} replace />;
}

/** Shown on documents and scenarios while the user is gathering material for a claim: says why they are here and leads back. */
function ClaimTaskBar({ caseId, seg }: { caseId: number; seg?: string }) {
  const nav = useNavigate();
  const task = claimTask(caseId);
  // Back on a claim page (or anywhere unrelated), the errand is over.
  useEffect(() => { if (task && seg === "claims") endClaimTask(); }, [task, seg]);
  if (!task || !["library", "documents", "scenarios", "reports", "evidence"].includes(seg || "")) return null;
  const what = seg === "scenarios" || seg === "reports"
    ? "Run a calculation, then use its result for this claim."
    : seg === "evidence" ? "Use \u201cLink to a claim\u201d on the items that prove it."
    : seg === "documents" ? "Select the passage that proves it, or let the AI find it with the panel on the right."
    : "Open a document and select the passage that proves it.";
  return (
    <div className="taskbar" role="status">
      <span><b>Gathering material for {task.ref} · {task.title}.</b> {what}</span>
      <button type="button" className="secondary sm" onClick={() => nav(`/cases/${caseId}/claims/${task.claimId}?tab=ai`)}>Back to {task.ref}</button>
    </div>
  );
}

/** Files dragged onto any page of a case (from Finder, Explorer or straight out of Outlook) open "Add documents" with them.
 *  Drop targets that handle files themselves (the dropzones inside dialogs) keep their own behaviour. */
function CaseDrop({ title, onDone, write }: { title: string; onDone: () => void; write: boolean }) {
  const [over, setOver] = useState(false);
  const [files, setFiles] = useState<File[] | null>(null);
  useEffect(() => {
    let depth = 0;
    const files = (e: DragEvent) => [...(e.dataTransfer?.types || [])].includes("Files");
    const ours = (e: DragEvent) => write && files(e) && !(e.target as Element | null)?.closest?.("dialog, .dropzone");
    // A file dropped where nothing takes it would make the browser open it and leave the app.
    const stray = (e: DragEvent) => files(e) && !ours(e) && !(e.target as Element | null)?.closest?.(".dropzone");
    const enter = (e: DragEvent) => { if (!ours(e)) return; depth++; setOver(true); };
    const leave = (e: DragEvent) => { if (!ours(e)) return; depth = Math.max(0, depth - 1); if (!depth) setOver(false); };
    const dragOver = (e: DragEvent) => {
      if (stray(e)) { e.preventDefault(); e.dataTransfer!.dropEffect = "none"; return; }
      if (!ours(e)) return;
      e.preventDefault(); e.dataTransfer!.dropEffect = "copy";
    };
    const drop = (e: DragEvent) => {
      if (stray(e)) { e.preventDefault(); return; }
      if (!ours(e)) return;
      e.preventDefault(); depth = 0; setOver(false);
      const list = [...(e.dataTransfer?.files || [])];
      if (list.length) setFiles(list);
    };
    const end = () => { depth = 0; setOver(false); };
    window.addEventListener("dragenter", enter); window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", dragOver); window.addEventListener("drop", drop); window.addEventListener("dragend", end);
    return () => {
      window.removeEventListener("dragenter", enter); window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", dragOver); window.removeEventListener("drop", drop); window.removeEventListener("dragend", end);
    };
  }, [write]);
  return <>
    {over && <div className="dropcover" aria-hidden="true"><div className="dropcover-box"><Upload size={28} /><b>Drop to add to {title}</b><span>Emails from Outlook (.msg or .eml), PDFs, Word and Excel files, text, photos and CSV ledgers. You choose where each goes next.</span></div></div>}
    {files && <AddDocuments initial={files} onClose={() => setFiles(null)} onDone={onDone} />}
  </>;
}

function CaseLayout() {
  const { cid } = useParams();
  const { pathname } = useLocation();
  const [kase, reloadKase, err] = useLoad<any>(() => api(`/cases/${cid}`), [cid]);
  // Bumped on every case change (import, restore, delete forever, saved AI suggestion): open pages list it as a
  // useLoad dependency, so they reload their data without a page reload.
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => { reloadKase(); setVersion((v) => v + 1); }, [reloadKase]);
  useEffect(() => {
    if (kase) localStorage.setItem(LAST_CASE, String(kase.id));
    else if (err && lastCase() === Number(cid)) localStorage.removeItem(LAST_CASE);
  }, [kase?.id, err]);
  if (err) return <Frame crumbs={["Case"]} title="Case"><div className="pad"><div className="error">{err}</div><Link to="/cases">See all your cases</Link></div></Frame>;
  if (!kase) return <Frame crumbs={["Case"]} title="Case"><PageSkeleton kind="detail" /></Frame>;
  const seg = pathname.split("/")[3];
  const lib = seg === "library" ? pathname.split("/")[4] : null;
  const caseLink = <Link to={`/cases/${cid}`}>{kase.title}</Link>;
  const sub = pathname.split("/")[4];
  const formPage = (seg === "strategy" || seg === "scenarios") && sub ? (sub === "new" ? (seg === "strategy" ? "New note" : "New scenario") : "Edit") : null;
  const crumbs = !seg ? [kase.title] : formPage ? [caseLink, <Link to={`/cases/${cid}/${seg}`}>{PAGE[seg]}</Link>, formPage] : [caseLink, lib ? LIBS[lib] : PAGE[seg] || seg];
  return (
    <CaseCtx.Provider value={{ kase, reload, version }}>
      <Frame kase={kase} crumbs={crumbs} title={`${seg ? (lib ? LIBS[lib] : PAGE[seg] || seg) + " · " : ""}${kase.title}`}
        note={kase.role === "viewer" ? <><Eye size={14} />Read-only access</> : undefined}><ClaimTaskBar caseId={kase.id} seg={seg} /><Outlet /><CaseDrop title={kase.title} onDone={reload} write={canWrite(kase.role)} /></Frame>
    </CaseCtx.Provider>
  );
}

// A data router: useUnsaved needs it to stop a page change.
const router = createBrowserRouter(createRoutesFromElements(
      <Route element={<ToastProvider><DialogProvider><Shell /></DialogProvider></ToastProvider>}>
        <Route index element={<Start />} />
        <Route element={<HomeLayout />}>
          <Route path="home" element={<HomePage />} />
          <Route path="cases" element={<CaseList />} />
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
          <Route path="trash" element={<TrashPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/home" replace />} />
      </Route>,
));
createRoot(document.getElementById("root")!).render(<RouterProvider router={router} />);
