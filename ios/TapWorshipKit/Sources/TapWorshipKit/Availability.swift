import Foundation

// The Availability tab: GET /api/availability and the writes around it.
// Mirrors lib/availability.ts, so a day reads the same on the phone and the
// web. Every rule here takes the `Calendar` to judge days in: the server
// stores a block's dates as midnight on the APP's clock (lib/appTz.ts), so the
// app passes a calendar pinned to that zone, not the phone's.

public enum UnavailabilityType: String, Codable, Sendable {
  case recurring = "RECURRING"
  case specific = "SPECIFIC"
  /// Legacy: a run of whole days with no time window.
  case dateRange = "DATE_RANGE"
}

public struct ApiUnavailability: Codable, Hashable, Identifiable, Sendable {
  public let id: String
  public let type: UnavailabilityType
  /// 0 = Sunday. Recurring rules only.
  public let dayOfWeek: Int?
  /// Minutes from midnight. nil start = 0, nil end = the whole day.
  public let startMinute: Int?
  public let endMinute: Int?
  /// A dated block's first day; on a recurring rule, the first day it repeats.
  public let startDate: Date?
  public let endDate: Date?
  /// "YYYY-MM-DD" days a recurring rule skips.
  public let exceptDates: [String]?
  public let requestId: String?
  public let fromGoogle: Bool?
  public let note: String?

  public init(
    id: String, type: UnavailabilityType, dayOfWeek: Int? = nil,
    startMinute: Int? = nil, endMinute: Int? = nil,
    startDate: Date? = nil, endDate: Date? = nil, exceptDates: [String]? = nil,
    requestId: String? = nil, fromGoogle: Bool? = nil, note: String? = nil
  ) {
    self.id = id
    self.type = type
    self.dayOfWeek = dayOfWeek
    self.startMinute = startMinute
    self.endMinute = endMinute
    self.startDate = startDate
    self.endDate = endDate
    self.exceptDates = exceptDates
    self.requestId = requestId
    self.fromGoogle = fromGoogle
    self.note = note
  }

  /// Covers the whole day: 0 → 24:00, or a legacy range (which has no window).
  public var isAllDay: Bool {
    type == .dateRange || ((startMinute ?? 0) <= 0 && (endMinute ?? Availability.fullDay) >= Availability.fullDay)
  }
}

/// An admin's ask for availability over a window of dates.
public struct ApiAvailabilityRequest: Codable, Hashable, Identifiable, Sendable {
  public let id: String
  public let name: String?
  public let startDate: Date
  public let endDate: Date
  public let orgId: String
  public let createdAt: Date
  public let org: ApiOrgRef?

  public init(id: String, name: String? = nil, startDate: Date, endDate: Date, orgId: String, createdAt: Date, org: ApiOrgRef? = nil) {
    self.id = id
    self.name = name
    self.startDate = startDate
    self.endDate = endDate
    self.orgId = orgId
    self.createdAt = createdAt
    self.org = org
  }
}

/// My answer to one request. A row with `completedAt` = submitted.
public struct ApiAvailabilityResponse: Codable, Hashable, Sendable {
  public let requestId: String
  public let completedAt: Date?
  public let edited: Bool?
  public let note: String?

  public init(requestId: String, completedAt: Date? = nil, edited: Bool? = nil, note: String? = nil) {
    self.requestId = requestId
    self.completedAt = completedAt
    self.edited = edited
    self.note = note
  }
}

public struct ApiAvailability: Codable, Hashable, Sendable {
  public let entries: [ApiUnavailability]
  public let requests: [ApiAvailabilityRequest]
  public let responses: [ApiAvailabilityResponse]

  public init(entries: [ApiUnavailability], requests: [ApiAvailabilityRequest], responses: [ApiAvailabilityResponse]) {
    self.entries = entries
    self.requests = requests
    self.responses = responses
  }

  public static let empty = ApiAvailability(entries: [], requests: [], responses: [])
}

