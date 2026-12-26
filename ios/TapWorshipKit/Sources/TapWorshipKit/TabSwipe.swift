// CGFloat comes from here on Apple systems and from Foundation on Linux, where
// the kit's checks run in CI.
#if canImport(CoreGraphics)
import CoreGraphics
#endif
import Foundation

/// The tab swipe's rules, kept apart from the view so the Checks can pin
/// them: which way a touch is going, and whether a finished one switches.
public enum TabSwipe {
  /// How far one direction must beat the other to be settled at once.
  public static let clearRatio: CGFloat = 1.5
  /// A touch still slanted after this much travel goes to whichever
  /// direction is ahead, so it never stays undecided.
  public static let settleDistance: CGFloat = 30
  /// A deliberate pull, or a shorter flick that would have carried this far.
  public static let distance: CGFloat = 90
  public static let flickDistance: CGFloat = 180
  /// Travel before a touch counts as moving at all.
  public static let minimumDistance: CGFloat = 12
  /// How far ahead a let-go's speed carries it, in seconds of that speed.
  public static let carry: CGFloat = 0.25

  /// Where a touch let go with `velocity` (points per second) would have
  /// come to rest: what a quick flick is judged by (`step`'s `predicted`).
  public static func predictedEnd(translation: CGSize, velocity: CGSize) -> CGSize {
    CGSize(width: translation.width + velocity.width * carry, height: translation.height + velocity.height * carry)
  }

  /// Whether a touch is a sideways swipe (true) or a scroll (false); nil
  /// while it's too short and slanted to say. It used to be decided on the
  /// first 12 points alone, and only a nearly level start counted, but a
  /// thumb swings in an arc: slanted starts were taken for scrolls and the
  /// swipe did nothing (Dylan 2026-12-25).
  /// `ended`: the finger has lifted, so it has to be one or the other.
  public static func isSideways(_ translation: CGSize, ended: Bool = false) -> Bool? {
    let dx = abs(translation.width), dy = abs(translation.height)
    if dx > dy * clearRatio { return true }
    if dy > dx * clearRatio { return false }
    if ended || hypot(dx, dy) >= settleDistance { return dx > dy }
    return nil
  }

  /// +1 for the next tab (finger moved left), -1 for the previous, nil if a
  /// sideways touch was too short to switch.
  public static func step(translation: CGSize, predicted: CGSize) -> Int? {
    guard abs(translation.width) >= distance || abs(predicted.width) >= flickDistance else { return nil }
    return translation.width < 0 ? 1 : -1
  }
}

/// Which sideways drags a row keeps for its own swipe actions. The other
/// direction does nothing on the row, so it switches tabs.
public enum RowSwipe: Sendable {
  /// Actions behind the leading edge: a drag to the right is the row's.
  case leading
  /// Actions behind the trailing edge: a drag to the left is the row's.
  case trailing
  /// Something that scrolls sideways itself (the team chips).
  case both

  public func owns(dx: CGFloat) -> Bool {
    switch self {
    case .leading: dx > 0
    case .trailing: dx < 0
    case .both: true
    }
  }
}
