// A four-step explanation of the work order, shown once on a first case visit and from "How it works" in the top bar.
import React, { useState } from "react";
import { areaTile } from "./areas";
import { Modal, Button } from "./ui";

const SEEN = "dp-tour-seen";
const STEPS = [
  { area: "correspondence", title: "1. Collect", body: "Add every document you have: emails, the contract, reports and the ledger. Drop them all at once with Add documents; the app sorts them and the AI fills in titles and dates." },
  { area: "evidence", title: "2. Build", body: "Mark the sentences that prove a point. Each one becomes an evidence item that keeps a note of exactly where it came from, so anyone can check it." },
  { area: "claims", title: "3. Claim", body: "One claim for each thing you ask for: money, more time, or both. The AI can find the evidence, work out the amount from the ledger and write the draft. You read and approve it." },
  { area: "packs", title: "4. Issue", body: "Approved claims become the final document, in Word and PDF, with every piece of evidence cited. Each issued version is kept as it was." },
];
export const tourSeen = () => localStorage.getItem(SEEN) === "1";

export function Tour({ onClose }: { onClose: () => void }) {
  const [i, setI] = useState(0);
  const close = () => { localStorage.setItem(SEEN, "1"); onClose(); };
  const s = STEPS[i];
  return (
    <Modal title="How it works" description={`Step ${i + 1} of ${STEPS.length}`} onClose={close}
      footer={<>
        <Button type="button" variant="secondary" onClick={i ? () => setI(i - 1) : close}>{i ? "Back" : "Skip"}</Button>
        <Button type="button" onClick={i < STEPS.length - 1 ? () => setI(i + 1) : close}>{i < STEPS.length - 1 ? "Next" : "Start working"}</Button>
      </>}>
      <div className="tour-step">
        {areaTile(s.area, "lg")}
        <div><div className="h3">{s.title}</div><p className="nomb">{s.body}</p></div>
      </div>
      <ol className="tour-dots" aria-hidden="true">{STEPS.map((_, j) => <li key={j} className={j === i ? "on" : ""} />)}</ol>
    </Modal>
  );
}
