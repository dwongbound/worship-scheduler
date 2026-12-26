import Foundation

// Where every piece of the Rotaly wordmark is at a given moment, as plain
// numbers. The views only draw what these say, so the timing can be checked
// without a screen. Distances are in the wordmark's own units (RotalyArtwork).

/// The launch animation: the wheel's four quarters fly in and lock into a
/// ring, the ring rolls left into its place as the "o", and the letters slide
/// out from behind it.
public enum LaunchMotion {
  // The two knobs (Dylan 2026-12-22: "delay the welcome animation (the
  // beginning gets cut off) and make it a little slower (it feels rushed)").
  /// The empty page held before anything moves, so iOS's own zoom-open has
  /// finished before the first piece appears.
  public static let lead = 0.3
  /// How much slower than the original 1.7 s motion every stage runs, evenly:
  /// 2.3 / 1.7 makes the motion itself 2.3 s.
  public static let pace = 2.3 / 1.7

  /// A moment of the original 1.7 s timeline, in real seconds from the start.
  public static func at(_ original: Double) -> Double { lead + original * pace }

  /// When the word has all but landed.
  public static let landed = at(1.3)
  /// How long the animation holds the screen before it starts to leave.
  public static let duration = at(1.7)
  /// Leaving: the word's glide to its place on the sign-in page, slowed with
  /// the rest.
  public static let glide = 0.5 * pace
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

  /// The pieces `seconds` after the animation starts: nothing during the
  /// lead, then the original timeline stretched by `pace`.
  public static func frame(at seconds: Double) -> Frame {
    let t = (seconds - lead) / pace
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

  // ── Haptics ──

  /// One haptic moment, timed from the same start as the drawing so the two
  /// can't drift. `duration` 0 is a tap; longer is a rumble that fades out.
  public struct HapticBeat: Equatable, Sendable {
    public var time: Double
    public var intensity: Double
    public var sharpness: Double
    public var duration: Double
  }

  /// The launch's feel (Dylan 2026-12-22: "add vibration where applicable"),
  /// all subtle: a light tap as each quarter lands (the amber one, last, a
  /// little firmer), a soft low rumble fading while the ring rolls, one
  /// settle tap when the "o" stops in the word, and, gliding onto the
  /// sign-in page, a very light tap as it lands there.
  public static func haptics(glidesToSignIn: Bool) -> [HapticBeat] {
    var beats = quarterDelays.indices.map { i in
      let amber = i == RotalyArtwork.amberQuarter
      return HapticBeat(time: at(0.05 + quarterDelays[i] + 0.38),
                        intensity: amber ? 0.6 : 0.4, sharpness: amber ? 0.5 : 0.4, duration: 0)
    }
    beats.append(HapticBeat(time: at(0.62), intensity: 0.3, sharpness: 0.1, duration: 0.45 * pace))
    beats.append(HapticBeat(time: at(1.07), intensity: 0.5, sharpness: 0.3, duration: 0))
    if glidesToSignIn {
      beats.append(HapticBeat(time: duration + glide, intensity: 0.3, sharpness: 0.5, duration: 0))
    }
    return beats.sorted { $0.time < $1.time }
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
