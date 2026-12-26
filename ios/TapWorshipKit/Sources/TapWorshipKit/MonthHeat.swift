import Foundation

/// How one day reads on the Availabilities month heatmap (Dylan 2026-12-22:
/// "more heatmappy but still conveying same information and color"):
/// free, part of the day in three steps of orange, or all day in red.
///
/// The step is how much of the WEEK GRID'S hours (6 AM – 10 PM) is blocked,
/// with overlapping blocks merged first so no hour counts twice. Any block
/// at all is at least step 1, so a day with something on it never reads as
/// free, even one blocked only at 11 PM.
public enum MonthHeat: Equatable, Sendable {
  case free
  case partial(step: Int)
  case full

  /// The partial steps the legend shows.
  public static let steps = 3

  /// How a merged list of busy ranges fills [from, to): 0...1.
  public static func coverage(_ ranges: [(start: Int, end: Int)], from: Int = WeekView.viewStart, to: Int = WeekView.viewEnd) -> Double {
    guard to > from else { return 0 }
    let covered = ranges.reduce(0) { sum, r in sum + max(0, min(r.end, to) - max(r.start, from)) }
    return min(1, Double(covered) / Double(to - from))
  }

  /// A coverage as a step: up to a third is 1, up to two thirds 2, more 3.
  public static func step(coverage: Double) -> Int {
    if coverage <= 1.0 / 3 { return 1 }
    if coverage <= 2.0 / 3 { return 2 }
    return 3
  }

  /// One day's heat from all of the person's blocks.
  public static func of(_ entries: [ApiUnavailability], on ymd: String, calendar: Calendar) -> MonthHeat {
    of(Availability.blocks(on: ymd, in: entries, calendar: calendar))
  }

  /// The same, from the blocks already found on the day.
  public static func of(_ hits: [ApiUnavailability]) -> MonthHeat {
    switch Availability.level(of: hits) {
    case nil: return .free
    case .full: return .full
    case .partial:
      let ranges = WeekView.busyRanges(WeekView.dayBlocks(hits))
      return .partial(step: step(coverage: coverage(ranges)))
    }
  }
}
