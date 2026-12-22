import Foundation

/// The rules for what a page shows while it reloads for another org (the
/// app's OrgSwitchCover draws them): pure, so they're checked.
public enum OrgSwitch {
  /// No wheel for an answer quicker than this: a blank beat, then the content.
  public static let delay = 0.2
  /// Once the wheel is up it stays at least this long, so it never flickers.
  public static let minimum = 0.4

  /// The content on screen belongs to another org than the one chosen.
  /// Before the first load (`shown` nil) the page's own placeholder is up.
  public static func isStale(chosen: String?, shown: String?) -> Bool {
    chosen != nil && shown != nil && chosen != shown
  }

  /// Whether a load's answer may be shown: only if its org is still the one
  /// chosen. Switching again mid-load drops the older answer.
  public static func accepts(answerFor org: String, chosen: String?) -> Bool {
    chosen == nil || chosen == org
  }

  public enum Cover: Equatable, Sendable { case none, blank, wheel }

  /// What covers the content `t` seconds after a switch, given when its
  /// answer arrived (nil = not yet).
  public static func cover(at t: Double, answeredAt answer: Double?) -> Cover {
    guard let answer else { return t < delay ? .blank : .wheel }
    if answer < delay { return t < answer ? .blank : .none }
    if t < delay { return .blank }
    return t < max(answer, delay + minimum) ? .wheel : .none
  }

  /// How much longer the wheel must stay, `shownFor` seconds after it came up.
  public static func holdLeft(shownFor: Double) -> Double { max(0, minimum - shownFor) }
}
