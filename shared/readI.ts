// OCR often reads a capital I as "|". Only a bar before a word that follows "I" in a sentence is changed ("| have",
// "| calculated", "|'m"), so separators ("Manager | West Auckland", "Amount | paid | due") stay. The length never
// changes: saved offsets and quotes still point at the same characters of the stored text.
const AFTER_I = "am|was|were|have|had|has|will|would|shall|should|can|could|may|might|must|do|did|do not|don't|didn't|can't|cannot|won't|wouldn't|"
  + "not|never|also|just|now|still|then|only|always|really|fully|simply|hope|think|thought|believe|know|knew|understand|understood|want|wish|need|like|love|"
  + "see|saw|look|hear|heard|feel|felt|find|found|get|got|give|gave|go|went|come|came|make|made|take|took|say|said|tell|told|ask|write|wrote|read|send|sent|"
  + "meet|met|speak|spoke|talk|call|try|put|set|keep|kept|leave|left|let|pay|paid|buy|bought|sell|sold|run|ran|work|agree|accept|confirm|attach|enclose|"
  + "refer|note|request|require|seek|suggest|propose|recommend|advise|appreciate|apologise|apologize|thank|trust|assume|expect|intend|plan|provide|remain|"
  + "consider|reserve|spend|spent|lose|lost|hold|held|own|owe|sign|act|live|began|begin|start|became|[a-z]{3,}ed";
const BAR = new RegExp(`\\|(?=\\s+(?:${AFTER_I})(?![a-z@.]*[a-z@])(?!\\s*\\|)|['’](?:m|ve|ll|d)\\b)`, "g");

export const readI = (text: string) => text.replace(BAR, "I");
