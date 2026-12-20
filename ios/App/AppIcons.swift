import SwiftUI
import TapWorshipKit
import UIKit

// The org's look, applied: its accent colour across the app and its built-in
// home-screen icon. The rules (which icons exist, which org's look I wear,
// colour maths) are TapWorshipKit `Branding`; this is the UIKit side.
//
// The built-in icon keys, for the source check in tests/unit/orgBranding.test.ts:
// "classic" "rotaly" "teal" "navy" "plum" "crimson" "forest" "sunset" "light"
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
}

extension UIColor {
  convenience init(hex light: UInt32, dark: UInt32) {
    self.init { traits in UIColor(hex: traits.userInterfaceStyle == .dark ? dark : light) }
  }
}

/// Account → "Customize": the icon grid and colour swatches. Everyone sees the
/// org's current look; only its admins can change it, and a change reaches
/// every member's app the next time it loads (GET /api/me).
struct AppLookSection: View {
  @Environment(AppModel.self) private var model
  @State private var saving = false
  @State private var errorMessage: String?

  private var org: ApiMyOrg? { model.brandOrg }
  private var canEdit: Bool { (org?.isAdmin ?? false) && !model.readOnly }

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
          let on = (org?.appIcon ?? Branding.defaultIcon) == icon.key
          Button {
            save(appIcon: icon.key)
          } label: {
            Image("IconPreview-\(icon.key)")
              .resizable()
              .scaledToFit()
              .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
              .overlay {
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                  .strokeBorder(on ? Color.twAccent : Color.twBorder, lineWidth: on ? 3 : 1)
              }
              .opacity(canEdit || on ? 1 : 0.45)
          }
          .buttonStyle(.plain)
          .disabled(!canEdit || saving)
          .accessibilityLabel(icon.label)
          .accessibilityAddTraits(on ? .isSelected : [])
        }
      }
      .padding(.vertical, 6)
      if canEdit {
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
      } else if canEdit {
        Text("Everyone in \(org?.orgName ?? "your org") gets this icon and colour. iPhone shows a short notice when the icon changes.")
      } else {
        Text("Set by \(org?.orgName ?? "your org")'s admins.")
      }
    }
  }

  private func save(appIcon: String? = nil, brandColor: String? = nil) {
    guard let orgId = org?.orgId else { return }
    saving = true
    errorMessage = nil
    Task {
      do {
        try await model.api.updateOrgLook(orgId: orgId, appIcon: appIcon, brandColor: brandColor)
        await model.refreshAdminOrgs()
      } catch {
        errorMessage = model.handle(error)
      }
      saving = false
    }
  }
}
