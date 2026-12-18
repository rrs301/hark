import AppKit
import Foundation
import ScreenCaptureKit

enum Screen {
    /// Captures the display that holds the front window, without Hark's own bubble.
    static func capture(excluding pids: [Int], maxEdge: Int) async throws -> JSON {
        guard CGPreflightScreenCaptureAccess() else {
            throw HelperError("Screen Recording access is off. Turn it on for Hark in System Settings, Privacy & Security, then reopen Hark.")
        }
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        let mid = UI.frontWindowFrame().map { CGPoint(x: $0.midX, y: $0.midY) }
        guard let display = content.displays.first(where: { d in mid.map { d.frame.contains($0) } ?? false }) ?? content.displays.first else {
            throw HelperError("No display was found.")
        }
        let own = content.applications.filter { pids.contains(Int($0.processID)) }
        let filter = SCContentFilter(display: display, excludingApplications: own, exceptingWindows: [])
        let f = display.frame
        let scale = min(Double(maxEdge) / max(f.width, f.height), Double(filter.pointPixelScale))
        let cfg = SCStreamConfiguration()
        cfg.width = Int(f.width * scale)
        cfg.height = Int(f.height * scale)
        cfg.showsCursor = false
        let img = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg)
        guard let jpg = NSBitmapImageRep(cgImage: img).representation(using: .jpeg, properties: [.compressionFactor: 0.72]) else {
            throw HelperError("Could not encode the screenshot.")
        }
        return ["jpeg": jpg.base64EncodedString(), "width": img.width, "height": img.height,
                "x": f.minX, "y": f.minY, "w": f.width, "h": f.height]
    }
}
