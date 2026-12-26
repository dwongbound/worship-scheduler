import SwiftUI
import TapWorshipKit

// The Rotaly wordmark in motion: the launch animation and the loading
// spinner. Where each piece is at each moment comes from TapWorshipKit
// (LaunchMotion, SpinnerMotion); this file only draws.

extension Path {
  /// An outline from the Kit's artwork, in the artwork's own units.
  init(steps: [PathStep]) {
    var path = Path()
    for step in steps {
      switch step {
      case let .move(x, y):
        path.move(to: CGPoint(x: x, y: y))
      case let .line(x, y):
        path.addLine(to: CGPoint(x: x, y: y))
      case let .quad(cx, cy, x, y):
        path.addQuadCurve(to: CGPoint(x: x, y: y), control: CGPoint(x: cx, y: cy))
      case let .cubic(ax, ay, bx, by, x, y):
        path.addCurve(to: CGPoint(x: x, y: y), control1: CGPoint(x: ax, y: ay), control2: CGPoint(x: bx, y: by))
      case .close:
        path.closeSubpath()
      }
    }
    self = path
  }
}

/// The wordmark's pieces as drawable outlines, built once.
enum RotalyPaths {
  static let letters = RotalyArtwork.letters.map { Path(steps: $0) }
  static let quarters = RotalyArtwork.quarters.map { Path(steps: $0) }
}

extension Color {
  /// The wordmark's ink: near-black on a light page, white on a dark one.
  static let rotalyInk = Color(light: 0x12181F, dark: 0xFFFFFF)
  /// The amber quarter, the same in both.
  static let rotalyAmber = Color(light: 0xF2A93B, dark: 0xF2A93B)
  /// The wheel's coloured quarter: the org's accent once someone is signed
  /// in ("their emphasis color", Dylan 2026-12-21; already lightened in dark
  /// mode, Theme.swift), the logo's own amber while signed out.
  static func wheelQuarter(orgAccent: Bool) -> Color { orgAccent ? .twAccent : .rotalyAmber }
}

// ── Launch ──────────────────────────────────────────────────────────────

/// What the launch animation and the sign-in page tell each other, so the
/// word can glide from one into the other.
@Observable
final class LaunchHandoff {
  /// Where the sign-in page's "rotaly" sits on screen (global coordinates);
  /// nil while that page isn't the one underneath.
  var wordmarkFrame: CGRect?
  /// True while the animation is still carrying the word: the page hides its
  /// own copy until then, so there are never two.
  var carrying = false
}

