import SwiftUI

// The web's LoadingScreen, in the app: the mark, "Rotaly" breathing, and
// an equalizer underneath. Shown once while the app opens, then fades away.
// An org that set its own name, icon or line (Org settings → Customize) gets
// those instead, as this phone last saw them (`Brand.rememberedSplash`);
// nothing set = the Rotaly mark and wordmark, as always.

struct SplashView: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var on = false
  /// The mark and name fade up over the launch screen's plain color, rather
  /// than appearing in one frame.
  @State private var shown = false
  private let look = Brand.rememberedSplash

  var body: some View {
    ZStack {
      Color.twPage.ignoresSafeArea()
      VStack(spacing: 18) {
        Group {
          if let icon = look.customIcon {
            Image("IconPreview-\(icon)")
              .resizable()
              .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
          } else {
            Image("SignInMark").resizable()
          }
        }
        .scaledToFit()
        .frame(width: 88, height: 88)
        // An org's own icon is the one moving thing: it breathes, and the
        // equalizer below is left out (the web splash does the same).
        .scaleEffect(look.customIcon != nil && on && !reduceMotion ? 1.03 : 1)
        .opacity(look.customIcon != nil && !on && !reduceMotion ? 0.75 : 1)
        .accessibilityHidden(true)
        Group {
          if let name = look.customName {
            Text(name)
              .font(.system(size: 28, weight: .bold, design: .rounded))
              .lineLimit(1)
              .minimumScaleFactor(0.6)
              .padding(.horizontal, 32)
          } else {
            Image("Wordmark")
              .resizable()
              .scaledToFit()
              .frame(height: 30)
          }
        }
        .opacity(look.customIcon != nil || on || reduceMotion ? 1 : 0.55)
        if look.customIcon == nil {
          Equalizer(animating: !reduceMotion)
        }
        if let line = look.loadingMessage {
          Text(line)
            .font(TW.subheadline)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 40)
        }
      }
      .opacity(shown ? 1 : 0)
      .scaleEffect(shown || reduceMotion ? 1 : 0.96)
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("\(look.appName) is loading")
    .onAppear {
      withAnimation(.easeOut(duration: 0.35)) { shown = true }
      guard !reduceMotion else { return }
      withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) { on = true }
    }
  }
}

/// Five teal bars bouncing out of step, like the web splash's equalizer.
struct Equalizer: View {
  let animating: Bool

  var body: some View {
    TimelineView(.animation(paused: !animating)) { context in
      let t = context.date.timeIntervalSinceReferenceDate
      HStack(alignment: .bottom, spacing: 5) {
        ForEach(0..<5, id: \.self) { i in
          let phase = sin(t * 5 + Double(i) * 1.1)
          Capsule()
            .fill(Color.twAccent)
            .frame(width: 6, height: animating ? 10 + 18 * (phase + 1) / 2 : 18)
        }
      }
      .frame(height: 28, alignment: .bottom)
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
