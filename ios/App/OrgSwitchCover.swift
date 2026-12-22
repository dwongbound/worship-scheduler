import SwiftUI
import TapWorshipKit

/// What a page shows while it loads for a different org than the one its
/// content belongs to (Dylan 2026-12-22: "while you switch orgs … you should
/// see the spinner loader"). One wrapper for every page that reloads per org:
/// - the old org's data is hidden at once, never shown under the new name;
/// - the Rotaly wheel appears only if the wait passes `delay`, and once up it
///   stays `minimum`, so a quick answer doesn't flicker;
/// - a failed load shows the error with Try Again, never an endless wheel;
/// - a pull to refresh or a background reload (same org) changes nothing.
/// Put it on the page's content, inside its header, so the header and the
/// org picker stay put and usable above it.
private struct OrgSwitchCover: ViewModifier {
  /// The org now chosen; nil while it isn't known.
  let key: String?
  /// The org the content on screen belongs to; nil before the first load
  /// (the page's own first-load placeholder handles that).
  let shown: String?
  let failure: String?
  let retry: () async -> Void

  @State private var covered = false
  @State private var wheel = false
  /// When the wheel came up, to hold it OrgSwitch.minimum from there.
  @State private var wheelSince: Date?

  private var stale: Bool { OrgSwitch.isStale(chosen: key, shown: shown) }

  func body(content: Content) -> some View {
    content
      .overlay {
        if covered {
          ZStack {
            // Down under the tab bar too: no row of the old org peeks out.
            Color.twPage.ignoresSafeArea(edges: .bottom)
            if stale, let failure {
              BrandedEmpty(title: "Couldn't load", systemImage: "wifi.exclamationmark", message: failure) {
                Button("Try Again") { Task { await retry() } }
                  .buttonStyle(.borderedProminent)
              }
            } else if wheel {
              RotalyLoader().transition(.opacity)
            }
          }
          .transition(.opacity)
        }
      }
      .task(id: stale) {
        if stale {
          covered = true
          try? await Task.sleep(for: .seconds(OrgSwitch.delay))
          guard !Task.isCancelled, !wheel else { return }
          wheelSince = .now
          withAnimation(.easeIn(duration: 0.15)) { wheel = true }
        } else if covered {
          if let wheelSince {
            let left = OrgSwitch.holdLeft(shownFor: Date.now.timeIntervalSince(wheelSince))
            try? await Task.sleep(for: .seconds(left))
          }
          withAnimation(.easeOut(duration: 0.25)) {
            covered = false
            wheel = false
          }
          wheelSince = nil
        }
      }
  }
}

extension View {
  /// See OrgSwitchCover.
  func orgSwitchCover(for key: String?, showing shown: String?, failure: String?, retry: @escaping () async -> Void) -> some View {
    modifier(OrgSwitchCover(key: key, shown: shown, failure: failure, retry: retry))
  }
}