/// The launch animation, shown once over the first screen while the app
/// opens. The wheel's quarters lock into a ring, the ring rolls into place as
/// the "o", and the letters slide out from behind it. Then it leaves: signed
/// out, the word glides to where the sign-in page shows it and the page fades
/// in around it; signed in, it fades into the app. With Reduce Motion the
/// word simply fades in and out. `done` is called when it has fully left.
struct RotalyLaunchView: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.wheelOrgAccent) private var orgAccent
  @Environment(LaunchHandoff.self) private var handoff
  @Environment(\.scenePhase) private var scenePhase
  let done: () -> Void

  /// When the clock started: nil until the app is really on screen, so a
  /// slow first frame or iOS's zoom-open can't eat the beginning. Every
  /// frame is drawn by time from here.
  @State private var start: Date?
  /// The scene is active (kept in @State: the clock's task reads it live).
  @State private var active = false
  @State private var haptics = LaunchHaptics()

  /// How long the animation holds before it starts to leave.
  private var hold: Double { reduceMotion ? LaunchMotion.stillDuration : LaunchMotion.duration }

  var body: some View {
    GeometryReader { geo in
      // The canvas covers the whole screen; the sign-in page reports its
      // word's place in global coordinates, so know where the canvas starts.
      let origin = geo.frame(in: .global).origin
      TimelineView(.animation) { context in
        let t = start.map { context.date.timeIntervalSince($0) } ?? 0
        Canvas { canvas, size in
          draw(in: &canvas, size: size, origin: origin, t: t)
        }
      }
    }
    .ignoresSafeArea()
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Rotaly is loading")
    .onChange(of: scenePhase, initial: true) { _, phase in active = phase == .active }
    .task { await run() }
  }

  /// The clock behind the drawing: tap when the word lands, then leave.
  private func run() async {
    // The sign-in page keeps its own word hidden while ours is on its way.
    handoff.carrying = !reduceMotion
    // Build the outlines and the haptic pattern now, not inside the first
    // frames. No haptics with Reduce Motion: there's no motion to feel.
    _ = RotalyPaths.letters
    _ = RotalyPaths.quarters
    if !reduceMotion { haptics.prepare() }
    defer { haptics.stop() }
    // Start only once the app is active and a frame has gone up (the empty
    // page is all that shows until then, and for LaunchMotion.lead after).
    while !active && !Task.isCancelled {
      try? await Task.sleep(for: .milliseconds(20))
    }
    try? await Task.sleep(for: .milliseconds(50))
    start = .now
    if !reduceMotion { haptics.play(glidesToSignIn: handoff.wordmarkFrame != nil) }
    try? await Task.sleep(for: .seconds(hold + max(LaunchMotion.glide, LaunchMotion.fade)))
    // By now the canvas is either empty or its word sits exactly on the
    // page's own, so both swap in the same frame with nothing to see.
    handoff.carrying = false
    done()
  }

  /// One frame: the page color behind, then the word's pieces where
  /// LaunchMotion puts them at `t`.
  private func draw(in canvas: inout GraphicsContext, size: CGSize, origin: CGPoint, t: Double) {
    let leavingFor = max(0, t - hold)
    let fade = LaunchMotion.leaving(leavingFor, over: LaunchMotion.fade)
    // Glide only when the sign-in page is underneath and motion is allowed.
    let target = reduceMotion ? nil : handoff.wordmarkFrame
    let glide = LaunchMotion.leaving(leavingFor, over: LaunchMotion.glide)

    canvas.fill(Path(CGRect(origin: .zero, size: size)), with: .color(Color.twPage.opacity(1 - fade)))

    // Where the whole word sits: centered, or on its way to the page's.
    let box = RotalyArtwork.box
    let width = min(250, size.width * 0.64)
    let height = width * box.height / box.width
    var rect = CGRect(x: (size.width - width) / 2, y: (size.height - height) / 2, width: width, height: height)
    var word = canvas
    if let target {
      let to = target.offsetBy(dx: -origin.x, dy: -origin.y)
      rect = CGRect(
        x: rect.minX + (to.minX - rect.minX) * glide,
        y: rect.minY + (to.minY - rect.minY) * glide,
        width: rect.width + (to.width - rect.width) * glide,
        height: rect.height + (to.height - rect.height) * glide
      )
    } else {
      // No page to glide to: the word fades with everything else, growing
      // a touch as it goes.
      word.opacity = 1 - fade
      word.translateBy(x: size.width / 2, y: size.height / 2)
      word.scaleBy(x: 1 + 0.06 * fade, y: 1 + 0.06 * fade)
      word.translateBy(x: -size.width / 2, y: -size.height / 2)
    }
    if reduceMotion { word.opacity *= min(1, t / 0.3) }

    // From here on, draw in the artwork's own units.
    let scale = rect.width / box.width
    word.translateBy(x: rect.minX, y: rect.minY)
    word.scaleBy(x: scale, y: scale)
    word.translateBy(x: -box.x, y: -box.y)

    let frame = reduceMotion ? LaunchMotion.settled : LaunchMotion.frame(at: t)

    for (i, piece) in frame.letters.enumerated() {
      var letter = word
      letter.opacity *= piece.opacity
      letter.translateBy(x: piece.dx, y: piece.dy)
      letter.fill(RotalyPaths.letters[i], with: .color(.rotalyInk))
    }

    // The wheel moves, grows and turns about its own middle.
    let center = RotalyArtwork.markCenter
    var mark = word
    mark.translateBy(x: center.x + frame.markDX, y: center.y + frame.markDY)
    mark.scaleBy(x: frame.markScale, y: frame.markScale)
    mark.rotate(by: .degrees(frame.markDegrees))
    mark.translateBy(x: -center.x, y: -center.y)
    for (i, piece) in frame.quarters.enumerated() {
      var quarter = mark
      quarter.opacity *= piece.opacity
      quarter.translateBy(x: piece.dx, y: piece.dy)
      let color: Color = i == RotalyArtwork.amberQuarter ? .wheelQuarter(orgAccent: orgAccent) : .rotalyInk
      quarter.fill(RotalyPaths.quarters[i], with: .color(color))
    }
  }
}

// ── Loading spinner ─────────────────────────────────────────────────────

/// One quarter of the wheel, scaled so the whole wheel fills the frame.
struct RotalyQuarter: Shape {
  let index: Int

