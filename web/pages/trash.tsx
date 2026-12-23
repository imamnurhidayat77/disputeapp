// The Trash of a case: what was deleted, by whom and when, with Restore. Deleted cases are listed on the Cases page instead.
import React from "react";
import { api, fmtDateTime } from "../api";
import { areaTile } from "../areas";
import { useLoad, useCase, canWrite, PageHead, ErrorBox } from "../shared";
import { DataTable, EmptyState, useToast, useConfirm } from "../ui";

const KIND: Record<string, string> = { document: "Document", evidence: "Evidence", claim: "Claim", scenario: "Financial scenario", note: "Strategy note", event: "Chronology event" };

export function TrashPage() {
  const { kase, reload: reloadCase, version } = useCase();
  const [rows, reload, err] = useLoad<any[]>(() => api(`/cases/${kase.id}/trash`), [kase.id, version]);
  const write = canWrite(kase.role);
  const toast = useToast();
  const confirm = useConfirm();
  const owner = kase.role === "owner";
  const purge = async (t: any) => {
    if (!(await confirm({ title: `Delete “${t.label}” forever?`, body: t.kind === "document" ? "The stored file and its text are removed for good. This cannot be undone." : "It leaves the Trash and can no longer be restored. This cannot be undone.", confirmLabel: "Delete forever", tone: "danger" }))) return;
    try { await api(`/trash/${t.id}`, { method: "DELETE" }); toast(<>“{t.label}” deleted forever.</>); reloadCase(); }
    catch (e: any) { toast(e.message, "bad"); }
  };
  const restore = async (t: any) => {
    try { await api(`/trash/${t.id}/restore`, { method: "POST" }); toast(<>{KIND[t.kind]} “{t.label}” restored.</>); reloadCase(); }
    catch (e: any) { toast(e.message, "bad"); }
  };
  return (
    <div className="pad">
      <PageHead icon={areaTile("trash")} title="Trash" lead="Documents, evidence, claims, financial scenarios, strategy notes and chronology events you delete wait here, out of every list, total and dispute pack, until you restore them. Anything an approved claim or an issued pack relies on cannot be deleted." />
      <ErrorBox msg={err || ""} />
      <DataTable rows={rows} loading={!rows && !err} rowKey={(t: any) => t.id}
        empty={<EmptyState title="The Trash is empty">When you delete a document, evidence item, claim, scenario, note or chronology event, it appears here so you can bring it back.</EmptyState>}
        columns={[
          { key: "label", header: "Item", render: (t: any) => <><b>{t.label}</b>{t.evidence > 0 && t.kind !== "evidence" && <div className="small muted">with {t.evidence} evidence {t.evidence === 1 ? "item" : "items"}</div>}</> },
          { key: "kind", header: "Type", render: (t: any) => KIND[t.kind] ?? t.kind },
          { key: "by", header: "Deleted", render: (t: any) => <span className="small">{t.deleted_by ?? "Someone"}<br /><span className="muted">{fmtDateTime(t.deleted_at)}</span></span>, sort: (t: any) => t.deleted_at },
          { key: "act", header: <span className="sr-only">Action</span>, align: "right", render: (t: any) => write && <span className="row gap nowrap">{owner && <button className="link small danger" onClick={() => purge(t)}>Delete forever</button>}<button className="secondary sm" onClick={() => restore(t)}>Restore</button></span> },
        ]} />
    </div>
  );
}
