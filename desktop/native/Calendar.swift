import EventKit
import Foundation

/// Reads events from the Mac's Calendar. It never changes anything.
enum Events {
    private static let store = EKEventStore()

    static func status() -> String {
        switch EKEventStore.authorizationStatus(for: .event) {
        case .fullAccess: return "granted"
        case .notDetermined: return "unknown"
        default: return "denied"
        }
    }
    static func request() async { _ = try? await store.requestFullAccessToEvents() }

    /// Events from `from` (yyyy-MM-dd, default today) for `days` days. Today starts at the current time.
    static func list(from: String?, days: Int) async throws -> JSON {
        if status() == "unknown" { await request() }
        guard status() == "granted" else {
            throw HelperError("Calendar access is off. The user can allow it in System Settings, Privacy & Security, Calendars.")
        }
        let cal = Calendar.current, now = Date()
        var day = cal.startOfDay(for: now)
        if let from {
            let f = DateFormatter()
            f.locale = Locale(identifier: "en_US_POSIX"); f.dateFormat = "yyyy-MM-dd"
            guard let d = f.date(from: from) else { throw HelperError("from must look like 2026-01-31.") }
            day = cal.startOfDay(for: d)
        }
        let start = cal.isDate(day, inSameDayAs: now) ? now : day
        guard let end = cal.date(byAdding: .day, value: min(max(days, 1), 62), to: day) else { throw HelperError("Bad number of days.") }
        store.refreshSourcesIfNecessary()
        let found = store.events(matching: store.predicateForEvents(withStart: start, end: end, calendars: nil))
            .filter { $0.status != .canceled }.sorted { $0.startDate < $1.startDate }
        let when = DateFormatter()
        when.locale = Locale(identifier: "en_US_POSIX"); when.dateFormat = "EEE d MMM yyyy HH:mm"
        let events: [JSON] = found.prefix(60).map { e in
            var o: JSON = ["title": e.title ?? "Untitled", "start": when.string(from: e.startDate), "end": when.string(from: e.endDate), "calendar": e.calendar.title]
            if e.isAllDay { o["allDay"] = true }
            if let l = e.location, !l.isEmpty { o["location"] = String(l.prefix(120)) }
            return o
        }
        return ["events": events, "more": max(0, found.count - 60), "calendars": store.calendars(for: .event).map { "\($0.title) (\($0.source.title))" }]
    }
}