/// One weekly block to add. Dates are "YYYY-MM-DD"; nil = open-ended.
public struct WeeklyBlockInput: Codable, Hashable, Sendable {
  public let dayOfWeek: Int
  public let startMinute: Int
  public let endMinute: Int
  public let startDate: String?
  public let endDate: String?

  public init(dayOfWeek: Int, startMinute: Int, endMinute: Int, startDate: String? = nil, endDate: String? = nil) {
    self.dayOfWeek = dayOfWeek
    self.startMinute = startMinute
    self.endMinute = endMinute
    self.startDate = startDate
    self.endDate = endDate
  }
}

public enum Availability {
  /// A day with no time window on it is "all day": 24h in minutes.
  public static let fullDay = 24 * 60

  /// How much of a day is blocked. Full wins when both kinds land on it.
  public enum Level: String, Sendable { case full, partial }

  static func day(_ date: Date, calendar: Calendar) -> Date { calendar.startOfDay(for: date) }

  /// One day ready to be compared with blocks: its midnight, the next day's,
  /// and its weekday, worked out once. A block's own dates are then compared
  /// as they are: asking the calendar for each block's day made one month
  /// grid take tens of thousands of calendar calls.
  struct DayWindow {
    let ymd: String
    let start: Date
    let next: Date
    /// 0 = Sunday, the server's way (Foundation's is 1 = Sunday).
    let weekday: Int

    /// `start` is the day's midnight in `calendar`.
    init(start: Date, ymd: String, calendar: Calendar) {
      self.ymd = ymd
      self.start = start
      next = day(calendar.date(byAdding: .day, value: 1, to: start) ?? start, calendar: calendar)
      weekday = calendar.component(.weekday, from: start) - 1
    }

    init?(ymd: String, calendar: Calendar) {
      guard let start = SetCalendar.date(ymd: ymd, calendar: calendar) else { return nil }
      self.init(start: start, ymd: ymd, calendar: calendar)
    }

    /// Is this day on or after the day `date` falls on?
    func isOnOrAfter(_ date: Date) -> Bool { date < next }
    /// Is this day on or before the day `date` falls on?
    func isOnOrBefore(_ date: Date) -> Bool { date >= start }
  }

  /// Does this weekly rule fire on `day`?
  static func recurringApplies(_ e: ApiUnavailability, on day: DayWindow) -> Bool {
    guard e.type == .recurring, e.dayOfWeek == day.weekday else { return false }
    if let start = e.startDate, !day.isOnOrAfter(start) { return false }
    if let end = e.endDate, !day.isOnOrBefore(end) { return false }
    // A date freed from the calendar is a hole in the pattern, not its end.
    return !(e.exceptDates ?? []).contains(day.ymd)
  }

  /// Does this dated block (one day or a range) cover `day`?
  static func datedApplies(_ e: ApiUnavailability, on day: DayWindow) -> Bool {
    guard e.type != .recurring, let start = e.startDate else { return false }
    return day.isOnOrAfter(start) && day.isOnOrBefore(e.endDate ?? start)
  }

  static func blocks(on day: DayWindow, in entries: [ApiUnavailability]) -> [ApiUnavailability] {
    entries.filter { recurringApplies($0, on: day) || datedApplies($0, on: day) }
  }

  /// The blocks that land on one day, weekly and dated alike.
  public static func blocks(on ymd: String, in entries: [ApiUnavailability], calendar: Calendar) -> [ApiUnavailability] {
    guard let day = DayWindow(ymd: ymd, calendar: calendar) else { return [] }
    return blocks(on: day, in: entries)
  }

  /// lib/availability.ts dayBlockLevel, from the blocks already found on a day.
  public static func level(of hits: [ApiUnavailability]) -> Level? {
    if hits.isEmpty { return nil }
    return hits.contains(where: \.isAllDay) ? .full : .partial
  }

  public static func level(_ entries: [ApiUnavailability], on ymd: String, calendar: Calendar) -> Level? {
    level(of: blocks(on: ymd, in: entries, calendar: calendar))
  }

