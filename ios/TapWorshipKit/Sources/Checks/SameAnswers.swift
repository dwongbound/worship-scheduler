import Foundation
import TapWorshipKit

// The fast paths against the plain versions they replaced (2026-12-25): the
// same answer for every day, block and date tried. The old code is kept here,
// word for word where it matters, as the reference.

private enum Plain {
  static func ymd(_ date: Date, _ calendar: Calendar) -> String {
    let c = calendar.dateComponents([.year, .month, .day], from: date)
    return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
  }

  static func recurringApplies(_ e: ApiUnavailability, on date: Date, ymd: String, _ calendar: Calendar) -> Bool {
    guard e.type == .recurring, let dow = e.dayOfWeek else { return false }
    guard calendar.component(.weekday, from: date) - 1 == dow else { return false }
    if let start = e.startDate, date < calendar.startOfDay(for: start) { return false }
    if let end = e.endDate, date > calendar.startOfDay(for: end) { return false }
    return !(e.exceptDates ?? []).contains(ymd)
  }

  static func datedApplies(_ e: ApiUnavailability, on date: Date, _ calendar: Calendar) -> Bool {
    guard e.type != .recurring, let start = e.startDate else { return false }
    return date >= calendar.startOfDay(for: start) && date <= calendar.startOfDay(for: e.endDate ?? start)
  }

  static func blocks(on ymd: String, in entries: [ApiUnavailability], _ calendar: Calendar) -> [ApiUnavailability] {
    guard let date = SetCalendar.date(ymd: ymd, calendar: calendar) else { return [] }
    return entries.filter {
      recurringApplies($0, on: date, ymd: ymd, calendar) || datedApplies($0, on: date, calendar)
    }
  }

  static func timed(_ entries: [ApiUnavailability], now: Date, _ calendar: Calendar) -> [String] {
    let today = calendar.startOfDay(for: now)
    return entries
      .filter { e in
        guard e.type != .recurring, !e.isAllDay, let start = e.startDate else { return false }
        return calendar.startOfDay(for: e.endDate ?? start) >= today
      }
      .sorted { ($0.startDate ?? .distantPast, $0.startMinute ?? 0, $0.id) < ($1.startDate ?? .distantPast, $1.startMinute ?? 0, $1.id) }
      .map(\.id)
  }
}

/// The same made-up blocks on every run, on and around `base`.
private func madeUpBlocks(_ count: Int, around base: Date) -> [ApiUnavailability] {
  var seed: UInt64 = 7
  func roll(_ n: Int) -> Int {
    seed = seed &* 6364136223846793005 &+ 1442695040888963407
    return Int((seed >> 33) % UInt64(n))
  }
  // Any minute of any day, not only midnights: a block entered elsewhere
  // starts partway through a day here.
  func moment() -> Date { base.addingTimeInterval(Double(roll(120 * 1440)) * 60) }
  return (0..<count).map { i in
    let start = moment()
    let end = roll(2) == 0 ? nil : start.addingTimeInterval(Double(roll(20 * 1440) - 1440) * 60)
    let allDay = roll(3) == 0
    let from = allDay ? 0 : roll(1200)
    return ApiUnavailability(
      id: "b\(i)", type: [.recurring, .specific, .specific, .dateRange][roll(4)], dayOfWeek: roll(9) == 0 ? nil : roll(7),
      startMinute: from, endMinute: allDay ? 1440 : from + roll(300),
      startDate: roll(8) == 0 ? nil : start, endDate: end,
      exceptDates: roll(3) == 0 ? ["2026-11-0\(1 + roll(9))", "2026-10-1\(roll(10))"] : nil, fromGoogle: roll(2) == 0
    )
  }
}