  func path(in rect: CGRect) -> Path {
    let center = RotalyArtwork.markCenter
    let scale = min(rect.width, rect.height) / RotalyArtwork.markSide
    // Read right to left: move the wheel's middle to zero, scale, then move
    // it to the middle of the frame.
    let fit = CGAffineTransform(translationX: rect.midX, y: rect.midY)
      .scaledBy(x: scale, y: scale)
      .translatedBy(x: -center.x, y: -center.y)
    return RotalyPaths.quarters[index].applying(fit)
  }
}

/// The loading spinner: the "o" from the wordmark turning in quarter steps.
/// `.tint` draws it in the tint around it (the org's color, or white on a
/// filled button) with one quarter solid; `.brand` is the logo's own ink
/// with the coloured quarter in the org's accent (amber signed out). With Reduce Motion the wheel stays still and the highlight steps
/// round instead. Give it a frame; it fills the smaller side.
struct RotalySpinner: View {
  enum Look { case tint, brand }
  var look: Look = .tint
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.wheelOrgAccent) private var orgAccent

  var body: some View {
    TimelineView(.animation) { context in
      let t = context.date.timeIntervalSinceReferenceDate
      let lit = reduceMotion ? SpinnerMotion.litQuarter(at: t) : RotalyArtwork.amberQuarter
      ZStack {
        ForEach(0..<4, id: \.self) { i in
          RotalyQuarter(index: i)
            .fill(style(lit: i == lit))
            .opacity(look == .brand || i == lit ? 1 : 0.3)
        }
      }
      .rotationEffect(.degrees(reduceMotion ? 0 : SpinnerMotion.degrees(at: t)))
    }
    .aspectRatio(1, contentMode: .fit)
  }

  /// A quarter's fill: the brand's two colors, or the tint around it.
  private func style(lit: Bool) -> AnyShapeStyle {
    if look == .brand {
      return AnyShapeStyle(lit ? Color.wheelQuarter(orgAccent: orgAccent) : Color.rotalyInk)
    }
    return AnyShapeStyle(TintShapeStyle())
  }
}

/// A whole screen (or sheet) that is still loading: the wheel, big, in the
/// logo's own colors, in the middle of the page.
struct RotalyLoader: View {
  /// How big the wheel is on a full-screen loader.
  static let side: CGFloat = 64
  /// What VoiceOver says is loading.
  var label = "Loading"

  var body: some View {
    RotalySpinner(look: .brand)
      .frame(width: Self.side, height: Self.side)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .accessibilityElement()
      .accessibilityLabel(label)
      .accessibilityAddTraits(.updatesFrequently)
  }
}

extension EnvironmentValues {
  /// Whether the wheel's coloured quarter wears the org's accent (someone is
  /// signed in) or the logo's amber. Set once at the root (RootView).
  @Entry var wheelOrgAccent = false
}

/// Makes every `ProgressView()` in the app the Rotaly spinner. Set once at
/// the root (TapWorshipApp), so no screen has to ask for it. `.tint(.white)`
/// and `.controlSize(.mini)` on a ProgressView still do what they did.
struct RotalyProgressStyle: ProgressViewStyle {
  func makeBody(configuration: Configuration) -> some View {
    RotalyProgressBody(configuration: configuration)
  }
}

/// The style's body, as a view so it can read the control size.
private struct RotalyProgressBody: View {
  let configuration: ProgressViewStyleConfiguration
  @Environment(\.controlSize) private var controlSize

  /// The system spinner's sizes, near enough.
  private var side: CGFloat {
    switch controlSize {
    case .mini: 12
    case .small: 16
    case .large, .extraLarge: 32
    default: 20
    }
  }

  var body: some View {
    if configuration.fractionCompleted != nil {
      // A bar with a known amount stays the system's own.
      // .linear explicitly: inside this style, a bare ProgressView would
      // ask this style again.
      ProgressView(configuration).progressViewStyle(.linear)
    } else {
      VStack(spacing: 8) {
        RotalySpinner()
          .frame(width: side, height: side)
          .accessibilityElement()
          .accessibilityLabel("Loading")
          .accessibilityAddTraits(.updatesFrequently)
        configuration.label
      }
    }
  }
}

#Preview("Launch") {
  RotalyLaunchView {}
    .environment(LaunchHandoff())
}

#Preview("Full-screen loader") {
  RotalyLoader()
}

#Preview("Spinner") {
  VStack(spacing: 28) {
    RotalySpinner(look: .brand).frame(width: 84, height: 84)
    ProgressView()
    ProgressView().controlSize(.mini)
    ProgressView().tint(.white).padding().background(Color.accentColor, in: Capsule())
  }
  .progressViewStyle(RotalyProgressStyle())
}
