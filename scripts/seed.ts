// Creates demo users and an empty demo case (parties, members). Run once: npm run seed
import { run, get } from "../server/db.ts";

const users = [
  ["Alex Reviewer", "alex@example.com"],
  ["Bea Analyst", "bea@example.com"],
  ["Chris Observer", "chris@example.com"],
];
for (const [name, email] of users) run("INSERT OR IGNORE INTO users (name, email) VALUES (?,?)", name, email);
if (!get("SELECT 1 FROM cases WHERE reference='RB2-2025-01'")) {
  const c = run("INSERT INTO cases (title, reference, description, parties, outcome_sought) VALUES (?,?,?,?,?)",
    "Totara Civil Ltd v Rimu Bay Developments Ltd", "RB2-2025-01",
    "Dispute under the Rimu Bay Apartments Stage 2 construction contract concerning unpaid payment claims, Variation VO-3 (additional fire-stopping) and delay to Level 3 access caused by late delivery of Principal-supplied structural steel.",
    JSON.stringify([{ name: "Totara Civil Ltd", role: "Claimant / Contractor" }, { name: "Rimu Bay Developments Ltd", role: "Respondent / Principal" }]),
    "Payment of the amounts due under the Contract with contractual interest, and an extension of time of 21 days.");
  run("INSERT INTO case_members VALUES (?,?,?)", c.id, 1, "owner");
  run("INSERT INTO case_members VALUES (?,?,?)", c.id, 2, "editor");
  run("INSERT INTO case_members VALUES (?,?,?)", c.id, 3, "viewer");
  console.log("Seeded demo case", c.id);
} else console.log("Demo case already present");
