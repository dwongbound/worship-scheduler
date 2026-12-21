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

/// Account → "Customize". Two layers, matching `Branding.iconToShow`:
/// - the ICON grid is mine: anyone can pick their own home-screen icon. Until
///   they do, they get their org's default (that's what first sign-in shows),
///   and an admin changing the default never overrides a pick.
/// - the org's DEFAULT icon and its accent colour are the admins': an admin
///   makes the icon they're showing the org default, and picks the colour.
///   Both reach every member's app the next time it loads (GET /api/me).
struct AppLookSection: View {
  @Environment(AppModel.self) private var model
  @State private var saving = false
  @State private var errorMessage: String?

  private var org: ApiMyOrg? { model.brandOrg }
  private var isAdmin: Bool { (org?.isAdmin ?? false) && !model.readOnly }
  private var orgName: String { org?.orgName ?? "your org" }
  private var orgDefault: String { Branding.iconToShow(personal: nil, org: org?.appIcon) }

  var body: some View {
    Section {
      if model.myOrgs.count > 1 {
        Picker("Organization", selection: Binding(
          get: { org?.orgId ?? "" },
          set: { model.chooseBrandOrg($0) }
        )) {
          ForEach(model.myOrgs) { Text($0.orgName).tag($0.orgId) }
        }
      }
      LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: 5), spacing: 12) {
        ForEach(Branding.icons, id: \.key) { icon in
          let on = model.iconShown == icon.key
          Button {
            // Picking the org's own default is the same as following it.
            model.choosePersonalIcon(icon.key == orgDefault ? nil : icon.key)
          } label: {
            Image("IconPreview-\(icon.key)")
              .resizable()
              .scaledToFit()
              .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
              .overlay {
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                  .strokeBorder(on ? Color.twAccent : Color.twBorder, lineWidth: on ? 3 : 1)
              }
              .overlay(alignment: .bottomTrailing) {
                if icon.key == orgDefault {
                  Image(systemName: "building.2.fill")
                    .font(.system(size: 9, weight: .bold))
                    .foregroundStyle(.white)
                    .padding(4)
                    .background(Circle().fill(Color.twAccent))
                    .offset(x: 4, y: 4)
                    .accessibilityHidden(true)
                }
              }
          }
          .buttonStyle(.plain)
          .accessibilityLabel(icon.key == orgDefault ? "\(icon.label), \(orgName) default" : icon.label)
          .accessibilityAddTraits(on ? .isSelected : [])
        }
      }
      .padding(.vertical, 6)
      if model.personalIcon != nil {
        Button("Use \(orgName)'s default icon") { model.choosePersonalIcon(nil) }
      }
      if isAdmin {
        if model.iconShown != orgDefault {
          Button {
            save(appIcon: model.iconShown, thenFollow: true)
          } label: {
            Label("Make this \(orgName)'s default", systemImage: "building.2")
          }
          .disabled(saving)
        }
        HStack(spacing: 10) {
          ForEach(Branding.colorPresets, id: \.self) { color in
            let on = Branding.parseHex(org?.brandColor) ?? Branding.defaultColor
            Button {
              save(brandColor: Branding.hexString(color))
            } label: {
              Circle()
                .fill(Color(uiColor: UIColor(hex: color)))
                .frame(width: 28, height: 28)
                .overlay { if on == color { Circle().strokeBorder(Color.primary, lineWidth: 2).padding(-4) } }
            }
            .buttonStyle(.plain)
            .disabled(saving)
            .accessibilityLabel(Branding.hexString(color))
          }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 6)
      }
    } header: {
      Text("Customize")
    } footer: {
      if let errorMessage {
        Text(errorMessage).foregroundStyle(.red)
      } else if isAdmin {
        Text("Your icon is just for you. The marked one is \(orgName)'s default, which new members start with; the colour is for everyone in \(orgName). iPhone shows a short notice when the icon changes.")
      } else {
        Text("Your icon is just for you. The marked one is \(orgName)'s default. iPhone shows a short notice when the icon changes.")
      }
    }
  }

  /// Save the org's default icon and/or colour. After making the icon I'm
  /// showing the default, I follow the default again rather than keeping a
  /// pick that now says the same thing.
  private func save(appIcon: String? = nil, brandColor: String? = nil, thenFollow: Bool = false) {
    guard let orgId = org?.orgId else { return }
    saving = true
    errorMessage = nil
    Task {
      do {
        try await model.api.updateOrgLook(orgId: orgId, appIcon: appIcon, brandColor: brandColor)
        await model.refreshAdminOrgs()
        if thenFollow { model.choosePersonalIcon(nil) }
      } catch {
        errorMessage = model.handle(error)
      }
      saving = false
    }
  }
}