  /// Does a WEEKLY repeat cover this day? Marked on its own: the repeat goes
  /// on next week, which a block made by hand doesn't.
  public static func isRepeating(_ entries: [ApiUnavailability], on ymd: String, calendar: Calendar) -> Bool {
    blocks(on: ymd, in: entries, calendar: calendar).contains { $0.type == .recurring }
  }

  /// The days an all-day DATED block covers: the ones a tap CLEARS instead of
  /// blocking. Weekly rules deliberately don't count, so a day that's red from
  /// a repeat alone still takes a dated block on the first tap.
  public static func allDayBlockedDays(_ entries: [ApiUnavailability], calendar: Calendar) -> Set<String> {
    var days = Set<String>()
    for e in entries where e.type != .recurring && e.isAllDay {
      guard let start = e.startDate else { continue }
      var cursor = day(start, calendar: calendar)
      let last = day(e.endDate ?? start, calendar: calendar)
      // A runaway range would be a server bug; never spin on one.
      var guardrail = 0
      while cursor <= last, guardrail < 3660 {
        days.insert(SetCalendar.ymd(cursor, calendar: calendar))
        guard let next = calendar.date(byAdding: .day, value: 1, to: cursor) else { break }
        cursor = next
        guardrail += 1
      }
    }
    return days
  }

  /// What a tap on a day does: block it all day, unless a dated all-day block
  /// is already there, in which case the tap frees it.
  public static func tapBlocks(_ entries: [ApiUnavailability], on ymd: String, calendar: Calendar) -> Bool {
    tapBlocks(over: blocks(on: ymd, in: entries, calendar: calendar))
  }

  /// The same, from the blocks already found on the day.
  public static func tapBlocks(over hits: [ApiUnavailability]) -> Bool {
    !hits.contains { $0.type != .recurring && $0.isAllDay }
  }

  /// The entries as they'd read right after a tap, so the grid can answer
  /// before the server does. The reload afterwards is still the truth.
  public static func applyingTap(_ entries: [ApiUnavailability], on ymd: String, block: Bool, calendar: Calendar) -> [ApiUnavailability] {
    guard let day = DayWindow(ymd: ymd, calendar: calendar) else { return entries }
    if block {
      return entries + [ApiUnavailability(id: "local-\(ymd)", type: .specific, startMinute: 0, endMinute: fullDay, startDate: day.start)]
    }
    return entries.compactMap { e in
      if e.type == .recurring {
        guard recurringApplies(e, on: day) else { return e }
        return ApiUnavailability(
          id: e.id, type: e.type, dayOfWeek: e.dayOfWeek, startMinute: e.startMinute, endMinute: e.endMinute,
          startDate: e.startDate, endDate: e.endDate, exceptDates: (e.exceptDates ?? []) + [ymd],
          requestId: e.requestId, fromGoogle: e.fromGoogle, note: e.note
        )
      }
      // A multi-day block loses more than this day here; the reload restores
      // the days that survive.
      return datedApplies(e, on: day) ? nil : e
    }
  }

  // MARK: Requests

  /// Each org's active request: its most recent one.
  public static func activeRequests(_ requests: [ApiAvailabilityRequest]) -> [ApiAvailabilityRequest] {
    var seen = Set<String>()
    return requests
      .sorted { $0.createdAt > $1.createdAt }
      .filter { seen.insert($0.orgId).inserted }
  }

  public static func isSubmitted(_ request: ApiAvailabilityRequest, responses: [ApiAvailabilityResponse]) -> Bool {
    responses.contains { $0.requestId == request.id && $0.completedAt != nil }
  }

  /// The active requests I still owe an answer to.
  public static func owed(_ availability: ApiAvailability) -> [ApiAvailabilityRequest] {
    activeRequests(availability.requests).filter { !isSubmitted($0, responses: availability.responses) }
  }

