import Foundation

/// The Unavailabilities week view's layout, a port of the web's
/// lib/weekView.ts: each day's blocks positioned in hours, coloured by where
/// they came from, one block per moment (see `dayBlocks`).
public enum WeekView {
  /// Where a block came from; each draws in its own colour.
  public enum Kind: String, Sendable { case google, specific, recurring }

  public struct Block: Sendable, Equatable, Identifiable {
    public let id: String
    public let kind: Kind
    public var startMinute: Int
    public var endMinute: Int
    public var lane: Int
    public var lanes: Int
  }

  /// The view's hours: 6 AM to 10 PM, like the web.
  public static let viewStart = 6 * 60
  public static let viewEnd = 22 * 60

  /// The Sunday that starts `date`'s week, on `calendar`.
  public static func weekStart(_ date: Date, calendar: Calendar) -> Date {
    let day = calendar.startOfDay(for: date)
    let back = calendar.component(.weekday, from: day) - 1
    return calendar.date(byAdding: .day, value: -back, to: day) ?? day
  }

  public static func days(from start: Date, calendar: Calendar) -> [Date] {
    (0..<7).compactMap { calendar.date(byAdding: .day, value: $0, to: start) }
  }

  static func kind(_ e: ApiUnavailability) -> Kind {
    if e.fromGoogle == true { return .google }
    return e.type == .recurring ? .recurring : .specific
  }

  /// Which kind wins where blocks overlap: by hand, then weekly, then Google.
  public static let priority: [Kind] = [.specific, .recurring, .google]

  /// One day's blocks, positioned. App-only rule (Dylan 2026-12-11: side-by-
  /// side lanes were "too busy"): every moment shows at most ONE full-width
  /// block, the highest-priority kind covering it (by hand > weekly >
  /// Google). A lower kind keeps only the stretches nothing higher covers,
  /// and touching pieces of one kind join up. The web's lib/weekView.ts still
  /// draws lanes; this is a presentation choice for the phone.
  public static func dayBlocks(_ entries: [ApiUnavailability], on ymd: String, calendar: Calendar) -> [Block] {
    dayBlocks(Availability.blocks(on: ymd, in: entries, calendar: calendar))
  }

  /// The same, from the blocks already found on the day.
  public static func dayBlocks(_ hits: [ApiUnavailability]) -> [Block] {
    let spans = hits
      .map { e -> (kind: Kind, start: Int, end: Int) in
        let allDay = e.isAllDay
        return (
          kind(e),
          allDay ? 0 : (e.startMinute ?? 0),
          allDay ? Availability.fullDay : (e.endMinute ?? Availability.fullDay)
        )
      }
      .filter { $0.end > $0.start }
    // Every edge is where the winning kind can change.
    let edges = Array(Set(spans.flatMap { [$0.start, $0.end] })).sorted()
    var out: [Block] = []
    for (from, to) in zip(edges, edges.dropFirst()) {
      let covering = spans.filter { $0.start <= from && $0.end >= to }.map(\.kind)
      guard let winner = priority.first(where: covering.contains) else { continue }
      if var last = out.last, last.kind == winner, last.endMinute == from {
        last.endMinute = to
        out[out.count - 1] = last
      } else {
        out.append(Block(id: "\(winner.rawValue)-\(from)", kind: winner, startMinute: from, endMinute: to, lane: 0, lanes: 1))
      }
    }
    return out
  }

  /// The day's unavailable times as plain ranges, whatever kind each part
  /// is: what VoiceOver reads for a day.
  public static func busyRanges(_ blocks: [Block]) -> [(start: Int, end: Int)] {
    var out: [(start: Int, end: Int)] = []
    for b in blocks.sorted(by: { $0.startMinute < $1.startMinute }) {
      if let last = out.last, b.startMinute <= last.end {
        out[out.count - 1].end = max(last.end, b.endMinute)
      } else {
        out.append((b.startMinute, b.endMinute))
      }
    }
    return out
  }

  /// The blocks trimmed to the view's hours; ones wholly outside are dropped.
  /// Real times stay on the block; the drawn span is `top`/`bottom`.
  public static func clipped(_ blocks: [Block], from: Int = viewStart, to: Int = viewEnd) -> [(block: Block, top: Int, bottom: Int)] {
    blocks.compactMap { b in
      let top = max(b.startMinute, from)
      let bottom = min(b.endMinute, to)
      return bottom > top ? (b, top, bottom) : nil
    }
  }
}
