import { createContext, useCallback, useContext, useEffect, useState } from "react";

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
export const CaseCtx = createContext<{ kase: any; reload: () => void } | null>(null);
export const useCase = () => useContext(CaseCtx)!;
export const canWrite = (role: string) => role === "owner" || role === "editor";

