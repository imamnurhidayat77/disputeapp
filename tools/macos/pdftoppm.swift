// Stand-in for poppler's pdftoppm on macOS: renders one page to PNG.
// Supports the call the server makes: pdftoppm -png -r <dpi> -f <page> -l <page> -singlefile <file.pdf> <outprefix>
import Foundation
import PDFKit
import AppKit

var args = Array(CommandLine.arguments.dropFirst())
var dpi = 150.0, first = 1
var positional: [String] = []
var i = 0
while i < args.count {
  let a = args[i]
  switch a {
  case "-r": dpi = Double(args[i + 1]) ?? dpi; i += 2
  case "-f": first = Int(args[i + 1]) ?? first; i += 2
  case "-l": i += 2
  case "-png", "-singlefile": i += 1
  default: positional.append(a); i += 1
  }
}
guard positional.count == 2, let doc = PDFDocument(url: URL(fileURLWithPath: positional[0])), let page = doc.page(at: first - 1) else {
  FileHandle.standardError.write("pdftoppm: cannot open page\n".data(using: .utf8)!)
  exit(1)
}
let box = page.bounds(for: .mediaBox)
let scale = dpi / 72.0
let w = Int(box.width * scale), h = Int(box.height * scale)
guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
      let ctx = NSGraphicsContext(bitmapImageRep: rep) else { exit(1) }
let cg = ctx.cgContext
cg.setFillColor(NSColor.white.cgColor)
cg.fill(CGRect(x: 0, y: 0, width: w, height: h))
cg.scaleBy(x: scale, y: scale)
page.draw(with: .mediaBox, to: cg)
guard let png = rep.representation(using: .png, properties: [:]) else { exit(1) }
try png.write(to: URL(fileURLWithPath: positional[1] + ".png"))
