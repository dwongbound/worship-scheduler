import CoreHaptics
import TapWorshipKit

/// The launch animation's feel: one Core Haptics pattern built from
/// LaunchMotion.haptics, so every tap lands on the frame it belongs to.
/// Silent, and never in the way, wherever it can't play: no haptic hardware,
/// Reduce Motion, an engine that won't start. iOS's System Haptics switch is
/// honoured by Core Haptics itself.
@MainActor
final class LaunchHaptics {
  private var engine: CHHapticEngine?
  private var player: CHHapticPatternPlayer?

  /// Starts the engine ahead of time, off the main thread's critical path,
  /// so the first tap costs nothing. Call before the clock starts.
  func prepare() {
    guard CHHapticEngine.capabilitiesForHardware().supportsHaptics,
          let engine = try? CHHapticEngine() else { return }
    engine.playsHapticsOnly = true
    engine.isAutoShutdownEnabled = true
    engine.start { _ in }
    self.engine = engine
  }

  /// Plays the pattern from now: call at the same moment the animation's
  /// clock starts. If the engine isn't up yet it simply stays silent.
  func play(glidesToSignIn: Bool) {
    guard let engine else { return }
    let events = LaunchMotion.haptics(glidesToSignIn: glidesToSignIn).flatMap(Self.events)
    guard let pattern = try? CHHapticPattern(events: events, parameters: []),
          let player = try? engine.makePlayer(with: pattern) else { return }
    try? player.start(atTime: CHHapticTimeImmediate)
    self.player = player
  }

  func stop() {
    try? player?.stop(atTime: CHHapticTimeImmediate)
    engine?.stop()
    engine = nil
    player = nil
  }

  /// A tap is one transient; a rumble is a continuous event fading to nothing.
  private static func events(_ beat: LaunchMotion.HapticBeat) -> [CHHapticEvent] {
    let params = [
      CHHapticEventParameter(parameterID: .hapticIntensity, value: Float(beat.intensity)),
      CHHapticEventParameter(parameterID: .hapticSharpness, value: Float(beat.sharpness)),
    ]
    if beat.duration == 0 {
      return [CHHapticEvent(eventType: .hapticTransient, parameters: params, relativeTime: beat.time)]
    }
    return [CHHapticEvent(eventType: .hapticContinuous, parameters: params + [
      CHHapticEventParameter(parameterID: .decayTime, value: Float(beat.duration)),
      CHHapticEventParameter(parameterID: .sustained, value: 0),
    ], relativeTime: beat.time, duration: beat.duration)]
  }
}
