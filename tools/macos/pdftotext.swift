// Stand-in for poppler's pdftotext on macOS versions Homebrew cannot build poppler for.
// Supports the calls the server makes: pdftotext [-layout] -enc UTF-8 <file.pdf> -
// and pdftotext -bbox-layout -f <n> -l <n> <file.pdf> - (each word with its box in points, top-left origin,
// in the frame pdftoppm here draws the page: the media box as stored).
// Prints each page's text followed by a form feed, like pdftotext. With -layout, text on the same row
// stays on one line and each piece is placed at the column of its position on the page (tables).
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

// -layout: pieces whose vertical extents overlap form one row; each piece starts at the column of its x position.
func layoutText(_ page: PDFPage) -> String {
  guard let all = page.selection(for: page.bounds(for: .mediaBox)) else { return page.string ?? "" }
  let pieces: [Line] = all.selectionsByLine().compactMap { s in
    let t = (s.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    return t.isEmpty ? nil : Line(text: t, box: s.bounds(for: page))
  }
  guard !pieces.isEmpty else { return "" }
  let left = pieces.map { $0.box.minX }.min()!
  let widths = pieces.map { $0.box.width / CGFloat(max($0.text.count, 1)) }.sorted()
  let charW = max(widths[widths.count / 2], 1)
  var rows: [[Line]] = []
  for p in pieces.sorted(by: { $0.box.midY > $1.box.midY }) {
    if let i = rows.firstIndex(where: { r in abs(r[0].box.midY - p.box.midY) < min(r[0].box.height, p.box.height) * 0.5 }) { rows[i].append(p) }
    else { rows.append([p]) }
  }
  rows.sort { $0[0].box.midY > $1[0].box.midY }
  let heights = rows.map { $0[0].box.height }.sorted()
  let lineH = heights[heights.count / 2]
  var out: [String] = []
  var prevY: CGFloat? = nil
  for r in rows {
    let y = r[0].box.midY
    if let py = prevY, py - y > lineH * 1.9 { out.append("") }
    prevY = y
    var line = ""
    for p in r.sorted(by: { $0.box.minX < $1.box.minX }) {
      let col = Int(((p.box.minX - left) / charW).rounded())
      if line.isEmpty { line = String(repeating: " ", count: col) }
      else { line += String(repeating: " ", count: max(col - line.count, 2)) }
      line += p.text
    }
    out.append(line)
  }
  return out.joined(separator: "\n")
}

func xml(_ t: String) -> String { t.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;").replacingOccurrences(of: "\"", with: "&quot;") }

func bboxPage(_ page: PDFPage) -> String {
  // characterBounds is in the page's display frame; the page transform brings it back to the media box.
  let box = page.bounds(for: .mediaBox), toMedia = page.transform(for: .mediaBox)
  var out = "<page width=\"\(box.width)\" height=\"\(box.height)\">\n"
  var word = "", r = CGRect.null, idx = 0
  func flush() {
    if !word.isEmpty && !r.isNull { out += "<word xMin=\"\(r.minX - box.minX)\" yMin=\"\(box.maxY - r.maxY)\" xMax=\"\(r.maxX - box.minX)\" yMax=\"\(box.maxY - r.minY)\">\(xml(word))</word>\n" }
    word = ""; r = .null
  }
  for ch in (page.string ?? "") {
    let c = String(ch), b = page.characterBounds(at: idx).applying(toMedia)
    idx += (c as NSString).length // characterBounds counts UTF-16 units
    if c.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || b.isEmpty { flush(); continue }
    word += c; r = r.union(b)
  }
  flush()
  return out + "</page>\n"
}

if args.contains("-bbox-layout") || args.contains("-bbox") {
  func num(_ flag: String) -> Int? { args.firstIndex(of: flag).flatMap { $0 + 1 < args.count ? Int(args[$0 + 1]) : nil } }
  let first = num("-f") ?? 1, last = num("-l") ?? doc.pageCount
  var out = "<html><body><doc>\n"
  for n in first...max(first, last) { if let p = doc.page(at: n - 1) { out += bboxPage(p) } }
  FileHandle.standardOutput.write((out + "</doc></body></html>\n").data(using: .utf8)!)
  exit(0)
}

let layout = args.contains("-layout")
var out = ""
for i in 0..<doc.pageCount { if let p = doc.page(at: i) { out += layout ? layoutText(p) : pageText(p) }; out += "\n\u{0C}" }
FileHandle.standardOutput.write(out.data(using: .utf8)!)
