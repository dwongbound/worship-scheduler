import Foundation

// An org's look in the app: which built-in home-screen icon it uses and its
// accent colour. Set by an org admin (Account tab here, or Org settings on the
// web; PATCH /api/orgs/[id]) and read by every member from GET /api/me.
// Mirrors lib/orgBranding.ts.
//
// Icons are a fixed list because iOS can only switch to icons that were built
// into the app (alternate app icons); a picture can't be downloaded onto the
// home screen. Each key below has an `AppIcon-<key>` icon set in the app's
// asset catalog, except `classic`, which is the app's own primary icon.

public enum Branding {
  /// The icons the app ships, in picker order: (key, label). Keep in step with
  /// lib/orgBranding.ts APP_ICONS and ios/project.yml.
  public static let icons: [(key: String, label: String)] = [
    ("classic", "Classic tw"),
    ("rotaly", "Rotaly"),
    ("teal", "Teal"),
    ("navy", "Navy"),
    ("plum", "Plum"),
    ("crimson", "Crimson"),
    ("forest", "Forest"),
    ("sunset", "Sunset"),
    ("light", "Light"),
  ]

  public static let defaultIcon = "classic"
  /// The brand teal.
  public static let defaultColor: UInt32 = 0x3E8A9E

  /// One-tap colours (any hex is accepted). Same as the web's presets.
  public static let colorPresets: [UInt32] = [
    0x3E8A9E, 0x1E3A5F, 0x6B3FA0, 0xB3283C, 0x2F6B45, 0xE0762B, 0x4F46E5, 0xDB2777,
  ]

  /// What `UIApplication.setAlternateIconName` takes for a key: nil for the
  /// primary icon, and for a key this build doesn't carry (a newer server's
  /// icon on an older app stays on the primary rather than failing).
  public static func alternateIconName(for key: String?) -> String? {
    guard let key, key != defaultIcon, icons.contains(where: { $0.key == key }) else { return nil }
    return "AppIcon-\(key)"
  }

  /// Which icon goes on my home screen. The org's icon is the DEFAULT: it's
  /// what a member gets on first sign-in, and it keeps following the org for
  /// as long as they haven't chosen. Once they pick one for themselves, that
  /// pick wins and an org change never overwrites it. A pick this build no
  /// longer ships falls back to the org's, then the classic.
  public static func iconToShow(personal: String?, org: String?) -> String {
    if let personal, icons.contains(where: { $0.key == personal }) { return personal }
    if let org, icons.contains(where: { $0.key == org }) { return org }
    return defaultIcon
  }

  /// "#3e8a9e" / "3E8A9E" / "#abc" → 0x3E8A9E. nil when it isn't a colour.
  public static func parseHex(_ raw: String?) -> UInt32? {
    guard var body = raw?.trimmingCharacters(in: .whitespaces).lowercased() else { return nil }
    if body.hasPrefix("#") { body.removeFirst() }
    if body.count == 3 { body = body.map { "\($0)\($0)" }.joined() }
    guard body.count == 6, body.allSatisfy(\.isHexDigit) else { return nil }
    return UInt32(body, radix: 16)
  }

  /// 0x3E8A9E → "#3e8a9e", the form the server stores.
  public static func hexString(_ value: UInt32) -> String {
    let digits = String(value, radix: 16)
    return "#" + String(repeating: "0", count: max(0, 6 - digits.count)) + digits
  }

  /// `a` moved `t` of the way to `b`, per channel (t in 0...1).
  public static func mix(_ a: UInt32, _ b: UInt32, _ t: Double) -> UInt32 {
    func channel(_ v: UInt32, _ shift: UInt32) -> Double { Double((v >> shift) & 0xFF) }
    func blend(_ shift: UInt32) -> UInt32 {
      UInt32((channel(a, shift) * (1 - t) + channel(b, shift) * t).rounded()) << shift
    }
    return blend(16) | blend(8) | blend(0)
  }

  /// The accent on a dark background: lifted toward white so a navy or plum
  /// still reads on near-black (the web does the same with teal 600 → 400).
  public static func darkAccent(_ color: UInt32) -> UInt32 { mix(color, 0xFFFFFF, 0.3) }
  /// The soft tint behind a selected item, light and dark.
  public static func softLight(_ color: UInt32) -> UInt32 { mix(color, 0xFFFFFF, 0.85) }
  public static func softDark(_ color: UInt32) -> UInt32 { mix(color, 0x111827, 0.6) }

  /// Whose look the app wears: the org I picked, if I still belong to it;
  /// otherwise my first org by name. nil only with no orgs at all.
  public static func brandingOrg(_ orgs: [ApiMyOrg], preferred: String?) -> ApiMyOrg? {
    if let preferred, let org = orgs.first(where: { $0.orgId == preferred }) { return org }
    return orgs.min { $0.orgName.localizedCaseInsensitiveCompare($1.orgName) == .orderedAscending }
  }
}

extension APIClient {
  /// Org admin: change the org's icon and/or accent colour. nil leaves that
  /// one alone (the route applies only the fields it's sent).
  public func updateOrgLook(orgId: String, appIcon: String? = nil, brandColor: String? = nil) async throws {
    struct Body: Encodable { let appIcon: String?; let brandColor: String? }
    let _: Ignored = try await send(
      "PATCH", "/api/orgs/\(orgId)", body: Body(appIcon: appIcon, brandColor: brandColor)
    )
  }
}
