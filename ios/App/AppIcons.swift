import SwiftUI
import TapWorshipKit
import UIKit

// The org's look, applied: its accent colour across the app and its built-in
// home-screen icon. The rules (which icons exist, which org's look I wear,
// colour maths) are TapWorshipKit `Branding`; this is the UIKit side.
//
// The built-in icon keys, for the source check in tests/unit/orgBranding.test.ts:
// "classic" "ink" "paper" "teal" "amber"
// Each non-classic key is an `AppIcon-<key>` set in Assets.xcassets, listed in
// project.yml's ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES, and has an
// `IconPreview-<key>` image for the picker (an app icon set can't be shown
// as an ordinary image).

enum Brand {
  private static let colorKey = "brand.color"

  /// The accent in force, remembered between launches so the first frame is
  /// already in the org's colour rather than flashing teal.
  private(set) static var color: UInt32 =
    Branding.parseHex(UserDefaults.standard.string(forKey: colorKey)) ?? Branding.defaultColor

  /// The accent as a UIColor, light and dark. The default keeps the asset
  /// catalog's hand-picked pair (teal 600 / 400); any other colour is lifted
  /// toward white in dark mode by the same rule.
  static var accentUIColor: UIColor {
    let c = color
    if c == Branding.defaultColor, let asset = UIColor(named: "AccentColor") { return asset }
    return UIColor { traits in
      UIColor(hex: traits.userInterfaceStyle == .dark ? Branding.darkAccent(c) : c)
    }
  }

  static var softUIColor: UIColor {
    let c = color
    if c == Branding.defaultColor { return UIColor(hex: 0xDCEEF2, dark: 0x2B4C56) }
    return UIColor(hex: Branding.softLight(c), dark: Branding.softDark(c))
  }

  /// Switch the app to a new accent. UIKit's own controls follow through the
  /// appearance proxy and every open window; SwiftUI follows because the root
  /// view is rebuilt on `AppModel.brandColor`.
  static func apply(color new: UInt32) {
    color = new
    UserDefaults.standard.set(Branding.hexString(new), forKey: colorKey)
    UIView.appearance().tintColor = accentUIColor
    for scene in UIApplication.shared.connectedScenes {
      for window in (scene as? UIWindowScene)?.windows ?? [] { window.tintColor = accentUIColor }
    }
  }

  /// Put the org's icon on the home screen. A no-op when it's already the one
  /// showing: iOS shows a "You have changed the icon" alert on every switch,
  /// so it must never be called just because a screen loaded.
  @MainActor
  static func applyIcon(_ key: String?) {
    let app = UIApplication.shared
    guard app.supportsAlternateIcons, app.applicationState == .active else { return }
    let name = Branding.alternateIconName(for: key)
    guard app.alternateIconName != name else { return }
    app.setAlternateIconName(name) { _ in }
  }

  // The splash's look, remembered for the next launch (it shows before
  // anything loads). Kept on sign-out, so a returning member still sees their
  // org's; a phone that never signed in has none and shows the defaults.
  private static let splashKey = "brand.splash"

  static func rememberSplash(_ look: Branding.SplashLook) {
    guard let data = try? JSONEncoder().encode(look) else { return }
    UserDefaults.standard.set(data, forKey: splashKey)
  }

  static var rememberedSplash: Branding.SplashLook {
    guard let data = UserDefaults.standard.data(forKey: splashKey),
          let look = try? JSONDecoder().decode(Branding.SplashLook.self, from: data)
    else { return Branding.SplashLook() }
    return look
  }
}

extension UIColor {
  convenience init(hex light: UInt32, dark: UInt32) {
    self.init { traits in UIColor(hex: traits.userInterfaceStyle == .dark ? dark : light) }
  }
}

/// Admin → org settings (gear): the org's look. The icon is chosen on the
/// web (Org settings → Customize; Dylan 2026-12-20: "only through the web
/// app"), so here it's shown, not picked; the accent colour can be picked.
/// Both reach every member's app the next time it loads (GET /api/me). It
/// lives under Admin, not Account (Dylan 2026-12-22: Account is per user).
struct OrgLookSection: View {
  @Environment(AppModel.self) private var model
  let org: ApiMyOrg
  @State private var saving = false
  @State private var errorMessage: String?
  /// The site refused the colour as a field it doesn't know (an older site).
  @State private var siteTooOld = false

  /// Colours can be picked only on a site that stores them.
  private var lookSupported: Bool { org.serverHasLook && !siteTooOld }
  private var icon: String { org.appIcon ?? Branding.defaultIcon }
  private var iconLabel: String {
    Branding.icons.first { $0.key == icon }?.label ?? "Classic tw"
  }