  /// Every blocked day inside a request's window, in order: what the submit
  /// sheet lists so the person sees what they're about to send.
  public static func blockedDays(
    _ entries: [ApiUnavailability], from: Date, to: Date, calendar: Calendar
  ) -> [(ymd: String, date: Date, level: Level)] {
    var out: [(ymd: String, date: Date, level: Level)] = []
    var cursor = day(from, calendar: calendar)
    let last = day(to, calendar: calendar)
    var guardrail = 0
    while cursor <= last, guardrail < 3660 {
      let ymd = SetCalendar.ymd(cursor, calendar: calendar)
      let today = DayWindow(start: cursor, ymd: ymd, calendar: calendar)
      if let level = level(of: blocks(on: today, in: entries)) { out.append((ymd, cursor, level)) }
      guard let next = calendar.date(byAdding: .day, value: 1, to: cursor) else { break }
      cursor = next
      guardrail += 1
    }
    return out
  }

  /// Every day from `start` through `end`, as "YYYY-MM-DD" on `calendar`.
  /// Empty when the range runs backwards; capped so a slip can't spin.
  public static func ymds(from start: Date, through end: Date, calendar: Calendar, limit: Int = 366) -> [String] {
    var out: [String] = []
    var cursor = day(start, calendar: calendar)
    let last = day(end, calendar: calendar)
    while cursor <= last, out.count < limit {
      out.append(SetCalendar.ymd(cursor, calendar: calendar))
      guard let next = calendar.date(byAdding: .day, value: 1, to: cursor) else { break }
      cursor = next
    }
    return out
  }

  /// The most days one "Dates" block may cover from the app (a part-day
  /// range is one write per day).
  public static let maxRangeDays = 60

  /// Why a date range can't be saved yet, or nil when it can.
  public static func rangeProblem(from start: Date, through end: Date, startMinute: Int, endMinute: Int, calendar: Calendar) -> String? {
    if day(end, calendar: calendar) < day(start, calendar: calendar) { return "The last day has to be on or after the first." }
    if ymds(from: start, through: end, calendar: calendar, limit: maxRangeDays + 1).count > maxRangeDays {
      return "Pick \(maxRangeDays) days or fewer at a time."
    }
    if startMinute >= endMinute { return "The end time has to be after the start." }
    return nil
  }

  /// A stretch of back-to-back days blocked the same way: how the submit
  /// sheet reads a long list ("Nov 12 – Nov 14 · All day").
  public struct BlockedRun: Sendable, Equatable {
    public let first: Date
    public let last: Date
    public let level: Level
    public let days: Int
  }

  /// Folds an ordered day list (from `blockedDays`) into runs.
  public static func runs(_ days: [(ymd: String, date: Date, level: Level)], calendar: Calendar) -> [BlockedRun] {
    var out: [BlockedRun] = []
    for d in days {
      if let prev = out.last, prev.level == d.level,
         let next = calendar.date(byAdding: .day, value: 1, to: day(prev.last, calendar: calendar)),
         SetCalendar.ymd(next, calendar: calendar) == d.ymd {
        out[out.count - 1] = BlockedRun(first: prev.first, last: d.date, level: d.level, days: prev.days + 1)
      } else {
        out.append(BlockedRun(first: d.date, last: d.date, level: d.level, days: 1))
      }
    }
    return out
  }

  /// One day's blocks for the day drawer: all-day ones first, then by time.
  public static func dayDetails(_ entries: [ApiUnavailability], on ymd: String, calendar: Calendar) -> [ApiUnavailability] {
    blocks(on: ymd, in: entries, calendar: calendar).sorted {
      ($0.isAllDay ? 0 : 1, $0.startMinute ?? 0, $0.id) < ($1.isAllDay ? 0 : 1, $1.startMinute ?? 0, $1.id)
    }
  }

  // MARK: Words

