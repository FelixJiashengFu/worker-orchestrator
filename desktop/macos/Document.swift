import Foundation
import ImageIO
import PDFKit
import Vision

enum Issue: Error { case empty, unsupported, long }

func recognize(_ image: CGImage) throws -> String {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.recognitionLanguages = ["zh-Hans", "en-US"]
  request.usesLanguageCorrection = true
  try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
  return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(
    separator: "\n")
}

func extract(_ data: Data, kind: String) throws -> String {
  guard data.count <= 6 * 1024 * 1024 else { throw Issue.long }
  if kind == "pdf" {
    guard let pdf = PDFDocument(data: data), !pdf.isLocked, pdf.allowsCopying else {
      throw Issue.unsupported
    }
    guard pdf.pageCount <= 250 else { throw Issue.long }
    var output = ""
    var scanned = 0
    for pageNumber in 0..<pdf.pageCount {
      try autoreleasepool {
        guard let page = pdf.page(at: pageNumber) else { throw Issue.unsupported }
        var text = (page.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty {
          scanned += 1
          guard scanned <= 12 else { throw Issue.long }
          let bounds = page.bounds(for: .cropBox)
          guard bounds.width.isFinite, bounds.height.isFinite, min(bounds.width, bounds.height) > 0
          else {
            throw Issue.unsupported
          }
          let scale = 1760 / max(bounds.width, bounds.height)
          let size = CGSize(width: bounds.width * scale, height: bounds.height * scale)
          let rendered = page.thumbnail(of: size, for: .cropBox)
          if let image = rendered.cgImage(forProposedRect: nil, context: nil, hints: nil) {
            text = try recognize(image)
          }
        }
        if !text.isEmpty {
          output += "［第 \(pageNumber + 1) 页］\n" + text + "\n\n"
        }
        if output.utf16.count > 100000 { throw Issue.long }
      }
    }
    return output
  }
  let options =
    [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: 4800,
    ] as CFDictionary
  guard ["png", "jpg", "jpeg"].contains(kind),
    let source = CGImageSourceCreateWithData(data as CFData, nil),
    let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options)
  else { throw Issue.unsupported }
  return try recognize(image)
}

do {
  let data = FileHandle.standardInput.readDataToEndOfFile()
  let text = try extract(data, kind: CommandLine.arguments.last ?? "")
  if text.isEmpty { throw Issue.empty }
  if text.utf16.count > 100000 { throw Issue.long }
  FileHandle.standardOutput.write(Data(text.utf8))
} catch Issue.long { exit(4) } catch Issue.empty { exit(6) } catch { exit(1) }
