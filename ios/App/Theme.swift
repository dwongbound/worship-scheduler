import SwiftUI
import UIKit
import TapWorshipKit

// The web app's colors, so the app looks like the same product. The web is
// Tailwind: its `indigo-*` palette is remapped to the brand teal (favicon,
// #3E8A9E at 600), pages are gray-50 / gray-900, cards white / gray-800 with a
// gray-200 / gray-700 border (tailwind.config.ts, components/common/Card.tsx).
// The accent itself is the AccentColor asset (teal 600 light, teal 400 dark).

extension Color {
  // LIGHT MODE (Dylan 2026-12-22): white page, and nothing grey that isn't
  // disabled — grey reads as "off". Cards and controls take a faint wash of
  // the org's accent instead, so white-on-white still has edges. Dark mode
  // is unchanged (the web's gray-900 / 800 / 700).

  /// Page background: white / gray-900.
  static let twPage = Color(light: 0xFFFFFF, dark: 0x111827)
  /// Card / list row: the accent at ~5% on white / gray-800.
  static var twCard: Color { tinted(0.95, dark: 0x1F2937) }
  /// Card border and dividers: a cool hairline / gray-700.
  static let twBorder = Color(light: 0xE6EAEE, dark: 0x374151)
  /// Raised control (chips, pills, segmented tracks, round header buttons):
  /// the accent at ~10% / gray-700. Selected = the accent with white text.
  static var twFill: Color { tinted(0.90, dark: 0x374151) }

  /// The org's accent mixed toward white (light), a fixed colour (dark).
  private static func tinted(_ toWhite: Double, dark: UInt32) -> Color {
    Color(uiColor: UIColor { traits in
      traits.userInterfaceStyle == .dark
        ? UIColor(hex: dark)
        : UIColor(hex: Branding.mix(Brand.color, 0xFFFFFF, toWhite))
    })
  }
  /// The web's admin accent: amber-600 / amber-400 (components/Navbar.tsx).
  static let twAdmin = Color(light: 0xD97706, dark: 0xFBBF24)
  /// Teal tint behind a selected item: indigo-50 / indigo-900 at the web.
  static var twAccentSoft: Color { Color(uiColor: Brand.softUIColor) }
  /// The org's accent (Brand, AppIcons.swift): the brand teal unless the org
  /// picked its own. Use this, not `Color.twAccent`, which only ever reads
  /// the asset catalog.
  static var twAccent: Color { Color(uiColor: Brand.accentUIColor) }

  /// A status colour (green, orange, red…) as text on its own pale pill. Dark
  /// mode keeps it as is; light mode darkens it, since system green or orange
  /// on a 15% wash of itself reads at about 2:1 and fails as small text.
  static func pillText(_ tint: Color) -> Color {
    let base = UIColor(tint)
    return Color(uiColor: UIColor { traits in
      let c = base.resolvedColor(with: traits)
      guard traits.userInterfaceStyle != .dark else { return c }
      var h: CGFloat = 0, s: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
      guard c.getHue(&h, saturation: &s, brightness: &b, alpha: &a) else { return c }
      return UIColor(hue: h, saturation: s, brightness: b * 0.62, alpha: a)
    })
  }

  init(light: UInt32, dark: UInt32) {
    self.init(UIColor { traits in
      UIColor(hex: traits.userInterfaceStyle == .dark ? dark : light)
    })
  }
}

extension UIColor {
  convenience init(hex: UInt32) {
    self.init(
      red: CGFloat((hex >> 16) & 0xFF) / 255,
      green: CGFloat((hex >> 8) & 0xFF) / 255,
      blue: CGFloat(hex & 0xFF) / 255,
      alpha: 1
    )
  }
}

extension View {
  /// A List or Form on the web's page color. (Each list's rows get the card
  /// color from a `.listRowBackground` around its contents: set on the List
  /// itself it never reaches the rows.)
  /// `clearsAdd`: the page has a floating + button, so the list leaves room
  /// for it too and its last rows can scroll out from under it.
  func twList(clearsAdd: Bool = false) -> some View {
    self
      .scrollContentBackground(.hidden)
      .background(Color.twPage)
      .modifier(ReportsScroll())
      .modifier(ClearsTabBar(extra: clearsAdd ? 72 : 0))
  }
}

/// Tells the tab bar which way this list is scrolling (iOS 18+).
private struct ReportsScroll: ViewModifier {
  @Environment(AppModel.self) private var model
  func body(content: Content) -> some View {
    if #available(iOS 18.0, *) {
      // The offset, clamped to the list's real range: the rubber-band past
      // either end isn't a scroll, and reading it as one flipped the tab bar
      // big/small at the end of every list (part of the Availabilities
      // end-of-list glitch on a phone).
      content.onScrollGeometryChange(for: CGFloat.self) { geo in
        let y = geo.contentOffset.y + geo.contentInsets.top
        let maxY = geo.contentSize.height + geo.contentInsets.top + geo.contentInsets.bottom - geo.containerSize.height
        return min(max(y, 0), max(maxY, 0))
      } action: { old, new in
        model.scrolled(from: old, to: new)
      }
    } else {
      content
    }
  }
}

/// Room at the end of a list for the floating tab bar, so its last row can
/// scroll clear of it (the list still runs underneath the glass).
private struct ClearsTabBar: ViewModifier {
  @Environment(\.tabBarHeight) private var barHeight
  /// More room on top of the bar's, for a floating + button.
  var extra: CGFloat = 0
  func body(content: Content) -> some View {
    content.contentMargins(.bottom, barHeight + extra, for: .scrollContent)
  }
}

/// The app's shared animation curves (2026-12-25), so a screen loading on
/// one tab settles the same way it does on the next. Each page used to spell
/// these out itself, and the same intent drifted between 0.3 and 0.35s.
enum Motion {
  /// A loaded screen replacing its skeleton or spinner: a calm cross-fade.
  static let reveal = Animation.easeInOut(duration: 0.35)
  /// A screen's phase changing (loading → loaded → failed) under `.animation`.
  static let phase = Animation.smooth(duration: 0.3)
}
