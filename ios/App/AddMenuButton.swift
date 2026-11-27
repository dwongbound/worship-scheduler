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

  var body: some View {
    Button {
      withAnimation(.spring(duration: 0.3, bounce: 0.2)) { model.addMenu = options }
    } label: {
      PlusDisc(rotated: false)
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Add")
  }
}

/// The teal + disc; turned 45° it's the ×.
struct PlusDisc: View {
  let rotated: Bool
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    Image(systemName: "plus")
      .font(.title2.weight(.semibold))
      .rotationEffect(.degrees(rotated && !reduceMotion ? 45 : 0))
      .foregroundStyle(.white)
      .frame(width: 56, height: 56)
      .background(Circle().fill(Color.accentColor))
      .shadow(color: .black.opacity(0.18), radius: 8, y: 3)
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
  @State private var shown = false

  var body: some View {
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
            .foregroundStyle(Color.accentColor)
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
      .padding(.trailing, 16)
      .padding(.bottom, 12 + bottomInset)
    }
    .sensoryFeedback(.selection, trigger: shown)
    .onAppear { withAnimation(.spring(duration: 0.3, bounce: 0.2)) { shown = true } }
  }

  private func close() {
    withAnimation(.easeOut(duration: 0.15)) {
      shown = false
      model.addMenu = nil
    }
  }
}

/// On a sheet's content: while it's up, the page behind it softens.
struct BackdropFocus: ViewModifier {
  @Environment(AppModel.self) private var model
  func body(content: Content) -> some View {
    content
      .onAppear { model.focusedPopups += 1 }
      .onDisappear { model.focusedPopups = max(0, model.focusedPopups - 1) }
  }
}

extension View {
  func backdropFocus() -> some View { modifier(BackdropFocus()) }
}
