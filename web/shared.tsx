import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useBlocker } from "react-router-dom";
import { api } from "./api";
import { useConfirm, useToast } from "./ui";

/** Load data with a reload function. */
export function useLoad<T>(fn: () => Promise<T>, deps: any[]): [T | null, () => void, string | null] {
  const [d, setD] = useState<T | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => { fn().then((x) => { setD(x); setErr(null); }).catch((e) => setErr(e.message)); }, deps);
  useEffect(load, [load]);
  return [d, load, err];
}

export type Me = { user: { id: number; name: string; email: string; is_admin: number }; ai: { enabled: boolean; model: string } };
export const MeCtx = createContext<Me | null>(null);
export const CaseCtx = createContext<{ kase: any; reload: () => void; version: number } | null>(null);
export const useCase = () => useContext(CaseCtx)!;
export const canWrite = (role: string) => role === "owner" || role === "editor";


/** Page heading: title, one-line purpose and the page's main actions on the right. */
export function PageHead({ title, lead, icon, children }: { title: React.ReactNode; lead?: React.ReactNode; icon?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="pagetitle">
      <div className="pt-main">{icon}<div><h1>{title}</h1>{lead && <p className="muted">{lead}</p>}</div></div>
      {children && <div className="row gap">{children}</div>}
    </div>
  );
}

/** Runs an async action, keeping its error message and busy flag. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const run = async (fn: () => Promise<any>) => {
    setBusy(true); setErr("");
    try { await fn(); return true; } catch (e: any) { setErr(e.message || "Something went wrong."); return false; } finally { setBusy(false); }
  };
  return { busy, err, setErr, run };
}
/** Asks before unsaved text is lost, on a link inside the app as well as on closing or reloading the browser tab.
 *  Use it once per page. Returns a function to call right after saving, so moving on does not ask. */
export function useUnsaved(dirty: boolean) {
  const confirm = useConfirm();
  const saved = useRef(false);
  useEffect(() => { saved.current = false; }, [dirty]);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && !saved.current && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    confirm({ title: "Leave without saving?", body: "What you wrote on this page has not been saved and will be lost.", confirmLabel: "Leave without saving", cancelLabel: "Keep editing", tone: "danger" })
      .then((leave) => (leave ? blocker.proceed() : blocker.reset()));
  }, [blocker.state]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  return () => { saved.current = true; };
}
export const ErrorBox = ({ msg }: { msg: string }) => (msg ? <div className="error" role="alert">{msg}</div> : null);

/* The claim the user left to gather material for, so documents and scenarios can lead them back to it. */
export type ClaimTask = { caseId: number; claimId: number; ref: string; title: string };
const TASK_KEY = "claimTask";
export const startClaimTask = (t: ClaimTask) => sessionStorage.setItem(TASK_KEY, JSON.stringify(t));
export const endClaimTask = () => sessionStorage.removeItem(TASK_KEY);
export function claimTask(caseId: number): ClaimTask | null {
  try {
    const t = JSON.parse(sessionStorage.getItem(TASK_KEY) || "null");
    return t && t.caseId === caseId ? t : null;
  } catch { return null; }
}

/** Move something to the Trash after a confirmation. The server refuses what an approved claim or issued pack relies on;
 *  that message is shown as it is. Resolves true when the item was moved. */
export function useTrash() {
  const confirm = useConfirm();
  const toast = useToast();
  return async (path: string, what: string, body?: React.ReactNode) => {
    if (!(await confirm({ title: `Move ${what} to the Trash?`, body: body ?? "You can restore it from the Trash of this case.", confirmLabel: "Move to Trash", tone: "danger" }))) return false;
    try { await api(path, { method: "DELETE" }); toast(<>{what[0].toUpperCase() + what.slice(1)} moved to the Trash.</>); return true; }
    catch (e: any) { toast(e.message, "bad"); return false; }
  };
}
