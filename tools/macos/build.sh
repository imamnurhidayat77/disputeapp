#!/bin/sh
# Builds PDFKit stand-ins for pdftotext/pdftoppm/pdfinfo into tools/bin, for Macs where
# `brew install poppler` is not available. The server puts tools/bin on its PATH.
set -e
cd "$(dirname "$0")/../.."
if command -v pdftotext >/dev/null 2>&1 && command -v pdftoppm >/dev/null 2>&1 && command -v pdfinfo >/dev/null 2>&1; then echo "poppler is installed; nothing to build."; exit 0; fi
[ "$(uname)" = "Darwin" ] || { echo "Install poppler-utils with your package manager."; exit 1; }
mkdir -p tools/bin
swiftc -O tools/macos/pdftotext.swift -o tools/bin/pdftotext
swiftc -O tools/macos/pdftoppm.swift -o tools/bin/pdftoppm
swiftc -O tools/macos/pdfinfo.swift -o tools/bin/pdfinfo
echo "Built tools/bin/pdftotext, tools/bin/pdftoppm and tools/bin/pdfinfo."
