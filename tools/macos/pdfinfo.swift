// Stand-in for poppler's pdfinfo on macOS: page sizes only.
// Supports the call the server makes: pdfinfo -f <first> -l <last> <file.pdf>
// Prints "Page n size: W x H pts" and "Page n rot: 0" for each page. The size is the media box as stored and the
// rotation 0, because the pdftoppm stand-in here draws pages that way.
import Foundation
import PDFKit

let args = Array(CommandLine.arguments.dropFirst())
func num(_ flag: String) -> Int? { args.firstIndex(of: flag).flatMap { $0 + 1 < args.count ? Int(args[$0 + 1]) : nil } }
guard let path = args.last, let doc = PDFDocument(url: URL(fileURLWithPath: path)) else {
  FileHandle.standardError.write("pdfinfo: cannot open PDF\n".data(using: .utf8)!)
  exit(1)
}
let first = max(num("-f") ?? 1, 1), last = min(num("-l") ?? doc.pageCount, doc.pageCount)
var out = "Pages:          \(doc.pageCount)\n"
if first <= last {
  for n in first...last {
    guard let p = doc.page(at: n - 1) else { continue }
    let b = p.bounds(for: .mediaBox)
    out += "Page \(String(repeating: " ", count: max(0, 4 - String(n).count)))\(n) size: \(b.width) x \(b.height) pts\n"
    out += "Page \(String(repeating: " ", count: max(0, 4 - String(n).count)))\(n) rot:  0\n"
  }
}
FileHandle.standardOutput.write(out.data(using: .utf8)!)
