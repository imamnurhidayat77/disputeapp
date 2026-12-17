// One sentence and one button for each thing a case is waiting on (server/todo.ts). Used on Home and the case overview.
import React from "react";
import { Link } from "react-router-dom";
import { label } from "./api";
import { Badge } from "./ui";
import { FileText, PenLine, Alert, Package, Highlighter, Coins, Check, Clipboard } from "./icons";

type Item = { icon: React.ComponentType<any>; text: (t: any) => React.ReactNode; to: (t: any) => string; action: string };
const claim = (t: any) => `/cases/${t.case_id}/claims/${t.claim_id}`;
export const TODO: Record<string, Item> = {
  start: { icon: FileText, text: () => <>No documents yet: add the emails, contracts and ledger you have</>, to: (t) => `/cases/${t.case_id}?add=1`, action: "Add documents" },
  details: { icon: FileText, text: (t) => <>{t.n} {t.n === 1 ? "document is" : "documents are"} missing a title, date or parties</>, to: (t) => `/cases/${t.case_id}/library/${t.library}`, action: "Fill in" },
  noclaims: { icon: PenLine, text: () => <>No claims yet: list each thing you are asking for</>, to: (t) => `/cases/${t.case_id}/claims`, action: "Add claims" },
  noevidence: { icon: Highlighter, text: (t) => <><b>{t.ref}</b> {t.title} has no evidence yet</>, to: (t) => `${claim(t)}?tab=ai&find=1`, action: "Find evidence" },
  noamount: { icon: Coins, text: (t) => <><b>{t.ref}</b> has no amount yet</>, to: (t) => `${claim(t)}?tab=ai&calc=1`, action: "Calculate" },
  confirm: { icon: Clipboard, text: (t) => <><b>{t.ref}</b> {t.title} has an AI summary: confirm what the draft may use</>, to: (t) => `${claim(t)}?tab=ai&step=confirm`, action: "Confirm" },
  draft: { icon: PenLine, text: (t) => <><b>{t.ref}</b> {t.title} is ready to be written</>, to: (t) => `${claim(t)}?tab=ai`, action: "Write" },
  approve: { icon: Check, text: (t) => <><b>{t.ref}</b> {t.title} is written: read and approve it <Badge tone={t.status === "in_review" ? "info" : "neutral"}>{label(t.status)}</Badge></>, to: claim, action: "Read" },
  stale: { icon: Alert, text: (t) => <><b>{t.ref}</b> was approved, but {t.n === 1 ? "a source it relies on has" : `${t.n} sources it relies on have`} changed since</>, to: claim, action: "Check" },
  pack: { icon: Package, text: (t) => (t.first ? <>Approved claims are ready: issue the first dispute pack</> : <>Claims were approved after the last dispute pack: issue a new version</>), to: (t) => `/cases/${t.case_id}/packs`, action: "Go" },
  review: { icon: FileText, text: (t) => <>{t.n} {t.n === 1 ? "document has" : "documents have"} not been marked as reviewed</>, to: (t) => `/cases/${t.case_id}/library/${t.library}`, action: "Review" },
};

/** firstPrimary: the first row is the next thing to do, so its button gets the main (yellow) style. */
export function TodoList({ items, limit, firstPrimary }: { items: any[]; limit?: number; firstPrimary?: boolean }) {
  return (
    <ul className="todolist">
      {items.slice(0, limit ?? items.length).map((t, i) => {
        const it = TODO[t.kind]; if (!it) return null;
        const Ic = it.icon;
        return (
          <li key={i} className={`todo-${t.kind}`}>
            <Ic size={16} />
            <span className="todo-text">{it.text(t)}</span>
            <Link className={`btn sm ${firstPrimary && i === 0 ? "" : "secondary"}`} to={it.to(t)}>{it.action}</Link>
          </li>
        );
      })}
    </ul>
  );
}
