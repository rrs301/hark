import AppKit
import ApplicationServices
import Foundation

/// Reads the front window through the accessibility API. This takes milliseconds,
/// so most clicks never need a screenshot.
enum UI {
    private static let lock = NSLock()
    private static var refs: [(el: AXUIElement, label: String, role: String)] = []

    private static func attr(_ e: AXUIElement, _ n: String) -> AnyObject? {
        var v: CFTypeRef?
        return AXUIElementCopyAttributeValue(e, n as CFString, &v) == .success ? v : nil
    }
    private static func element(_ v: AnyObject?) -> AXUIElement? {
        guard let v, CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }
        return (v as! AXUIElement)
    }
    private static func rect(_ p: AnyObject?, _ s: AnyObject?) -> CGRect? {
        guard let p, let s, CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID() else { return nil }
        var o = CGPoint.zero, z = CGSize.zero
        guard AXValueGetValue(p as! AXValue, .cgPoint, &o), AXValueGetValue(s as! AXValue, .cgSize, &z) else { return nil }
        return CGRect(origin: o, size: z)
    }

    private static func frontApp() -> (NSRunningApplication, AXUIElement)? {
        // frontmostApplication goes stale in a helper process after the first app switch. isActive does not.
        // Both are right only when read on the main thread.
        let read = { () -> NSRunningApplication? in
            let space = NSWorkspace.shared
            return space.runningApplications.first { $0.isActive && $0.activationPolicy != .prohibited } ?? space.frontmostApplication
        }
        guard let app = Thread.isMainThread ? read() : DispatchQueue.main.sync(execute: read) else { return nil }
        let ax = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(ax, 0.4)
        return (app, ax)
    }
    private static func window(_ ax: AXUIElement) -> AXUIElement? {
        element(attr(ax, kAXFocusedWindowAttribute)) ?? element(attr(ax, kAXMainWindowAttribute))
            ?? (attr(ax, kAXWindowsAttribute) as? [AXUIElement])?.first
    }

    static func frontWindowFrame() -> CGRect? {
        guard let (_, ax) = frontApp(), let w = window(ax) else { return nil }
        return rect(attr(w, kAXPositionAttribute), attr(w, kAXSizeAttribute))
    }

    static func focusedIsSecure() -> Bool {
        guard let (_, ax) = frontApp(), let f = element(attr(ax, kAXFocusedUIElementAttribute)) else { return false }
        return attr(f, kAXSubroleAttribute) as? String == kAXSecureTextFieldSubrole
    }

    static func context() -> JSON {
        let running = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }.compactMap(\.localizedName)
        var out: JSON = ["running": running, "app": "", "bundle": "", "title": ""]
        if let (app, ax) = frontApp() {
            out["app"] = app.localizedName ?? ""
            out["bundle"] = app.bundleIdentifier ?? ""
            if let w = window(ax) { out["title"] = attr(w, kAXTitleAttribute) as? String ?? "" }
        }
        return out
    }

    private static let interactive: [String: String] = [
        "AXButton": "button", "AXLink": "link", "AXTextField": "text field", "AXTextArea": "text area",
        "AXSearchField": "search field", "AXCheckBox": "checkbox", "AXRadioButton": "option", "AXPopUpButton": "popup",
        "AXMenuButton": "menu button", "AXComboBox": "combo box", "AXTab": "tab", "AXMenuItem": "menu item",
        "AXDisclosureTriangle": "disclosure", "AXSlider": "slider", "AXCell": "cell", "AXRow": "row",
    ]
    private static let names = [kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute,
                                "AXPlaceholderValue", kAXPositionAttribute, kAXSizeAttribute, kAXChildrenAttribute, kAXFocusedAttribute] as CFArray

    private static func read(_ e: AXUIElement) -> [AnyObject]? {
        var v: CFArray?
        guard AXUIElementCopyMultipleAttributeValues(e, names, [], &v) == .success else { return nil }
        return v as? [AnyObject]
    }
    private static func clean(_ v: AnyObject?) -> String {
        guard let s = v as? String else { return "" }
        let t = s.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return t.count > 90 ? String(t.prefix(90)) + "…" : t
    }
    private static func innerText(_ e: AXUIElement, depth: Int = 0) -> String {
        guard depth < 4, let kids = attr(e, kAXChildrenAttribute) as? [AXUIElement] else { return "" }
        for k in kids.prefix(6) {
            guard let v = read(k), v.count == 10 else { continue }
            for i in [2, 3, 4] { let s = clean(v[i]); if !s.isEmpty { return s } }
            let s = innerText(k, depth: depth + 1)
            if !s.isEmpty { return s }
        }
        return ""
    }

    /// Breadth-first outline of the front window, limited by count and time.
    static func snapshot(limit: Int) -> JSON {
        var out = context()
        guard AXIsProcessTrusted(), let (app, ax) = frontApp() else { out["items"] = [JSON](); out["trusted"] = false; return out }
        if app.bundleURL.map({ FileManager.default.fileExists(atPath: $0.path + "/Contents/Frameworks/Electron Framework.framework") }) == true {
            AXUIElementSetAttributeValue(ax, "AXManualAccessibility" as CFString, kCFBooleanTrue)
        }
        var items: [JSON] = []
        var found: [(AXUIElement, String, String)] = []
        var texts = 0
        let deadline = Date().addingTimeInterval(0.7)
        var bounds = CGRect.infinite
        var queue: [AXUIElement] = []
        if let w = window(ax) {
            if let f = rect(attr(w, kAXPositionAttribute), attr(w, kAXSizeAttribute)) { bounds = f }
            queue.append(w)
        }
        var i = 0
        while i < queue.count, i < 4000, items.count < limit, Date() < deadline {
            let e = queue[i]; i += 1
            guard let v = read(e), v.count == 10 else { continue }
            let role = v[0] as? String ?? ""
            let frame = rect(v[6], v[7])
            if let f = frame, f.width > 0, f.height > 0, !f.intersects(bounds) { continue }
            if let kids = v[8] as? [AXUIElement] { queue.append(contentsOf: kids.prefix(250)) }
            guard let f = frame, f.width > 2, f.height > 2 else { continue }
            let secure = v[1] as? String == kAXSecureTextFieldSubrole
            var label = clean(v[2])
            if label.isEmpty { label = clean(v[3]) }
            if let kind = interactive[role] {
                let field = role == "AXTextField" || role == "AXTextArea" || role == "AXSearchField" || role == "AXComboBox"
                if label.isEmpty { label = clean(v[5]) }
                if label.isEmpty && !field { label = clean(v[4]) }
                if label.isEmpty && !field { label = innerText(e) }
                if label.isEmpty && !field { continue }
                var item: JSON = ["ref": found.count + 1, "role": secure ? "password field" : kind, "label": label]
                if field && !secure { item["value"] = clean(v[4]) }
                if (role == "AXCheckBox" || role == "AXRadioButton"), let n = v[4] as? NSNumber { item["value"] = n.intValue == 0 ? "off" : "on" }
                if v[9] as? Bool == true { item["focused"] = true }
                found.append((e, label, kind))
                items.append(item)
            } else if role == "AXStaticText" || role == "AXHeading", texts < 60 {
                if role == "AXStaticText" { let s = clean(v[4]); if !s.isEmpty { label = s } }
                if label.count > 1 { texts += 1; items.append(["role": "text", "label": label]) }
            }
        }
        lock.lock(); refs = found.map { (el: $0.0, label: $0.1, role: $0.2) }; lock.unlock()
        out["items"] = items
        out["trusted"] = true
        return out
    }

    /// Live position of an element, so a click lands even if the window moved.
    static func frame(ref: Int) throws -> JSON {
        lock.lock(); let all = refs; lock.unlock()
        guard ref >= 1, ref <= all.count else { throw HelperError("No element [\(ref)] in the latest screen outline.") }
        let r = all[ref - 1]
        guard let f = rect(attr(r.el, kAXPositionAttribute), attr(r.el, kAXSizeAttribute)), f.width > 0, f.height > 0 else {
            throw HelperError("Element [\(ref)] is no longer on screen.")
        }
        return ["x": f.midX, "y": f.midY, "label": r.label, "role": r.role]
    }
}
