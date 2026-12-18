import AppKit
import Foundation

enum Input {
    private static let source = CGEventSource(stateID: .hidSystemState)

    private static func requireAccess() throws {
        guard AXIsProcessTrusted() else {
            throw HelperError("Accessibility access is off. Turn it on for Hark in System Settings, Privacy & Security, Accessibility.")
        }
    }

    static func click(x: Double, y: Double, count: Int, right: Bool) async throws {
        try requireAccess()
        let p = CGPoint(x: x, y: y)
        let button: CGMouseButton = right ? .right : .left
        CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: button)?.post(tap: .cghidEventTap)
        try await Task.sleep(for: .milliseconds(30))
        for i in 1...max(1, min(count, 3)) {
            for t in [right ? CGEventType.rightMouseDown : .leftMouseDown, right ? .rightMouseUp : .leftMouseUp] {
                let e = CGEvent(mouseEventSource: source, mouseType: t, mouseCursorPosition: p, mouseButton: button)
                e?.flags = []
                e?.setIntegerValueField(.mouseEventClickState, value: Int64(i))
                e?.post(tap: .cghidEventTap)
                try await Task.sleep(for: .milliseconds(12))
            }
        }
    }

    static func move(x: Double, y: Double) async throws {
        try requireAccess()
        // Two moves, because some apps show hover buttons only after real movement.
        for d in [6.0, 0.0] {
            CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: x + d, y: y + d), mouseButton: .left)?.post(tap: .cghidEventTap)
            try await Task.sleep(for: .milliseconds(40))
        }
    }

    static func drag(from a: CGPoint, to b: CGPoint) async throws {
        try requireAccess()
        func post(_ t: CGEventType, _ p: CGPoint) {
            let e = CGEvent(mouseEventSource: source, mouseType: t, mouseCursorPosition: p, mouseButton: .left)
            e?.flags = []
            e?.post(tap: .cghidEventTap)
        }
        post(.mouseMoved, a)
        try await Task.sleep(for: .milliseconds(60))
        post(.leftMouseDown, a)
        var at = a
        // The button must come up again whatever happens.
        defer { post(.leftMouseUp, at) }
        try await Task.sleep(for: .milliseconds(120))
        for i in 1...24 {
            let t = Double(i) / 24
            at = CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)
            post(.leftMouseDragged, at)
            try await Task.sleep(for: .milliseconds(12))
        }
        try await Task.sleep(for: .milliseconds(150))
    }

    static func type(_ text: String) async throws {
        try requireAccess()
        if UI.focusedIsSecure() { throw HelperError("The focused field is a password field. The user must type it.") }
        var chunk: [UniChar] = []
        func flush() async throws {
            guard !chunk.isEmpty else { return }
            for down in [true, false] {
                let e = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
                e?.flags = []
                e?.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
                e?.post(tap: .cghidEventTap)
            }
            chunk.removeAll()
            try await Task.sleep(for: .milliseconds(6))
        }
        for c in text {
            if c == "\n" || c == "\r\n" { try await flush(); try await key("return"); continue }
            if c == "\t" { try await flush(); try await key("tab"); continue }
            let u = Array(String(c).utf16)
            if chunk.count + u.count > 18 { try await flush() }
            chunk += u
        }
        try await flush()
    }

    private static let codes: [String: CGKeyCode] = [
        "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13,
        "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25,
        "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "return": 36,
        "enter": 36, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46,
        ".": 47, "tab": 48, "space": 49, "`": 50, "delete": 51, "backspace": 51, "escape": 53, "esc": 53,
        "home": 115, "pageup": 116, "forwarddelete": 117, "end": 119, "pagedown": 121, "left": 123, "right": 124,
        "down": 125, "up": 126, "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100,
        "f9": 101, "f10": 109, "f11": 103, "f12": 111,
    ]

    static func key(_ combo: String) async throws {
        try requireAccess()
        var flags: CGEventFlags = []
        var code: CGKeyCode?
        for part in combo.lowercased().split(separator: "+").map({ $0.trimmingCharacters(in: .whitespaces) }) {
            switch part {
            case "cmd", "command", "meta": flags.insert(.maskCommand)
            case "shift": flags.insert(.maskShift)
            case "opt", "option", "alt": flags.insert(.maskAlternate)
            case "ctrl", "control": flags.insert(.maskControl)
            default:
                guard code == nil, let c = codes[part] else { throw HelperError("Unknown key: \(part)") }
                code = c
            }
        }
        guard let code else { throw HelperError("No key in \(combo)") }
        for down in [true, false] {
            let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
            e?.flags = flags
            e?.post(tap: .cghidEventTap)
            try await Task.sleep(for: .milliseconds(10))
        }
    }

    static func scroll(dx: Double, dy: Double) async throws {
        try requireAccess()
        // Scroll over the front window, not wherever the pointer happens to be.
        if let f = UI.frontWindowFrame() {
            CGEvent(mouseEventSource: source, mouseType: .mouseMoved,
                    mouseCursorPosition: CGPoint(x: f.midX, y: f.midY), mouseButton: .left)?.post(tap: .cghidEventTap)
            try await Task.sleep(for: .milliseconds(20))
        }
        for _ in 0..<8 {
            CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2,
                    wheel1: Int32(-dy / 8), wheel2: Int32(-dx / 8), wheel3: 0)?.post(tap: .cghidEventTap)
            try await Task.sleep(for: .milliseconds(8))
        }
    }

    static func media(_ action: String) throws {
        try requireAccess()
        let keys: [String: Int] = ["play_pause": 16, "next_track": 17, "previous_track": 18]
        guard let k = keys[action] else { throw HelperError("Unknown media action") }
        for state in [0xA, 0xB] {
            NSEvent.otherEvent(with: .systemDefined, location: .zero, modifierFlags: .init(rawValue: UInt(state << 8)),
                               timestamp: 0, windowNumber: 0, context: nil, subtype: 8,
                               data1: (k << 16) | (state << 8), data2: -1)?.cgEvent?.post(tap: .cghidEventTap)
        }
    }
}
