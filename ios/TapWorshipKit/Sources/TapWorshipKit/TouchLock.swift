import Foundation

/// Touches are off on the pages while a tab swipe moves them, so letting go
/// never opens the row the finger started on, and nothing scrolls sideways
/// and down at once. The lock is NOT a switch that the swipe's end has to
/// remember to turn off: it lasts `hold` past the release, or `stillHold`
/// past the last movement while the page is still pulled aside (a finger
/// resting mid-swipe), and then lapses on its own. The old latch was cleared only when the pull's
/// return to 0 was seen; when that went missing the pages stayed dead while
/// the tab bar still worked (Dylan 2026-12-22: "just ignoring taps, i can
/// switch tabs tho at the bottom but not within admin").
public struct TouchLock: Sendable, Equatable {
  /// How long past the last movement (the release included) touches stay
  /// off: a Button fires on release, so it has to outlast that.
  public static let hold: TimeInterval = 0.2
  /// A finger resting mid-swipe keeps the lock this long: letting go after a
  /// pause still mustn't open the row. If the swipe's end is never seen, the
  /// pages come back after this at the latest.
  public static let stillHold: TimeInterval = 1.5

  public private(set) var lastMove: Date?
  /// The page was pulled aside at the last movement.
  public private(set) var pulled = false

  public init() {}

  /// The finger moved (`pulled` = the page is still aside), or let go
  /// (`pulled` false).
  public mutating func moved(at now: Date, pulled: Bool) {
    lastMove = now
    self.pulled = pulled
  }

  /// When it lapses (nil when it was never on), for scheduling the check.
  public var lapses: Date? { lastMove?.addingTimeInterval(pulled ? Self.stillHold : Self.hold) }

  /// Whether touches are off at `now`. Always false by `stillHold` after the
  /// last movement, whatever else did or didn't happen.
  public func isLocked(at now: Date) -> Bool {
    guard let lapses else { return false }
    return now < lapses
  }
}
