import SwiftUI
import UIKit

/// Putting the keyboard away, the same on every screen (Dylan 2026-12-26):
/// tap anywhere outside the field, scroll the page, or switch tabs.
enum Keyboard {
  @MainActor static func dismiss() {
    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
  }
}

extension View {
  /// Once, at the root: sheets live in the same window and inherit the
  /// environment, so they're covered too.
  func keyboardDismissal() -> some View {
    scrollDismissesKeyboard(.immediately)
      .background(TapOutsideArea())
  }

  /// Taps here leave the keyboard up, as in Messages: sending a chat line
  /// shouldn't put it away.
  func keepsKeyboard() -> some View { background(KeepsKeyboardArea()) }
}

/// Puts the tap recognizer on the window.
///
/// UIKit, because a SwiftUI tap gesture over a page would take the tap from
/// the rows and buttons under it. This one only watches: whatever was tapped
/// still gets its tap.
private struct TapOutsideArea: UIViewRepresentable {
  func makeCoordinator() -> TapOutsideRecognizer { TapOutsideRecognizer() }

  func makeUIView(context: Context) -> Anchor {
    let anchor = Anchor()
    anchor.isUserInteractionEnabled = false
    anchor.recognizer = context.coordinator
    return anchor
  }

  func updateUIView(_ anchor: Anchor, context: Context) {}

  static func dismantleUIView(_ anchor: Anchor, coordinator: TapOutsideRecognizer) {
    coordinator.view?.removeGestureRecognizer(coordinator)
  }

  final class Anchor: UIView {
    weak var recognizer: TapOutsideRecognizer?

    override func didMoveToWindow() {
      super.didMoveToWindow()
      guard let recognizer else { return }
      recognizer.view?.removeGestureRecognizer(recognizer)
      window?.addGestureRecognizer(recognizer)
    }
  }
}

private final class TapOutsideRecognizer: UITapGestureRecognizer, UIGestureRecognizerDelegate {
  init() {
    super.init(target: nil, action: nil)
    addTarget(self, action: #selector(tapped))
    delegate = self
    cancelsTouchesInView = false
    delaysTouchesEnded = false
  }

  @objc private func tapped() { Keyboard.dismiss() }

  func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    // Only the screen on top. The Copy/Paste menu floats outside it and needs
    // the field to keep the keyboard; so does an alert with a field in it.
    var top = (g.view as? UIWindow)?.rootViewController
    while let next = top?.presentedViewController, !next.isBeingDismissed { top = next }
    guard let top, !(top is UIAlertController), let touched = touch.view, touched.isDescendant(of: top.view)
    else { return false }
    // A tap in a field moves the cursor, or moves the keyboard to that field.
    var view: UIView? = touched
    while let v = view {
      if v is UITextInput { return false }
      view = v.superview
    }
    return !KeepsKeyboardArea.contains(touch.location(in: nil))
  }

  func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
    true
  }
}

private struct KeepsKeyboardArea: UIViewRepresentable {
  @MainActor private static let areas = NSHashTable<UIView>.weakObjects()

  @MainActor static func contains(_ point: CGPoint) -> Bool {
    areas.allObjects.contains { $0.window != nil && $0.convert($0.bounds, to: nil).contains(point) }
  }

  func makeUIView(context: Context) -> UIView {
    let view = UIView()
    view.isUserInteractionEnabled = false
    Self.areas.add(view)
    return view
  }

  func updateUIView(_ view: UIView, context: Context) {}
}
