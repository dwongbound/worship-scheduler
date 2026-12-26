import SwiftUI

/// The page's + that opens into its choices. Tapping it hands the options to
/// the app's overlay (AppModel.addMenu), which softens the page and lifts the
/// options above it with a × in the +'s place. Nothing on the page itself
/// changes, so opening the menu doesn't re-lay out the page underneath.
struct AddMenuButton: View {
  struct Option: Identifiable {
    let title: String
    let systemImage: String
    let action: () -> Void
    var id: String { title }
  }

  @Environment(AppModel.self) private var model
  let options: [Option]
  /// Where the disc is on screen. A plain box, not @State: it changes as the
  /// bar slides, and nothing needs to redraw for that.
  @State private var frame = Frame()
  private final class Frame { var rect: CGRect? }

  var body: some View {
    Button {
      model.addMenuAnchor = frame.rect
      withAnimation(.spring(duration: 0.3, bounce: 0.2)) { model.addMenu = options }
    } label: {
      PlusDisc(rotated: false)
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Add")
    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frame.rect = $0 }
  }
}

/// The accent + disc every page uses for its add button; turned 45° it's
/// the ×. One size everywhere: 48pt, a little over the 44pt touch minimum
/// (it was 56, which loomed over the bar beside it — Dylan 2026-12-22).
struct PlusDisc: View {
  var rotated = false
  var systemImage = "plus"
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  static let size: CGFloat = 48

  var body: some View {
    Image(systemName: systemImage)
      .font(.system(size: 20, weight: .semibold))
      .rotationEffect(.degrees(rotated && !reduceMotion ? 45 : 0))
      .foregroundStyle(.white)
      .frame(width: Self.size, height: Self.size)
      .background(Circle().fill(Color.twAccent))
      .shadow(color: .black.opacity(0.18), radius: 6, y: 2)
      .contentShape(Circle())
  }
}

/// The open + menu: a tap-anywhere-to-close backdrop, the options rising from
/// the bottom right, and the × where the + was.
struct AddMenuOverlay: View {
  @Environment(AppModel.self) private var model
  let options: [AddMenuButton.Option]
  /// The floating tab bar's height, so the × lands exactly on the +.
  let bottomInset: CGFloat
  /// The + on screen, when it told us; otherwise the usual spot above the bar.
  var anchor: CGRect? = nil
  @State private var shown = false

  var body: some View {
    GeometryReader { g in
      let box = g.frame(in: .global)
      menu(
        trailing: anchor.map { max(0, box.maxX - $0.maxX) } ?? 16,
        bottom: anchor.map { max(0, box.maxY - $0.maxY) } ?? 12 + bottomInset + g.safeAreaInsets.bottom)
    }
    .ignoresSafeArea()
    .sensoryFeedback(.selection, trigger: shown)
    .onAppear { withAnimation(.spring(duration: 0.3, bounce: 0.2)) { shown = true } }
  }

  private func menu(trailing: CGFloat, bottom: CGFloat) -> some View {
    ZStack(alignment: .bottomTrailing) {
      Color.clear
        .contentShape(Rectangle())
        .ignoresSafeArea()
        .onTapGesture { close() }
        .accessibilityHidden(true)

      VStack(alignment: .trailing, spacing: 10) {
        if shown {
          ForEach(Array(options.enumerated()), id: \.element.id) { index, option in
            Button {
              close()
              option.action()
            } label: {
              Label(option.title, systemImage: option.systemImage)
                .font(TW.subheadline.weight(.semibold))
                .padding(.horizontal, 16)
                .frame(height: 44)
                .background(Capsule().fill(Color.twCard))
                .overlay(Capsule().strokeBorder(Color.twBorder))
                .shadow(color: .black.opacity(0.12), radius: 8, y: 3)
            }
            .buttonStyle(.plain)
            .foregroundStyle(Color.twAccent)
            .transition(.asymmetric(
              insertion: .scale(scale: 0.6, anchor: .bottomTrailing)
                .combined(with: .opacity)
                .animation(.spring(duration: 0.3, bounce: 0.25).delay(Double(options.count - 1 - index) * 0.04)),
              removal: .opacity.animation(.easeOut(duration: 0.12))
            ))
          }
        }
        Button { close() } label: { PlusDisc(rotated: shown) }
          .buttonStyle(.plain)
          .accessibilityLabel("Close")
      }
      .padding(.trailing, trailing)
      .padding(.bottom, bottom)
    }
  }

  private func close() {
    withAnimation(.easeOut(duration: 0.15)) {
      shown = false
      model.addMenu = nil
    }
  }
}

/// On a sheet's content: while it's up, the page behind it softens.
///
/// The softening follows the sheet's own coming and going (Dylan 2026-12-22:
/// dismissing "takes a second", "hiccups once instead of smoothly
/// exiting"). It used to wait for onDisappear, which fires only after the
/// sheet is fully gone, so the page stayed blurred and then un-blurred as a
/// second animation. Now it starts clearing the moment the sheet starts to
/// leave (a swipe, ×, or code), and comes back if a swipe is let go.
struct BackdropFocus: ViewModifier {
  @Environment(AppModel.self) private var model
  func body(content: Content) -> some View {
    content.background(
      SheetLifecycle(
        appearing: { model.focusedPopups += 1 },
        leaving: { model.focusedPopups = max(0, model.focusedPopups - 1) }
      )
      .frame(width: 0, height: 0)
      .accessibilityHidden(true)
    )
  }
}

/// UIKit's view of a sheet's lifecycle: `leaving` as soon as dismissal
/// begins (interactive or not), `appearing` when it is shown, and again when
/// a swipe is let go and the sheet springs back. Each is called once per
/// change, so the count can't drift.
private struct SheetLifecycle: UIViewControllerRepresentable {
  let appearing: () -> Void
  let leaving: () -> Void

  func makeUIViewController(context: Context) -> Controller { Controller() }
  func updateUIViewController(_ controller: Controller, context: Context) {
    controller.appearing = appearing
    controller.leaving = leaving
  }

  final class Controller: UIViewController {
    var appearing: () -> Void = {}
    var leaving: () -> Void = {}
    private var shown = false

    private func set(_ on: Bool) {
      guard on != shown else { return }
      shown = on
      on ? appearing() : leaving()
    }

    override func viewWillAppear(_ animated: Bool) {
      super.viewWillAppear(animated)
      set(true)
    }

    override func viewWillDisappear(_ animated: Bool) {
      super.viewWillDisappear(animated)
      set(false)
      // A swipe let go partway: the sheet stays, so the softening returns.
      transitionCoordinator?.notifyWhenInteractionChanges { [weak self] context in
        if context.isCancelled { self?.set(true) }
      }
    }

    override func viewDidDisappear(_ animated: Bool) {
      super.viewDidDisappear(animated)
      set(false)
    }
  }
}

extension View {
  func backdropFocus() -> some View { modifier(BackdropFocus()) }
}
