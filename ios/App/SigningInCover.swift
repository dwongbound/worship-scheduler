import SwiftUI
import TapWorshipKit

/// The full-screen loading wheel over everything while someone signs in or
/// signs up, by any route (Dylan 2026-12-26: "a full screen loader, not just
/// a subtle in button loader"). The web's SigningInCover, in the app. Lives at
/// the root (RootView) so it covers the navigation bar and stays put while the
/// app replaces the sign-in page under it. AppModel.runSignIn turns it on.
///
/// A slow connection can take a minute to fail, so after a while it offers a
/// way back to the form.
struct SigningInCover: View {
  @Environment(AppModel.self) private var model
  @State private var slow = false

  /// How long the wait is before it offers the way back (the web's 8 s).
  private static let wayBackAfter = 8.0

  var body: some View {
    ZStack {
      if model.signingIn {
        ZStack(alignment: .bottom) {
          Color.twPage.ignoresSafeArea()
          RotalyLoader(label: "Signing in")
          if slow {
            Button("Back") { model.giveUpSignIn() }
              .buttonStyle(ActionButtonStyle(kind: .outline))
              .padding(.horizontal, 20)
              .padding(.bottom, 16)
              .transition(.opacity)
          }
        }
        .transition(.opacity)
        // Called after the fade, however long the app's first draw holds it up.
        .onDisappear { if !model.signingIn { model.signInCoverShowing = false } }
      }
    }
    // The logo's amber throughout: it would change colour as the session lands.
    .environment(\.wheelOrgAccent, false)
    // The keyboard sliding away must not move the wheel.
    .ignoresSafeArea(.keyboard)
    .animation(.smooth(duration: 0.25), value: model.signingIn)
    .animation(.smooth(duration: 0.25), value: slow)
    .task(id: model.signingInSince) {
      slow = false
      guard model.signingIn else { return }
      try? await Task.sleep(for: .seconds(Self.wayBackAfter))
      guard !Task.isCancelled else { return }
      slow = true
    }
  }
}

#Preview("Signing in") {
  let model = AppModel.preview(signedIn: false)
  WelcomeView()
    .overlay { SigningInCover() }
    .environment(model)
    .onAppear { model.runSignIn { try? await Task.sleep(for: .seconds(60)) } }
}