  public static let dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]

  /// Whether the phone shows a 24-hour clock (Settings › General › Date &
  /// Time, or a region that uses one): every hand-built time follows it,
  /// like the system's own formatters do.
  ///
  /// Remembered (2026-12-25): asking builds an ICU pattern generator, which
  /// showed in the tab-swipe profile, and every grid and row asked again on
  /// every draw. Forgotten when the phone's locale or clock setting changes.
  public static var phoneUses24Hour: Bool { HourCycleCache.shared.uses24Hour }

  /// The answer `phoneUses24Hour` remembers, worked out the slow way.
  public static func readPhoneUses24Hour() -> Bool {
    !(DateFormatter.dateFormat(fromTemplate: "j", options: 0, locale: .current) ?? "a").contains("a")
  }

  /// "6 PM", "6:30 PM", "12 AM"; on a 24-hour phone "18:00", "09:30",
  /// "00:00". 1440 reads as midnight.
  public static func timeLabel(_ minutes: Int, twentyFourHour: Bool = phoneUses24Hour) -> String {
    let m = ((minutes % fullDay) + fullDay) % fullDay
    let hour24 = m / 60
    let minute = m % 60
    if twentyFourHour { return "\(SetCalendar.padded(hour24)):\(SetCalendar.padded(minute))" }
    let hour12 = hour24 % 12 == 0 ? 12 : hour24 % 12
    let suffix = hour24 < 12 ? "AM" : "PM"
    return minute == 0 ? "\(hour12) \(suffix)" : "\(hour12):\(SetCalendar.padded(minute)) \(suffix)"
  }

  /// "All day" or "6 PM – 9 PM".
  public static func windowLabel(_ e: ApiUnavailability) -> String {
    if e.isAllDay { return "All day" }
    // Asked once for both times: finding out takes longer than writing them.
    let clock = phoneUses24Hour
    return "\(timeLabel(e.startMinute ?? 0, twentyFourHour: clock)) – \(timeLabel(e.endMinute ?? fullDay, twentyFourHour: clock))"
  }

  /// The weekly rules, Sunday first, earliest window first.
  public static func weeklyRules(_ entries: [ApiUnavailability]) -> [ApiUnavailability] {
    entries
      .filter { $0.type == .recurring && $0.dayOfWeek != nil }
      .sorted { ($0.dayOfWeek ?? 0, $0.startMinute ?? 0, $0.id) < ($1.dayOfWeek ?? 0, $1.startMinute ?? 0, $1.id) }
  }

  /// "Every Tuesday".
  public static func weeklyTitle(_ e: ApiUnavailability) -> String {
    guard let dow = e.dayOfWeek, dayNames.indices.contains(dow) else { return "Every week" }
    return "Every \(dayNames[dow])"
  }

  /// Dated blocks that only cover part of a day and haven't passed: the ones
  /// the grid can only show as an amber dot.
  public static func timedBlocks(_ entries: [ApiUnavailability], now: Date, calendar: Calendar) -> [ApiUnavailability] {
    let today = day(now, calendar: calendar)
    return entries
      .filter { e in
        guard e.type != .recurring, !e.isAllDay, let start = e.startDate else { return false }
        // `today` is a midnight, so this says "ends today or later".
        return (e.endDate ?? start) >= today
      }
      .sorted { ($0.startDate ?? .distantPast, $0.startMinute ?? 0, $0.id) < ($1.startDate ?? .distantPast, $1.startMinute ?? 0, $1.id) }
  }

  /// Why a weekly block can't be saved yet, or nil when it can.
  public static func weeklyProblem(days: Set<Int>, startMinute: Int, endMinute: Int) -> String? {
    if days.isEmpty { return "Pick at least one day." }
    if startMinute >= endMinute { return "The end time has to be after the start." }
    return nil
  }
}

extension APIClient {
  public func availability() async throws -> ApiAvailability {
    try await send("GET", "/api/availability")
  }

  /// Paint (`blocked`) or free a run of whole days. Dates are "YYYY-MM-DD".
  public func blockDays(start: String, end: String, blocked: Bool) async throws {
    struct Body: Encodable { let start: String; let end: String; let blocked: Bool }
    let _: Ignored = try await send("POST", "/api/availability/block-days", body: Body(start: start, end: end, blocked: blocked))
  }

