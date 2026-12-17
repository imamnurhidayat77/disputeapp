// One colour and icon per area of a case, used in the sidebar, page headers and stats.
import React from "react";
import { Mail, FileText, Scale, Clipboard, Coins, Highlighter, Lightbulb, Chart, PenLine, Package, Users, Home, Inbox, Briefcase, Trash } from "./icons";
import { IconTile, type Tone } from "./ui";

export const AREAS: Record<string, { icon: React.ComponentType<any>; tone: Tone }> = {
  correspondence: { icon: Mail, tone: "blue" }, contracts: { icon: FileText, tone: "violet" }, legal: { icon: Scale, tone: "slate" },
  reports: { icon: Clipboard, tone: "orange" }, financial: { icon: Coins, tone: "teal" },
  evidence: { icon: Highlighter, tone: "brand" }, strategy: { icon: Lightbulb, tone: "rose" }, scenarios: { icon: Chart, tone: "teal" },
  claims: { icon: PenLine, tone: "blue" }, packs: { icon: Package, tone: "green" }, members: { icon: Users, tone: "slate" }, trash: { icon: Trash, tone: "slate" },
  overview: { icon: Home, tone: "ink" }, home: { icon: Inbox, tone: "ink" }, cases: { icon: Briefcase, tone: "slate" },
};
export const areaTile = (k: string, size: "sm" | "md" | "lg" = "md") => {
  const a = AREAS[k] || AREAS.cases; const Ic = a.icon;
  return <IconTile tone={a.tone} size={size}><Ic /></IconTile>;
};
/** Sidebar icon in the area's colour. */
export const areaIcon = (k: string) => {
  const a = AREAS[k] || AREAS.cases; const Ic = a.icon;
  return <span className={`ni t-${a.tone === "ink" ? "slate" : a.tone}`}><Ic /></span>;
};
