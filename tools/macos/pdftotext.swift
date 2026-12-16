// Stand-in for poppler's pdftotext on macOS versions Homebrew cannot build poppler for.
// Supports the call the server makes: pdftotext -enc UTF-8 <file.pdf> -
// Prints each page's text followed by a form feed, like pdftotext.
import Foundation
import PDFKit

let args = Array(CommandLine.arguments.dropFirst())
guard let path = args.first(where: { $0.lowercased().hasSuffix(".pdf") || ($0 != "-" && $0 != "UTF-8" && !$0.hasPrefix("-") && FileManager.default.fileExists(atPath: $0)) }),
      let doc = PDFDocument(url: URL(fileURLWithPath: path)) else {
  FileHandle.standardError.write("pdftotext: cannot open PDF\n".data(using: .utf8)!)
  exit(1)
}
var out = ""
for i in 0..<doc.pageCount { out += (doc.page(at: i)?.string ?? "") + "\n\u{0C}" }
FileHandle.standardOutput.write(out.data(using: .utf8)!)