  var body: some View {
    Section {
      HStack(spacing: 12) {
        Image("IconPreview-\(icon)")
          .resizable()
          .scaledToFit()
          .frame(width: 44, height: 44)
          .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
          .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 2) {
          Text("App icon")
          Text(iconLabel).font(TW.subheadline).foregroundStyle(.secondary)
        }
      }
      .accessibilityElement(children: .combine)
      if !model.readOnly {
        // Two rows of four: eight 44pt targets don't fit across a phone,
        // and in one row the outer swatches ran off the card.
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 4), spacing: 4) {
          ForEach(Branding.colorPresets, id: \.self) { color in
            let on = Branding.parseHex(org.brandColor) ?? Branding.defaultColor
            Button {
              save(brandColor: Branding.hexString(color))
            } label: {
              Circle()
                .fill(Color(uiColor: UIColor(hex: color)))
                .frame(width: 28, height: 28)
                .overlay { if on == color { Circle().strokeBorder(Color.primary, lineWidth: 2).padding(-4) } }
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(saving || !lookSupported)
            .opacity(lookSupported ? 1 : 0.4)
            .accessibilityLabel(Branding.colorName(color))
            .accessibilityAddTraits(on == color ? .isSelected : [])
          }
        }
        .frame(maxWidth: .infinity)
      }
    } header: {
      Text("Look")
    } footer: {
      if let errorMessage {
        Text(errorMessage).foregroundStyle(.red)
      } else if !lookSupported {
        Text("Colours arrive with the next site update.")
      } else {
        Text("Colour applies to everyone in \(org.orgName). The icon is set on the website.")
      }
    }
  }

  /// Save the org's accent colour.
  private func save(brandColor: String) {
    saving = true
    errorMessage = nil
    Task {
      do {
        try await model.api.updateOrgLook(orgId: org.orgId, brandColor: brandColor)
        await model.refreshAdminOrgs()
      } catch APIError.server(status: 400, _) {
        // An older site that has no colour field: say so quietly, not in red.
        siteTooOld = true
      } catch {
        errorMessage = model.handle(error)
      }
      saving = false
    }
  }
}

/// Admin's gear: the settings of the org picked in the Admin header.
struct OrgSettingsSheet: View {
  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  @State private var inviting = false
  /// How many are in every group chat, for the row (nil until loaded).
  @State private var everyChatCount: Int?

  var body: some View {
    NavigationStack {
      List {
        if let org = model.adminOrg {
          // First on the page (Dylan 2026-12-22): the same invite drawer as
          // Admin › Team › +, QR code and tap-to-copy key, for this org.
          Section {
            Button { inviting = true } label: {
              Label {
                Text("Invite people").foregroundStyle(Color.primary)
              } icon: {
                Image(systemName: "qrcode").foregroundStyle(Color.twAdmin)
              }
            }
          } footer: {
            Text("The QR code and join key for \(org.orgName).")
          }
          OrgLookSection(org: org)
          Section {
            NavigationLink {
              EveryChatView(orgId: org.orgId) { everyChatCount = GroupChats.everyChat($0).count }
            } label: {
              LabeledContent {
                Text(everyChatCount.map { $0 == 1 ? "1 person" : "\($0) people" } ?? "")
              } label: {
                Label {
                  Text("In every group chat")
                } icon: {
                  Image(systemName: "bubble.left.and.bubble.right").foregroundStyle(Color.twAdmin)
                }
              }
            }
          } footer: {
            Text("Added to every Slack group chat for \(org.orgName), on top of who's on the set.")
          }
          Section {
            NavigationLink {
              OrgNotificationsView(fixedOrgId: org.orgId)
            } label: {
              Label {
                Text("Notifications")
              } icon: {
                Image(systemName: "bell.badge").foregroundStyle(Color.twAdmin)
              }
            }
          } footer: {
            Text("Which Slack messages the app sends for \(org.orgName).")
          }
        }
      }
      .listRowBackground(Color.twCard)
      .listStyle(.insetGrouped)
      .twList()
      .navigationTitle(model.adminOrg.map { "\($0.orgName) settings" } ?? "Org settings")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
      }
    }
    // Admin amber (Dylan 2026-12-22: "yellow to represent its admin
    // settings"), the Admin tab's own colour. The org's accent picker inside
    // still shows the org's real colours.
    .tint(Color.twAdmin)
    .sheet(isPresented: $inviting) { InviteSheet() }
    .task(id: model.adminOrgID) {
      guard let orgId = model.adminOrgID,
            let users = try? await model.api.adminUsers(orgId: orgId) else { return }
      everyChatCount = GroupChats.everyChat(users).count
    }
  }
}
