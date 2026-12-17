// Generates demo/contract.pdf: a fictional construction contract used by the demo case.
import fs from "node:fs";
import PDFDocument from "pdfkit";

const doc = new PDFDocument({ size: "A4", margins: { top: 70, bottom: 70, left: 70, right: 70 } });
doc.pipe(fs.createWriteStream("demo/contract.pdf"));
const H = (t: string) => doc.moveDown(0.8).font("Helvetica-Bold").fontSize(12).text(t).moveDown(0.3);
const C = (n: string, t: string) => doc.font("Helvetica").fontSize(10.5).text(`${n} ${t}`, { align: "justify" }).moveDown(0.5);

doc.font("Helvetica-Bold").fontSize(16).text("CONSTRUCTION CONTRACT", { align: "center" });
doc.fontSize(12).text("Rimu Bay Apartments - Stage 2", { align: "center" }).moveDown(0.3);
doc.font("Helvetica").fontSize(10).text("Executed version 1.0 - signed 3 March 2025", { align: "center" }).moveDown(1.2);
doc.fontSize(10.5).text("BETWEEN Rimu Bay Developments Ltd (the Principal) AND Totara Civil Ltd (the Contractor).", { align: "justify" }).moveDown(0.8);

H("1 Definitions");
C("1.1", "Engineer means the person appointed by the Principal as Engineer to the Contract, being Hana Walker or her replacement notified in writing.");
C("1.2", "Working Day means any day other than a Saturday, Sunday or public holiday, and excluding the period from 24 December to 5 January inclusive.");
C("1.3", "Principal-supplied Materials means the structural steel and other items listed in Schedule 3 which the Principal must supply to the Site.");
H("2 The Works");
C("2.1", "The Contractor shall carry out and complete the Works described in Schedule 1 in accordance with the Contract.");
C("2.2", "The Principal shall supply the Principal-supplied Materials to the Site in accordance with the delivery dates in Schedule 3.");
H("8 Time");
C("8.1", "The Date for Practical Completion is 30 September 2025, as extended under this clause 8.");
C("8.3", "The Contractor is entitled to an extension of time for any delay to the Works caused by the Principal, the Engineer or a failure to supply Principal-supplied Materials by the dates in Schedule 3.");
C("8.5", "Where the Contractor is entitled to an extension of time under clause 8.3, the Contractor shall also be paid delay costs at the rate of $2,450.00 per Working Day of delay, which rate the parties agree represents the Contractor's site preliminaries.");

doc.addPage();
H("10 Variations");
C("10.1", "The Engineer may instruct a Variation. The Contractor may submit a Variation Request where it considers that work is required that is not part of the Works.");
C("10.3", "A Variation Request shall set out the work required, the reason for it and the Contractor's quoted price.");
C("10.4", "The Engineer shall respond in writing to a Variation Request within 10 Working Days of receipt, either approving the Variation at the quoted price, approving the Variation and valuing it under clause 10.6, or declining the Variation with reasons. If the Engineer does not respond within that period, the Variation is deemed to be approved at the Contractor's quoted price.");
C("10.6", "Where a Variation is valued by the Engineer, it shall be valued using the schedule rates in Schedule 2 where applicable, and otherwise at fair and reasonable rates.");
H("14 Payment");
C("14.1", "The Contractor may submit a payment claim on the last Working Day of each month for work carried out during that month.");
C("14.2", "The Engineer shall issue a payment schedule within 10 Working Days of receipt of a payment claim. Where the scheduled amount is less than the claimed amount, the payment schedule shall state the reasons for the difference.");
C("14.3", "The Principal shall pay the scheduled amount within 20 Working Days of receipt of the payment claim.");
C("14.6", "Any amount not paid when due shall bear interest at the rate of 10% per annum, calculated daily from the due date until the date of payment.");

doc.addPage();
H("20 Disputes");
C("20.1", "Either party may give notice of a dispute arising under or in connection with the Contract.");
C("20.2", "The parties shall meet within 10 Working Days of a dispute notice to attempt in good faith to resolve the dispute.");
C("20.3", "If the dispute is not resolved within 20 Working Days of the dispute notice, either party may refer the dispute to adjudication or arbitration.");
doc.moveDown(2).font("Helvetica-Bold").text("SCHEDULE 3 - Principal-supplied Materials");
doc.font("Helvetica").text("Structural steel, Level 3 frame: to be delivered to Site by 1 August 2025.").moveDown(2);
doc.text("Signed for the Principal: ______________________        Signed for the Contractor: ______________________");
doc.end();
