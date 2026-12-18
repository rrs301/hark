// Hark helper: line-delimited JSON over stdin/stdout.
// Request:  {"id":1,"cmd":"click","x":10,"y":20}
// Response: {"id":1,"ok":true,"result":{...}} or {"id":1,"ok":false,"error":"..."}
// Events:   {"event":"transcript","final":"...","live":"..."}
import AppKit
import ApplicationServices
import AVFoundation
import Foundation

typealias JSON = [String: Any]

struct HelperError: LocalizedError {
    let message: String
    init(_ m: String) { message = m }
    var errorDescription: String? { message }
}

enum Out {
    private static let lock = NSLock()
    static func send(_ obj: JSON) {
        guard let data = try? JSONSerialization.data(withJSONObject: obj) else { return }
        lock.lock(); defer { lock.unlock() }
        FileHandle.standardOutput.write(data + Data([10]))
    }
    static func event(_ name: String, _ fields: JSON = [:]) {
        send(fields.merging(["event": name]) { a, _ in a })
    }
}

func permissions() -> JSON {
    let mic: String
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized: mic = "granted"
    case .notDetermined: mic = "unknown"
    default: mic = "denied"
    }
    return [
        "accessibility": AXIsProcessTrusted() ? "granted" : "denied",
        "screen": CGPreflightScreenCaptureAccess() ? "granted" : "denied",
        "microphone": mic,
        "calendar": Events.status(),
    ]
}

func handle(_ cmd: String, _ a: JSON) async throws -> JSON {
    func num(_ k: String) throws -> Double {
        guard let n = (a[k] as? NSNumber)?.doubleValue, n.isFinite else { throw HelperError("Missing number: \(k)") }
        return n
    }
    func str(_ k: String) throws -> String {
        guard let s = a[k] as? String else { throw HelperError("Missing text: \(k)") }
        return s
    }
    switch cmd {
    case "ping": return [:]
    case "permissions": return permissions()
    case "request":
        switch try str("kind") {
        case "microphone": _ = await AVCaptureDevice.requestAccess(for: .audio)
        case "calendar": await Events.request()
        case "screen": _ = CGRequestScreenCaptureAccess()
        case "accessibility":
            _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
        default: throw HelperError("Unknown permission")
        }
        return permissions()
    case "locales": return await Listener.shared.locales()
    case "listen.prepare": return try await Listener.shared.prepare(locale: str("locale"))
    case "listen.start":
        try await Listener.shared.start(locale: str("locale"), file: a["file"] as? String); return [:]
    case "listen.cut": return try await Listener.shared.cut()
    case "listen.cancel": await Listener.shared.cancel(); return [:]
    case "calendar.events": return try await Events.list(from: a["from"] as? String, days: (a["days"] as? Int) ?? 3)
    case "context": return UI.context()
    case "ui.snapshot": return UI.snapshot(limit: (a["limit"] as? Int) ?? 160)
    case "ui.frame": return try UI.frame(ref: Int(num("ref")))
    case "click":
        try await Input.click(x: num("x"), y: num("y"), count: (a["count"] as? Int) ?? 1, right: (a["right"] as? Bool) ?? false)
        return [:]
    case "move": try await Input.move(x: num("x"), y: num("y")); return [:]
    case "drag":
        try await Input.drag(from: CGPoint(x: num("x"), y: num("y")), to: CGPoint(x: num("x2"), y: num("y2"))); return [:]
    case "type": try await Input.type(str("text")); return [:]
    case "key": try await Input.key(str("keys")); return [:]
    case "scroll":
        try await Input.scroll(dx: num("dx"), dy: num("dy")); return [:]
    case "media": try Input.media(str("action")); return [:]
    case "screenshot":
        return try await Screen.capture(excluding: (a["excludePids"] as? [Int]) ?? [], maxEdge: (a["maxEdge"] as? Int) ?? 1600)
    default: throw HelperError("Unknown command \(cmd)")
    }
}

setvbuf(stdout, nil, _IONBF, 0)
Thread.detachNewThread {
    while let line = readLine() {
        guard let d = line.data(using: .utf8),
              let req = (try? JSONSerialization.jsonObject(with: d)) as? JSON,
              let id = req["id"] as? Int, let cmd = req["cmd"] as? String else { continue }
        Task.detached(priority: .userInitiated) {
            do { Out.send(["id": id, "ok": true, "result": try await handle(cmd, req)]) }
            catch { Out.send(["id": id, "ok": false, "error": error.localizedDescription]) }
        }
    }
    exit(0) // The app closed the pipe.
}
Out.event("ready")
RunLoop.main.run()
