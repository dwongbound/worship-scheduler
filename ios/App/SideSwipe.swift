import SwiftUI
import UIKit
import TapWorshipKit

/// The tab swipe's touch handling, in UIKit.
///
/// It was a SwiftUI DragGesture, but SwiftUI runs every gesture on a page —
/// each Button and row, and that drag — through one touch handler, so the
/// drag had no way to call off the press it started on: letting go after a
/// quick sideways flick opened the row or card under the finger (Dylan
/// 2026-12-26). Neither `.disabled` nor hit testing could stop it in time,
/// since a flick can end in the same frame it is judged sideways.
///
/// This recognizer begins the moment the touch is judged sideways
/// (TabSwipe.isSideways), before the finger lifts, and as it begins UIKit
/// cancels the touch for everything else under it, the press included — the
/// way a list's own scrolling calls off a tap.
struct SideSwipeArea: UIViewRepresentable {
  /// Whether a sideways touch that started at `start` (window points) and is
  /// heading `dx` may become a tab swipe.
  var shouldBegin: (_ start: CGPoint, _ dx: CGFloat) -> Bool
  /// The finger's sideways travel since the touch was judged sideways.
  var changed: (_ dx: CGFloat) -> Void
  /// Let go: the whole touch's travel, and where it would have carried.
  var ended: (_ translation: CGSize, _ predicted: CGSize, _ start: CGPoint) -> Void
  /// iOS took the touch away (a call, a system gesture).
  var cancelled: () -> Void

  func makeCoordinator() -> SideSwipeRecognizer { SideSwipeRecognizer() }

  func makeUIView(context: Context) -> Anchor {
    let anchor = Anchor()
    anchor.isUserInteractionEnabled = false
    anchor.recognizer = context.coordinator
    context.coordinator.area = anchor
    return anchor
  }

  func updateUIView(_ anchor: Anchor, context: Context) {
    let r = context.coordinator
    r.shouldBeginAt = shouldBegin
    r.onChanged = changed
    r.onEnded = ended
    r.onCancelled = cancelled
  }

  static func dismantleUIView(_ anchor: Anchor, coordinator: SideSwipeRecognizer) {
    coordinator.view?.removeGestureRecognizer(coordinator)
  }

  /// Marks the pages' area, and puts the recognizer on the hosting view
  /// above it: SwiftUI's touches arrive there, not on this view.
  final class Anchor: UIView {
    weak var recognizer: SideSwipeRecognizer?

    override func didMoveToWindow() {
      super.didMoveToWindow()
      guard let recognizer else { return }
      recognizer.view?.removeGestureRecognizer(recognizer)
      guard window != nil else { return }
      var host: UIView? = superview
      while let view = host, !String(describing: type(of: view)).contains("HostingView") {
        host = view.superview
      }
      (host ?? window)?.addGestureRecognizer(recognizer)
    }
  }
}

final class SideSwipeRecognizer: UIGestureRecognizer, UIGestureRecognizerDelegate {
  var shouldBeginAt: (CGPoint, CGFloat) -> Bool = { _, _ in false }
  var onChanged: (CGFloat) -> Void = { _ in }
  var onEnded: (CGSize, CGSize, CGPoint) -> Void = { _, _, _ in }
  var onCancelled: () -> Void = {}
  /// The pages' area: touches starting outside it (the tab bar, a card
  /// lying over the page) are never a tab swipe.
  weak var area: UIView?

  private var start: CGPoint = .zero
  /// The travel when it was judged sideways: the page moves from there, with
  /// no jump.
  private var from: CGFloat = 0
  private var samples: [(at: TimeInterval, x: CGFloat, y: CGFloat)] = []

  init() {
    super.init(target: nil, action: nil)
    delegate = self
    // The point of it: beginning calls off the press under the finger.
    cancelsTouchesInView = true
    delaysTouchesBegan = false
    delaysTouchesEnded = false
  }

  private func point(_ touches: Set<UITouch>) -> CGPoint? { touches.first?.location(in: nil) }
  private func translation(_ p: CGPoint) -> CGSize { CGSize(width: p.x - start.x, height: p.y - start.y) }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    // A second finger landing mid-swipe is left out: a swipe under way can't
    // fail, only end, and giving up here left the page stuck part way across.
    if state == .began || state == .changed {
      touches.forEach { ignore($0, for: event) }
      return
    }
    guard (event.allTouches?.count ?? touches.count) == 1, let p = point(touches),
          let area, area.convert(area.bounds, to: nil).contains(p)
    else { state = .failed; return }
    start = p
    samples = [(event.timestamp, p.x, p.y)]
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
    guard let p = point(touches) else { return }
    samples.append((event.timestamp, p.x, p.y))
    if samples.count > 6 { samples.removeFirst(samples.count - 6) }
    let t = translation(p)
    switch state {
    case .possible:
      // Too short to be anything yet (a DragGesture's minimum distance).
      guard hypot(t.width, t.height) >= TabSwipe.minimumDistance else { return }
      switch TabSwipe.isSideways(t) {
      case nil: return
      case false?: state = .failed
      case true?:
        guard shouldBeginAt(start, t.width) else { state = .failed; return }
        from = t.width
        state = .began
        onChanged(0)
      }
    case .began, .changed:
      state = .changed
      onChanged(t.width - from)
    default: break
    }
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
    guard let p = point(touches) else { state = .failed; return }
    samples.append((event.timestamp, p.x, p.y))
    let t = translation(p)
    let predicted = TabSwipe.predictedEnd(translation: t, velocity: velocity())
    switch state {
    case .began, .changed:
      onEnded(t, predicted, start)
      state = .ended
    case .possible:
      // A flick too short or slanted to judge until now: it still switches
      // tabs, as before, but there was no moment to call the press off.
      if hypot(t.width, t.height) >= TabSwipe.minimumDistance,
         TabSwipe.isSideways(t, ended: true) == true, shouldBeginAt(start, t.width) {
        onEnded(t, predicted, start)
      }
      state = .failed
    default: break
    }
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
    if state == .began || state == .changed {
      onCancelled()
      state = .cancelled
    } else {
      state = .failed
    }
  }

  override func reset() {
    super.reset()
    samples = []
    from = 0
  }

  /// Points per second over the last few samples.
  private func velocity() -> CGSize {
    guard let first = samples.first, let last = samples.last, last.at - first.at > 0.001 else { return .zero }
    let dt = last.at - first.at
    return CGSize(width: (last.x - first.x) / dt, height: (last.y - first.y) / dt)
  }

  // MARK: UIGestureRecognizerDelegate

  /// Runs alongside everything except a scroll view's own drag: a scroll
  /// that began first keeps the touch (it never turns into a tab swipe), and
  /// a tab swipe that began first stops the page scrolling.
  func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
    !(other is UIPanGestureRecognizer && other.view is UIScrollView)
  }
}
