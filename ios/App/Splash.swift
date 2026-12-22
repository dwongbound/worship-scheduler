import SwiftUI
import TapWorshipKit

// The web's LoadingScreen, in the app, and one calm screen for everyone:
// the org's own icon if it picked one (breathing gently), otherwise the Rotaly
// wheel turning; then the org's app name and its loading message. All are the
// org's own (Org settings → Customize), as this phone last saw them
// (`Brand.rememberedSplash`), since the splash shows before anything loads.
// Shown once while the app opens, then fades away, for an org with its own
// name or icon; everyone else gets RotalyLaunchView instead.

struct SplashView: View {
  /// Everything fades up over the launch screen's plain color, rather than
  /// appearing in one frame.
  @State private var shown = false
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var on = false
  private let look = Brand.rememberedSplash

  var body: some View {
    ZStack {
      Color.twPage.ignoresSafeArea()
      VStack(spacing: 14) {
        // The one moving thing, still for Reduce Motion: the org's own icon
        // when it set one (per-org branding stays the org's), else the wheel.
        Group {
          if let icon = look.customIcon {
            Image("IconPreview-\(icon)")
              .resizable()
              .scaledToFit()
              .frame(width: 80, height: 80)
              .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
              .shadow(color: .black.opacity(0.15), radius: 8, y: 3)
              .scaleEffect(on ? 1.02 : 0.98)
              .opacity(on || reduceMotion ? 1 : 0.8)
          } else {
            RotalySpinner(look: .brand)
              .frame(width: RotalyLoader.side, height: RotalyLoader.side)
          }
        }
        .padding(.bottom, 6)
        .accessibilityHidden(true)
        Text(look.appName)
          .font(.system(size: 26, weight: .semibold))
          .lineLimit(1)
          .minimumScaleFactor(0.6)
        Text(look.loadingMessage ?? Branding.defaultLoadingMessage)
          .font(TW.subheadline)
          .foregroundStyle(.secondary)
          .multilineTextAlignment(.center)
      }
      .padding(.horizontal, 32)
      .opacity(shown ? 1 : 0)
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("\(look.appName) is loading")
    .onAppear {
      withAnimation(.easeOut(duration: 0.35)) { shown = true }
      guard look.customIcon != nil, !reduceMotion else { return }
      withAnimation(.easeInOut(duration: 1.2).repeatForever(autoreverses: true)) { on = true }
    }
  }
}

/// An empty or error state in the brand's look: the icon in a soft teal disc,
/// a title, a line under it, and an optional action.
struct BrandedEmpty<Actions: View>: View {
  let title: String
  let systemImage: String
  var message: String? = nil
  @ViewBuilder var actions: () -> Actions

  var body: some View {
    VStack(spacing: 14) {
      Image(systemName: systemImage)
        .font(.system(size: 34, weight: .semibold))
        .foregroundStyle(Color.twAccent)
        .frame(width: 84, height: 84)
        .background(Circle().fill(Color.twAccentSoft))
        .accessibilityHidden(true)
      Text(title)
        .font(TW.title3.weight(.semibold))
        .multilineTextAlignment(.center)
      if let message {
        Text(message)
          .font(TW.subheadline)
          .foregroundStyle(.secondary)
          .multilineTextAlignment(.center)
      }
      actions()
        .padding(.top, 4)
    }
    .padding(32)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    // The web's page color: on its own (no List under it) the screen was
    // the navigation stack's black, banded against the header and tab bar.
    .background(Color.twPage.ignoresSafeArea())
    .accessibilityElement(children: .contain)
  }
}

extension BrandedEmpty where Actions == EmptyView {
  init(title: String, systemImage: String, message: String? = nil) {
    self.init(title: title, systemImage: systemImage, message: message) { EmptyView() }
  }
}
