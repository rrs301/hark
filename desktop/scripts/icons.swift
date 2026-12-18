// Draws the app icon and the menu bar icon. Run: swift scripts/icons.swift
import AppKit
func png(_ w: Int, _ path: String, _ draw: (CGContext, CGFloat) -> Void) {
    let c = CGContext(data: nil, width: w, height: w, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    draw(c, CGFloat(w))
    try! NSBitmapImageRep(cgImage: c.makeImage()!).representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: path))
}
func drop(_ m: CGFloat, _ r: CGFloat, _ wob: CGFloat) -> CGPath {
    let p = CGMutablePath()
    for i in 0...180 {
        let a = CGFloat(i) / 180 * 2 * .pi
        let d = r + wob * (sin(a * 3 + 0.6) * 0.6 + sin(a * 2) * 0.4)
        let q = CGPoint(x: m + cos(a) * d, y: m + sin(a) * d)
        i == 0 ? p.move(to: q) : p.addLine(to: q)
    }
    p.closeSubpath(); return p
}
func rgb(_ h: Int, _ a: CGFloat = 1) -> CGColor { CGColor(srgbRed: CGFloat(h >> 16 & 255) / 255, green: CGFloat(h >> 8 & 255) / 255, blue: CGFloat(h & 255) / 255, alpha: a) }
try? FileManager.default.createDirectory(atPath: "build/icon.iconset", withIntermediateDirectories: true)
for s in [16, 32, 128, 256, 512] { for k in [1, 2] {
    png(s * k, "build/icon.iconset/icon_\(s)x\(s)\(k == 2 ? "@2x" : "").png") { c, w in
        c.addPath(CGPath(roundedRect: CGRect(x: w * 0.1, y: w * 0.1, width: w * 0.8, height: w * 0.8), cornerWidth: w * 0.18, cornerHeight: w * 0.18, transform: nil))
        c.setFillColor(rgb(0x171A21)); c.fillPath()
        c.saveGState(); c.addPath(drop(w / 2, w * 0.225, w * 0.028)); c.clip()
        let g = CGGradient(colorsSpace: nil, colors: [rgb(0xFFF0C9), rgb(0xFF8A3D), rgb(0xD95F2B)] as CFArray, locations: [0, 0.65, 1])!
        c.drawRadialGradient(g, startCenter: CGPoint(x: w * 0.43, y: w * 0.58), startRadius: 0, endCenter: CGPoint(x: w / 2, y: w / 2), endRadius: w * 0.28, options: .drawsAfterEndLocation)
        c.restoreGState()
    }
} }
for k in [1, 2] { png(18 * k, "ui/trayTemplate\(k == 2 ? "@2x" : "").png") { c, w in c.addPath(drop(w / 2, w * 0.36, w * 0.06)); c.setFillColor(rgb(0)); c.fillPath() } }
