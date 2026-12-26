import SwiftUI

/// The app's tab bar: a full-width floating glass capsule at the bottom, like
/// iOS's own. While you scroll down it gets thinner and drops the labels
/// (icons only), and it grows back when you scroll up or reach the top.
/// iOS's built-in bar can only collapse to a single icon in the corner.
struct AppTabBar: View {
  struct Item: Identifiable {
    let tab: AppTab
    let title: String
    let systemImage: String
    let badge: Int
    var id: AppTab { tab }
  }

  let items: [Item]
  @Binding var selection: AppTab
  var compact = false
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Namespace private var highlight

  var body: some View {
    HStack(spacing: 2) {
      ForEach(items) { item in
        let on = item.tab == selection
        Button {
          withAnimation(.smooth(duration: 0.3)) { selection = item.tab }
        } label: {
          VStack(spacing: 2) {
            Image(systemName: item.systemImage)
              .font(.system(size: compact ? 17 : 18, weight: .medium))
              .frame(height: 22)
              // Where the badge goes. It's DRAWN above the glass (below):
              // inside it, Liquid Glass tints it see-through and the icon
              // showed through the red (Dylan 2026-12-22).
              .anchorPreference(key: BadgeAnchors.self, value: .bounds) {
                item.badge > 0 ? [item.tab: $0] : [:]
              }
            if !compact {
              Text(item.title)
                // 10pt, iOS's own tab-bar size: "Availabilities" at 11pt
                // filled its highlight edge to edge (Dylan 2026-12-22).
                .font(.system(size: 10, weight: on ? .semibold : .medium))
                .lineLimit(1)
                // Never narrower than its words: a long label
                // ("Availabilities") takes the room it needs from the
                // shorter tabs, so it stays inside its own highlight
                // (Dylan 2026-12-11).
                .fixedSize(horizontal: true, vertical: false)
                .transition(.opacity.combined(with: .scale(scale: 0.8, anchor: .top)))
            }
          }
          // Admin reads amber whether or not it's selected, like the web's
          // navbar marks its admin tabs; the rest are teal when selected.
          .foregroundStyle(item.tab == .admin ? Color.twAdmin : (on ? Color.twAccent : Color.primary))
          .padding(.horizontal, compact ? 0 : 8)
          .frame(maxWidth: .infinity)
          .padding(.vertical, compact ? 6 : 7)
          .background {
            if on {
              // A rounded rectangle, not a capsule: a capsule's round ends
              // cut into the corners of a long label.
              RoundedRectangle(cornerRadius: compact ? 16 : 20, style: .continuous)
                .fill(item.tab == .admin ? Color.twAdmin.opacity(0.16) : Color.twFill)
                .matchedGeometryEffect(id: "tab", in: highlight)
            }
          }
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(item.badge > 0 ? "\(item.title), \(item.badge) new" : item.title)
        .accessibilityAddTraits(on ? [.isSelected, .isButton] : .isButton)
        // Like iOS's own tab bar: past the cap below, a long press shows
        // the tab's name large instead.
        .accessibilityShowsLargeContentViewer {
          Image(systemName: item.systemImage)
          Text(item.title)
        }
      }
    }
    // Five labels that never wrap can't grow with the largest text sizes:
    // past this the bar was wider than the phone and pushed every page off
    // the screen's edges with it.
    .dynamicTypeSize(...DynamicTypeSize.large)
    .padding(4)
    // The same floating glass capsule as iOS's own tab bar, just at the top.
    .modifier(GlassCapsule())
    .overlayPreferenceValue(BadgeAnchors.self) { anchors in
      GeometryReader { proxy in
        ForEach(items.filter { anchors[$0.tab] != nil }) { item in
          let icon = proxy[anchors[item.tab]!]
          TabBadge(count: item.badge)
            .position(x: icon.maxX + 2, y: icon.minY + 2)
        }
      }
      .allowsHitTesting(false)
      .accessibilityHidden(true)
    }
    .padding(.horizontal, TabBarMetrics.sideInset(compact))
    .padding(.top, 6)
    .animation(TabBarMotion.animation(reduceMotion), value: compact)
    .sensoryFeedback(.selection, trigger: selection)
  }
}

/// Each badged tab's icon frame, so the badges can sit on top of the glass.
private struct BadgeAnchors: PreferenceKey {
  static let defaultValue: [AppTab: Anchor<CGRect>] = [:]
  static func reduce(value: inout [AppTab: Anchor<CGRect>], nextValue: () -> [AppTab: Anchor<CGRect>]) {
    value.merge(nextValue()) { $1 }
  }
}

/// A tab's count: solid red, white number, never see-through.
private struct TabBadge: View {
  let count: Int
  var body: some View {
    Text("\(count)")
      .font(.caption2.weight(.bold))
      .monospacedDigit()
      .foregroundStyle(.white)
      .padding(.horizontal, 5)
      .frame(minWidth: 16, minHeight: 16)
      .background(Capsule().fill(Color(red: 1, green: 0.23, blue: 0.19)))
      .dynamicTypeSize(...DynamicTypeSize.large)
  }
}

/// The tab bar's shape, shared with what rides on it (the Availabilities
/// form bar), so the two read as siblings: same width, same glass, changing
/// together (Dylan 2026-12-22: "it should be standardized and match").
enum TabBarMetrics {
  /// Each side, outside the capsule: wider when slim, so it narrows.
  static func sideInset(_ compact: Bool) -> CGFloat { compact ? 28 : 12 }
  /// A riding bar's height: the full tab bar's, or one line when slim.
  static func ridingHeight(_ compact: Bool) -> CGFloat { compact ? 48 : 58 }
  /// Between a riding bar and the tab bar's glass.
  static let gap: CGFloat = 10
}

struct GlassCapsule: ViewModifier {
  func body(content: Content) -> some View {
    if #available(iOS 26.0, *) {
      content.glassEffect(.regular, in: Capsule())
    } else {
      content
        .background(.regularMaterial, in: Capsule())
        .overlay(Capsule().strokeBorder(Color.primary.opacity(0.08)))
        .shadow(color: .black.opacity(0.12), radius: 12, y: 4)
    }
  }
}

/// How the tab bar slims and grows. Anything riding on the bar (the
/// Availabilities form bar and its +) moves with THIS, in the same
/// transaction, so the two can never drift apart.
enum TabBarMotion {
  static func animation(_ reduceMotion: Bool) -> Animation? {
    reduceMotion ? nil : .smooth(duration: 0.3)
  }
}
