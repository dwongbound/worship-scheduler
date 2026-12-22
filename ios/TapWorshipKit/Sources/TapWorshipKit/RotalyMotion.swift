import Foundation

// Where every piece of the Rotaly wordmark is at a given moment, as plain
// numbers. The views only draw what these say, so the timing can be checked
// without a screen. Distances are in the wordmark's own units (RotalyArtwork).

/// The launch animation: the wheel's four quarters fly in and lock into a
/// ring, the ring rolls left into its place as the "o", and the letters slide
/// out from behind it.
public enum LaunchMotion {
  /// When the word has all but landed: the moment for the haptic tap.
  public static let landed = 1.3
  /// How long the animation holds the screen before it starts to leave.
  public static let duration = 1.7
  /// Leaving: the word's glide to its place on the sign-in page.
  public static let glide = 0.5
  /// Leaving: the fade of everything else (and of the word, with no glide).
  public static let fade = 0.4
  /// With Reduce Motion the still word holds this long instead.
  public static let stillDuration = 1.1

  /// One piece's shift from its resting place, and how solid it is (0-1).
  public struct Piece: Equatable, Sendable {
    public var dx: Double
    public var dy: Double
    public var opacity: Double
    public init(dx: Double, dy: Double, opacity: Double) {
      self.dx = dx
      self.dy = dy
      self.opacity = opacity
    }
  }

  /// Everything at one moment.
  public struct Frame: Equatable, Sendable {
    /// The wheel's quarters, in RotalyArtwork.quarters order, shifted before
    /// the wheel's own move, size and turn are applied.
    public var quarters: [Piece]
    /// The wheel's shift from its place in the word.
    public var markDX: Double
    public var markDY: Double
    /// The wheel's size (1 = as in the word) and turn, both about its middle.
    public var markScale: Double
    public var markDegrees: Double
    /// The letters, in RotalyArtwork.letters order.
    public var letters: [Piece]
  }

  /// The word at rest: what Reduce Motion shows, and where `frame` ends up.
  public static let settled = frame(at: duration)

  /// The middle of the word, where the wheel starts before it rolls aside.
  private static let wordCenter = (x: 1387.5, y: -268.0)
  /// Which way each quarter flies in from: out along its own diagonal.
  private static let directions: [(x: Double, y: Double)] = [(-1, -1), (1, -1), (-1, 1), (1, 1)]
  /// The quarters arrive one after another; the amber one (top right) last.
  private static let quarterDelays = [0.0, 0.24, 0.08, 0.16]

  /// The pieces `t` seconds after the animation starts.
  public static func frame(at t: Double) -> Frame {
    // 1. The quarters fly in while the forming ring turns a quarter turn.
    let quarters = directions.indices.map { i -> Piece in
      let progress = unit((t - 0.05 - quarterDelays[i]) / 0.38)
      let away = (1 - easeOutBack(progress)) * 130
      return Piece(dx: directions[i].x * away, dy: directions[i].y * away, opacity: unit(progress * 3))
    }
    let forming = -90 * (1 - easeOut(unit((t - 0.05) / 0.6)))

    // 2. The ring rolls left and shrinks into its place as the "o".
    let rolled = easeInOut(unit((t - 0.62) / 0.45))
    let center = RotalyArtwork.markCenter

    // 3. The letters slide out from behind it: r to the left, the rest to
    //    the right, one after another.
    let letters = RotalyArtwork.letters.indices.map { i -> Piece in
      let start = i == 0 ? 0.96 : 0.92 + 0.05 * Double(i)
      let progress = easeOut(unit((t - start) / 0.34))
      let from = i == 0 ? 90.0 : -110.0
      return Piece(dx: from * (1 - progress), dy: 0, opacity: progress)
    }

    return Frame(
      quarters: quarters,
      markDX: (wordCenter.x - center.x) * (1 - rolled),
      markDY: (wordCenter.y - center.y) * (1 - rolled),
      markScale: 2.1 - 1.1 * rolled,
      markDegrees: forming - 360 * rolled,
      letters: letters
    )
  }

  /// How far the leaving has got (0-1) `seconds` after it began, eased, for
  /// a part of it that takes `length`.
  public static func leaving(_ seconds: Double, over length: Double) -> Double {
    easeInOut(unit(seconds / length))
  }
}

/// The loading spinner: the wheel turning in quarter steps, a short rest
/// after each, so the amber quarter visits every corner.
public enum SpinnerMotion {
  /// One step: the turn, then the rest.
  public static let beat = 0.6
  private static let turn = 0.45
  /// The quarters in the order a clockwise turn visits them, starting from
  /// the amber one (top right, bottom right, bottom left, top left).
  private static let clockwise = [1, 3, 2, 0]

  /// The wheel's turn, in degrees, `t` seconds in.
  public static func degrees(at t: Double) -> Double {
    let step = (t / beat).rounded(.down)
    let within = unit((t - step * beat) / turn)
    return 90 * (step + easeInOut(within))
  }

  /// With Reduce Motion the wheel stays still and the highlight steps round
  /// instead: which quarter (RotalyArtwork.quarters order) is lit at `t`.
  public static func litQuarter(at t: Double) -> Int {
    let step = Int((t / beat).rounded(.down))
    return clockwise[((step % 4) + 4) % 4]
  }
}

// ── Easing ──────────────────────────────────────────────────────────────

/// Clamps to 0...1.
private func unit(_ x: Double) -> Double { min(1, max(0, x)) }

/// Fast, then settling.
private func easeOut(_ x: Double) -> Double { 1 - pow(1 - x, 3) }

/// Slow, fast, slow.
private func easeInOut(_ x: Double) -> Double {
  x < 0.5 ? 4 * x * x * x : 1 - pow(-2 * x + 2, 3) / 2
}

/// Settling with a small overshoot, which reads as the piece clicking in.
private func easeOutBack(_ x: Double) -> Double {
  let c1 = 1.70158
  let c3 = c1 + 1
  return 1 + c3 * pow(x - 1, 3) + c1 * pow(x - 1, 2)
}
