// Stand-in for poppler's pdftotext on macOS versions Homebrew cannot build poppler for.
// Supports the call the server makes: pdftotext -enc UTF-8 <file.pdf> -
// Prints each page's text followed by a form feed, like pdftotext.
//
// PDFKit's page.string runs short lines together (a centred title, subtitle and date come out
// as one line), so the text is rebuilt from the page's visual lines instead: a line that runs
// to the right margin and is followed at normal spacing is a wrapped paragraph and is joined
// with a space; any other line keeps its line break.
import Foundation
import PDFKit

let args = Array(CommandLine.arguments.dropFirst())
guard let path = args.first(where: { $0.lowercased().hasSuffix(".pdf") || ($0 != "-" && $0 != "UTF-8" && !$0.hasPrefix("-") && FileManager.default.fileExists(atPath: $0)) }),
      let doc = PDFDocument(url: URL(fileURLWithPath: path)) else {
  FileHandle.standardError.write("pdftotext: cannot open PDF\n".data(using: .utf8)!)
  exit(1)
}

struct Line { let text: String; let box: CGRect }

func pageText(_ page: PDFPage) -> String {
  guard let all = page.selection(for: page.bounds(for: .mediaBox)) else { return page.string ?? "" }
  let lines: [Line] = all.selectionsByLine().compactMap { s in
    let t = (s.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    return t.isEmpty ? nil : Line(text: t, box: s.bounds(for: page))
  }
  guard !lines.isEmpty else { return page.string ?? "" }
  let right = lines.map { $0.box.maxX }.max()!
  let left = lines.map { $0.box.minX }.min()!
  let width = max(right - left, 1)
  // Line pitch: the smallest step down between consecutive lines (PDF y grows upwards).
  let steps = zip(lines, lines.dropFirst()).map { $0.box.minY - $1.box.minY }.filter { $0 > 0.5 }
  let pitch = steps.min() ?? 0
  var out = lines[0].text
  for i in 1..<lines.count {
    let prev = lines[i - 1], cur = lines[i]
    let step = prev.box.minY - cur.box.minY
    let reachesMargin = prev.box.maxX >= right - width * 0.08
    let sameParagraph = reachesMargin && pitch > 0 && step > 0.5 && step <= pitch * 1.25
    out += (sameParagraph ? " " : "\n") + cur.text
  }
  return out
}

var out = ""
for i in 0..<doc.pageCount { if let p = doc.page(at: i) { out += pageText(p) }; out += "\n\u{0C}" }
FileHandle.standardOutput.write(out.data(using: .utf8)!)
