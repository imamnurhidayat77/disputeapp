// PDF text comes out with a line break wherever the original page wrapped. For reading, those
// soft breaks become spaces so a paragraph flows to the column width. Only "\n" -> " " swaps
// happen, so the result has exactly the same length: saved evidence offsets and new selections
// still point at the same characters of the stored text.

// A line that starts a new clause, list item or heading keeps its own line.
// "8.1 …", "12. …", "(a) …", "(iv) …", "- …"; a short "8 Time" is a numbered heading, but "20 Working Days of…" is wrapped text.
const STARTS_BLOCK = /^\s*(\d+(\.\d+)+\.?\s|\d+[.)]\s|\([a-z]{1,2}\)\s|\([ivxlc]+\)\s|[a-z]\)\s|[-•*–]\s)/i;
const HEADING = /^\s*(\d+|Schedule\s+\d+|Part\s+\w+)\s+[A-Z]/;
const startsBlock = (line: string) => STARTS_BLOCK.test(line) || (HEADING.test(line) && line.trim().length <= 40);
const ALL_CAPS = /^[^a-z]*[A-Z][^a-z]*$/;
// A table row keeps its own line: a wide gap before a number ("Cash      1,273,536.00"), or two or more wide gaps.
// One gap before words is a clause number and its text ("13.3      Independent trustees: …"), which still flows.
const tableRow = (line: string) => /\S {3,}[-$(]?\d/.test(line) || (line.trim().match(/ {3,}/g) || []).length >= 2;

export function flowText(text: string): string {
  const lines = text.split("\n");
  if (lines.length < 2) return text;
  // Wrapped lines run close to the page width; a clearly shorter line ends its paragraph.
  const longest = Math.max(...lines.map((l) => l.trimEnd().length));
  const out = text.split(""); // UTF-16 units, the same indexing as the stored offsets
  let pos = 0;
  for (let i = 0; i < lines.length - 1; i++) {
    pos += lines[i].length; // index of the "\n" after line i
    const cur = lines[i].trimEnd(), next = lines[i + 1];
    const soft = cur.trim() !== "" && next.trim() !== ""
      && cur.length >= longest * 0.6
      && !ALL_CAPS.test(cur)
      && !tableRow(cur) && !tableRow(next)
      && !startsBlock(next);
    if (soft) out[pos] = " ";
    pos += 1;
  }
  return out.join("");
}
