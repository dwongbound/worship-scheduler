import Foundation

// An admin's side of availability requests (the web's Create tab panel):
// ask a date range of some teams, see who has answered, nudge, delete.
// GET/POST /api/admin/availability-request, DELETE …/[id], POST …/[id]/remind.

/// One person's answer to one request, as /api/admin/users carries it.
public struct ApiAdminResponse: Codable, Hashable, Sendable {
  public let requestId: String
  public let completedAt: Date?
  public let note: String?
  public init(requestId: String, completedAt: Date?, note: String?) {
    self.requestId = requestId
    self.completedAt = completedAt
    self.note = note
  }
}

public struct ApiAdminRequest: Codable, Hashable, Identifiable, Sendable {
  public struct TeamRef: Codable, Hashable, Sendable {
    public let id: String
    public let name: String
  }
  public let id: String
  public let name: String?
  public let startDate: Date
  public let endDate: Date
  public let createdAt: Date
  /// The teams asked. Empty = the whole org.
  public let teams: [TeamRef]?
}

public enum AvailabilityRequests {
  /// Who a request asks: people on one of its teams who are ACTIVE on at
  /// least one of them (paused on every asked team = excused, the web's
  /// lib/availabilityTargets.ts rule). No teams = the whole org: anyone on
  /// no team, or active on one.
  public static func asked(_ request: ApiAdminRequest, users: [ApiAdminUser]) -> [ApiAdminUser] {
    let teamIds = Set((request.teams ?? []).map(\.id))
    return users.filter { user in
      if teamIds.isEmpty { return user.teams.isEmpty || user.teams.contains { $0.active } }
      return user.teams.contains { teamIds.contains($0.id) && $0.active }
    }
  }

  public static func answered(_ user: ApiAdminUser, request: ApiAdminRequest) -> Bool {
    (user.availabilityResponses ?? []).contains { $0.requestId == request.id && $0.completedAt != nil }
  }

  public static func note(_ user: ApiAdminUser, request: ApiAdminRequest) -> String? {
    let n = (user.availabilityResponses ?? []).first { $0.requestId == request.id }?.note?
      .trimmingCharacters(in: .whitespacesAndNewlines)
    return (n?.isEmpty ?? true) ? nil : n
  }

  /// (answered, asked) for the progress bar.
  public static func progress(_ request: ApiAdminRequest, users: [ApiAdminUser]) -> (done: Int, total: Int) {
    let asked = asked(request, users: users)
    return (asked.filter { answered($0, request: request) }.count, asked.count)
  }

  /// A request's title: its name, else its date range.
  public static func title(_ r: ApiAdminRequest, calendar: Calendar = .current) -> String {
    if let name = r.name?.trimmingCharacters(in: .whitespaces), !name.isEmpty { return name }
    return range(r, calendar: calendar)
  }

  public static func range(_ r: ApiAdminRequest, calendar: Calendar = .current) -> String {
    let f = RangeFormatter.shared.formatter(for: calendar)
    let a = f.string(from: r.startDate), b = f.string(from: r.endDate)
    return a == b ? a : "\(a) – \(b)"
  }

  /// `range` the old way, a new formatter per call: what Checks compares the
  /// kept formatter against.
  public static func freshRangeFormatter(_ calendar: Calendar) -> DateFormatter {
    let f = DateFormatter()
    f.calendar = calendar
    f.timeZone = calendar.timeZone
    f.locale = calendar.locale ?? .current
    f.setLocalizedDateFormatFromTemplate("MMM d")
    return f
  }

  /// "YYYY-MM-DD" in the given calendar, the body's date format.
  public static func ymd(_ date: Date, calendar: Calendar = .current) -> String {
    SetCalendar.ymd(date, calendar: calendar)
  }
}

/// The "MMM d" formatter `range` uses, kept between calls (2026-12-25): a new
/// one per row, with its template lookup, showed in the tab-swipe profile.
/// Rebuilt only when asked for another calendar, zone or language.
final class RangeFormatter: @unchecked Sendable {
  static let shared = RangeFormatter()

  private let lock = NSLock()
  private var key: String?
  private var kept: DateFormatter?

  func formatter(for calendar: Calendar) -> DateFormatter {
    let locale = calendar.locale ?? .current
    // Locale.current is rebuilt when the phone's language changes, so its
    // identifier in the key is enough to notice.
    let key = "\(calendar.identifier)|\(calendar.timeZone.identifier)|\(locale.identifier)"
    lock.lock()
    defer { lock.unlock() }
    if let kept, self.key == key { return kept }
    let fresh = AvailabilityRequests.freshRangeFormatter(calendar)
    self.key = key
    kept = fresh
    return fresh
  }
}

public struct NewAvailabilityRequest: Encodable, Sendable {
  public let name: String?
  public let startDate: String
  public let endDate: String
  public let teamIds: [String]
  public init(name: String?, startDate: String, endDate: String, teamIds: [String]) {
    self.name = name
    self.startDate = startDate
    self.endDate = endDate
    self.teamIds = teamIds
  }
}

extension APIClient {
  public func adminRequests(orgId: String) async throws -> [ApiAdminRequest] {
    try await send("GET", "/api/admin/availability-request", orgId: orgId)
  }

  public func createRequest(_ request: NewAvailabilityRequest, orgId: String) async throws {
    let _: Ignored = try await send("POST", "/api/admin/availability-request", body: request, orgId: orgId)
  }

  public func deleteRequest(id: String, orgId: String) async throws {
    let _: Ignored = try await send("DELETE", "/api/admin/availability-request/\(id)", orgId: orgId)
  }

  public func remindRequest(id: String, orgId: String) async throws {
    let _: Ignored = try await send("POST", "/api/admin/availability-request/\(id)/remind", orgId: orgId)
  }
}