func checkSameAnswers() {
  section("fast paths give the plain versions' answers")

  // Zones whose clocks change at 2 AM, at midnight (a day with no 00:00), and never.
  for (zone, first) in [("America/Los_Angeles", "2026-10-01"), ("America/Havana", "2026-02-01"), ("Asia/Tokyo", "2026-10-01")] {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: zone)!
    let base = SetCalendar.date(ymd: first, calendar: calendar)!
    let entries = madeUpBlocks(200, around: base)
    var same = true, sameYmd = true, sameTap = true, sameFree = true, hits = 0
    // The old answer walked every day of every block. Not in Havana, where that
    // walk lost a block's last day once a missing midnight shifted it.
    let byHand = zone == "America/Havana" ? nil : Availability.allDayBlockedDays(entries, calendar: calendar)
    for offset in -5..<150 {
      let date = calendar.startOfDay(for: calendar.date(byAdding: .day, value: offset, to: base)!)
      let ymd = Plain.ymd(date, calendar)
      sameYmd = sameYmd && SetCalendar.ymd(date, calendar: calendar) == ymd
      let old = Plain.blocks(on: ymd, in: entries, calendar)
      hits += old.count
      same = same && Availability.blocks(on: ymd, in: entries, calendar: calendar) == old
        && Availability.isRepeating(entries, on: ymd, calendar: calendar) == old.contains { $0.type == .recurring }
      sameTap = sameTap && Availability.tapBlocks(entries, on: ymd, calendar: calendar) == !(byHand?.contains(ymd) ?? old.contains { $0.type != .recurring && $0.isAllDay })
      let oldIDs = Set(old.map(\.id))
      let freed = Availability.applyingTap(entries, on: ymd, block: false, calendar: calendar)
      sameFree = sameFree && freed.count == entries.filter { $0.type == .recurring || !oldIDs.contains($0.id) }.count
        && Availability.blocks(on: ymd, in: freed, calendar: calendar).isEmpty
    }
    check("\(zone): blocks and repeats on 155 days", same && hits > 500)
    check("\(zone): ymd", sameYmd)
    check("\(zone): what a tap does", sameTap)
    check("\(zone): freeing a day", sameFree)
    let now = base.addingTimeInterval(50 * 86_400 + 40_000)
    check("\(zone): part-day list", Availability.timedBlocks(entries, now: now, calendar: calendar).map(\.id) == Plain.timed(entries, now: now, calendar))
  }

  let plain = ISO8601DateFormatter(), whole = ISO8601DateFormatter()
  plain.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  func old(_ text: String) -> Date? { plain.date(from: text) ?? whole.date(from: text) }
  var sameDates = true
  for i in 0..<4000 {
    // Every few days from 1900 to 2100, at an odd time, to the millisecond.
    let date = Date(timeIntervalSince1970: -2_208_988_800 + Double(i) * 1_577_923.217)
    let text = plain.string(from: date)
    sameDates = sameDates && old(text) != nil && TapWorship.parseISO8601(text) == old(text)
  }
  check("4,000 dates read as the formatter reads them", sameDates)
  check("so do other spellings, and impossible dates", [
    "2028-02-29T23:59:59Z", "2027-02-29T00:00:00.000Z", "2027-13-01T00:00:00Z", "2027-01-01T24:00:00Z", "2027-01-01T00:00:60Z",
    "2027-01-01T02:00:00+02:00", "2027-01-01T00:00:00.00Z", "2027-01-01 00:00:00Z", "", "20270101T000000Z", "2027-0a-01T00:00:00Z",
    "1582-10-10T00:00:00.000Z", "0001-01-01T00:00:00.000Z",
  ].allSatisfy { TapWorship.parseISO8601($0) == old($0) })

  // Kept answers (2026-12-25) against asking afresh every time.
  check("the remembered 24-hour answer is the phone's", Availability.phoneUses24Hour == Availability.readPhoneUses24Hour())
  NotificationCenter.default.post(name: NSLocale.currentLocaleDidChangeNotification, object: nil)
  check("and still is after a locale change", Availability.phoneUses24Hour == Availability.readPhoneUses24Hour())
  var sameRanges = true
  for (zone, locale) in [("America/Los_Angeles", "en_US"), ("Asia/Tokyo", "ja_JP"), ("America/Los_Angeles", "fr_FR"), ("Asia/Tokyo", "en_US")] {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: zone)!
    calendar.locale = Locale(identifier: locale)
    let fresh = AvailabilityRequests.freshRangeFormatter(calendar)
    for i in 0..<40 {
      let start = Date(timeIntervalSince1970: 1_790_000_000 + Double(i) * 700_000)
      let end = start.addingTimeInterval(Double(i % 4) * 2_000_000)
      let iso = ISO8601DateFormatter()
      let json = #"{"id":"r","startDate":"\#(iso.string(from: start))","endDate":"\#(iso.string(from: end))","createdAt":"\#(iso.string(from: start))"}"#
      guard let r = try? TapWorship.makeDecoder().decode(ApiAdminRequest.self, from: Data(json.utf8)) else { sameRanges = false; continue }
      let a = fresh.string(from: start), b = fresh.string(from: end)
      sameRanges = sameRanges && AvailabilityRequests.range(r, calendar: calendar) == (a == b ? a : "\(a) – \(b)")
    }
  }
  check("request ranges match a new formatter's, across zones and languages", sameRanges)

  check("clock words match the old format strings", (0...1440).allSatisfy { m in
    let h = m % 1440 / 60, min = m % 60, h12 = h % 12 == 0 ? 12 : h % 12, half = h < 12 ? "AM" : "PM"
    return Availability.timeLabel(m, twentyFourHour: true) == String(format: "%02d:%02d", h, min)
      && Availability.timeLabel(m, twentyFourHour: false) == (min == 0 ? "\(h12) \(half)" : String(format: "%d:%02d", h12, min) + " \(half)")
  })
}
