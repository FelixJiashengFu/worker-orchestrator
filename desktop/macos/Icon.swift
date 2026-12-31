import AppKit

// Draw from the application's own two-strand mark at every native app icon size.
let output = URL(fileURLWithPath: CommandLine.arguments[1])
for size in [16, 32, 128, 256, 512] {
  for scale in [1, 2] {
    let px = size * scale
    let s = CGFloat(px) / 1024
    let rep = NSBitmapImageRep(
      bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8, samplesPerPixel: 4,
      hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    let context = NSGraphicsContext(bitmapImageRep: rep)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = context
    context.cgContext.scaleBy(x: s, y: s)
    let tile = NSBezierPath(
      roundedRect: NSRect(x: 72, y: 72, width: 880, height: 880), xRadius: 210, yRadius: 210)
    let shadow = NSShadow()
    shadow.shadowOffset = NSSize(width: 0, height: -13)
    shadow.shadowBlurRadius = 22
    shadow.shadowColor = NSColor.black.withAlphaComponent(0.22)
    NSGraphicsContext.saveGraphicsState()
    shadow.set()
    NSColor(calibratedRed: 0.72, green: 0.29, blue: 0.16, alpha: 1).setFill()
    tile.fill()
    NSGraphicsContext.restoreGraphicsState()
    NSGradient(
      starting: NSColor(calibratedRed: 0.87, green: 0.424, blue: 0.273, alpha: 1),
      ending: NSColor(calibratedRed: 0.674, green: 0.263, blue: 0.136, alpha: 1))?.draw(
        in: tile, angle: -78)
    NSColor(calibratedRed: 1, green: 0.965, blue: 0.926, alpha: 1).setStroke()
    for points in [
      [(3, 12), (12, 3), (15, 6), (6, 15)], [(9, 18), (18, 9), (21, 12), (12, 21)],
      [(6, 9), (3, 6), (6, 3), (9, 6)], [(15, 18), (18, 21), (21, 18), (18, 15)],
    ] {
      let path = NSBezierPath()
      for (idx, point) in points.enumerated() {
        let p = NSPoint(x: 512 + (point.0 - 12) * 32, y: 512 - (point.1 - 12) * 32)
        if idx == 0 { path.move(to: p) } else { path.line(to: p) }
      }
      if points[0].0 == 3 || points[0].0 == 9 { path.close() }
      path.lineJoinStyle = .round
      path.lineCapStyle = .round
      path.lineWidth = px < 64 ? 64 : 55
      path.stroke()
    }
    NSGraphicsContext.restoreGraphicsState()
    let filename = "icon_\(size)x\(size)" + (scale == 2 ? "@2x" : "") + ".png"
    try rep.representation(using: .png, properties: [:])!.write(
      to: output.appendingPathComponent(filename))
  }
}