  public func addWeekly(_ blocks: [WeeklyBlockInput]) async throws {
    struct Body: Encodable { let type = "RECURRING"; let blocks: [WeeklyBlockInput] }
    let _: Ignored = try await send("POST", "/api/availability", body: Body(blocks: blocks))
  }

  /// Block part of one day. `requestId` ties it to the request it answers.
  public func addTimed(date: String, startMinute: Int, endMinute: Int, requestId: String? = nil) async throws {
    struct Window: Encodable { let startMinute: Int; let endMinute: Int }
    struct Body: Encodable { let type = "SPECIFIC"; let date: String; let windows: [Window]; let requestId: String? }
    let _: Ignored = try await send(
      "POST", "/api/availability",
      body: Body(date: date, windows: [Window(startMinute: startMinute, endMinute: endMinute)], requestId: requestId)
    )
  }

  public func deleteAvailability(_ id: String) async throws {
    let _: Ignored = try await send("DELETE", "/api/availability/\(id)")
  }

  /// Submit my availability for a request, or take the submit back. A nil
  /// note leaves the stored one alone, which is how un-submitting keeps it.
  public func toggleAvailabilityComplete(requestId: String, note: String? = nil) async throws {
    struct Body: Encodable { let requestId: String; let note: String? }
    let _: Ignored = try await send("POST", "/api/availability/complete", body: Body(requestId: requestId, note: note))
  }
}

extension Availability {
  /// The Availabilities tab's top-right request menu: requests grouped by org,
  /// orgs in the order their first request appears, for one section each.
  public static func requestsByOrg(_ requests: [ApiAvailabilityRequest]) -> [(org: String, requests: [ApiAvailabilityRequest])] {
    var order: [String] = []
    var groups: [String: [ApiAvailabilityRequest]] = [:]
    for r in requests {
      let key = r.org?.name ?? "Requests"
      if groups[key] == nil { order.append(key) }
      groups[key, default: []].append(r)
    }
    return order.map { ($0, groups[$0] ?? []) }
  }
}

extension Availability {
  /// A request as the header's short label: its months ("Jan – Feb", or
  /// "Jan" when it sits in one), short enough to never crowd the title.
  public static func shortRange(_ r: ApiAvailabilityRequest, calendar: Calendar) -> String {
    // A calendar with no locale names months "M1"…"M12": fall back to the
    // phone's own language.
    var calendar = calendar
    // (A bare Calendar(identifier:) reports an empty root locale, not nil.)
    if (calendar.locale?.identifier ?? "").isEmpty { calendar.locale = .current }
    let symbols = calendar.shortStandaloneMonthSymbols
    let a = calendar.component(.month, from: r.startDate)
    let b = calendar.component(.month, from: r.endDate)
    let y1 = calendar.component(.year, from: r.startDate)
    let y2 = calendar.component(.year, from: r.endDate)
    // The year once, at the end; both when the range crosses New Year.
    if y1 != y2 { return "\(symbols[a - 1]) \(y1) – \(symbols[b - 1]) \(y2)" }
    return a == b ? "\(symbols[a - 1]) \(y2)" : "\(symbols[a - 1]) – \(symbols[b - 1]) \(y2)"
  }
}

/// Holds `Availability.phoneUses24Hour` until the locale changes. Turning the
/// 24-hour switch on in Settings posts the same notification as a region
/// change, so one observer covers both.
final class HourCycleCache: @unchecked Sendable {
  static let shared = HourCycleCache()

  private let lock = NSLock()
  private var cached: Bool?
  private var observer: NSObjectProtocol?

  private init() {
    observer = NotificationCenter.default.addObserver(
      forName: NSLocale.currentLocaleDidChangeNotification, object: nil, queue: nil
    ) { [weak self] _ in self?.forget() }
  }

  var uses24Hour: Bool {
    lock.lock()
    defer { lock.unlock() }
    if let cached { return cached }
    let fresh = Availability.readPhoneUses24Hour()
    cached = fresh
    return fresh
  }

  func forget() {
    lock.lock()
    cached = nil
    lock.unlock()
  }
}
