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
    ("ink", "Rotaly"),
    ("paper", "Rotaly paper"),
    ("teal", "Rotaly teal"),
    ("amber", "Rotaly amber"),
  ]

  public static let defaultIcon = "classic"
  /// The icons that ARE the Rotaly mark (lib/orgBranding.ts ROTALY_ICONS).
  public static let rotalyIcons: Set<String> = ["ink", "paper", "teal", "amber"]

  /// The name and line the loading screen shows when an org set none (the
  /// web's DEFAULT_APP_NAME / DEFAULT_LOADING_MESSAGE).
  public static let defaultAppName = "Rotaly"
  public static let defaultLoadingMessage = "\"Let's give a clap offering!\" — Joe Lee"

  /// What the splash wears: remembered from the last org look this phone saw,
  /// since the splash shows before anything has loaded. Defaults = Classic
  /// tw, "Rotaly" and the default line (`loadingMessage` nil = that line).
  public struct SplashLook: Codable, Equatable, Sendable {
    public var appName: String
    public var appIcon: String
    public var loadingMessage: String?
    public init(appName: String = Branding.defaultAppName, appIcon: String = Branding.defaultIcon, loadingMessage: String? = nil) {
      self.appName = appName
      self.appIcon = appIcon
      self.loadingMessage = loadingMessage
    }
    /// Whether the name replaces the Rotaly wordmark.
    public var customName: String? { appName == Branding.defaultAppName ? nil : appName }
    /// Whether an org icon replaces the Rotaly mark.
    public var customIcon: String? { appIcon == Branding.defaultIcon ? nil : appIcon }
    /// The icon the loading screens show in place of the Rotaly wheel: only
    /// an org's own pick that isn't itself a Rotaly mark (ink, paper, teal,
    /// amber are the wheel in other colours, so they get the wheel).
    public var splashIcon: String? {
      guard let icon = customIcon, !Branding.rotalyIcons.contains(icon) else { return nil }
      return icon
    }
  }

  /// The splash look for an org (nil = no org yet) and the icon on show.
  public static func splashLook(org: ApiMyOrg?, icon: String) -> SplashLook {
    let name = org?.appName?.trimmingCharacters(in: .whitespaces)
    let line = org?.loadingMessage?.trimmingCharacters(in: .whitespaces)
    return SplashLook(
      appName: (name?.isEmpty == false ? name : nil) ?? defaultAppName,
      appIcon: icon,
      loadingMessage: (line?.isEmpty == false && line != defaultLoadingMessage) ? line : nil
    )
  }
  /// The brand teal.
  public static let defaultColor: UInt32 = 0x3E8A9E

  /// One-tap colours (any hex is accepted). Same as the web's presets.
  public static let colorPresets: [UInt32] = [
    0x3E8A9E, 0x1E3A5F, 0x6B3FA0, 0xB3283C, 0x2F6B45, 0xE0762B, 0x4F46E5, 0xDB2777,
  ]

  /// What VoiceOver calls each preset, in the same order.
  public static let colorPresetNames = ["Teal", "Navy", "Purple", "Red", "Green", "Orange", "Indigo", "Pink"]

  public static func colorName(_ color: UInt32) -> String {
    colorPresets.firstIndex(of: color).map { colorPresetNames[$0] } ?? hexString(color)
  }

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
  /// longer ships falls back to the org's, then the default.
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

/// The All / one-org switch on Calendar and My Schedule (the web's OrgChips).
/// nil = All, the default.
public enum OrgFilter {
  /// Whether an item of `orgId` shows under `selected`. An item with no org
  /// shows everywhere rather than vanishing.
  public static func shows(orgId: String?, selected: String?) -> Bool {
    guard let selected, let orgId else { return true }
    return orgId == selected
  }
  /// The selection to use: a remembered org the person has since left reads
  /// as All.
  public static func resolved(_ remembered: String?, orgIds: [String]) -> String? {
    guard let remembered, orgIds.contains(remembered), orgIds.count > 1 else { return nil }
    return remembered
  }
}

// MARK: - Join key (Org settings › General on the web)

public struct ApiOrgKey: Decodable, Sendable {
  public let name: String
  public let joinKey: String
}

public enum JoinKey {
  /// What Share sends: who it's for, where to go, and the key.
  public static func invite(orgName: String, key: String, appName: String, site: URL) -> String {
    "Join \(orgName) on \(appName): \(link(key: key, site: site).absoluteString) (key: \(key))"
  }

  /// The key in something scanned: an invite QR's join link
  /// (…/join?key=K), or a bare key. nil for anything else (a web address
  /// that isn't a join link, empty text).
  public static func parse(scanned raw: String) -> String? {
    let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { return nil }
    if let url = URL(string: text), let scheme = url.scheme?.lowercased(), ["http", "https", "tapworship"].contains(scheme) {
      let isJoin = url.path.hasSuffix("/join") || url.host == "join"
      let key = URLComponents(url: url, resolvingAgainstBaseURL: false)?
        .queryItems?.first { $0.name == "key" }?.value?
        .trimmingCharacters(in: .whitespaces)
      guard isJoin, let key, !key.isEmpty else { return nil }
      return key
    }
    // A bare key: one word, no spaces.
    return text.contains(where: \.isWhitespace) ? nil : text
  }

  /// The join page with the key filled in: what the invite QR code holds.
  /// The web's /join reads ?key= (lib/joinLink.ts).
  public static func link(key: String, site: URL) -> URL {
    var parts = URLComponents(url: site.appendingPathComponent("join"), resolvingAgainstBaseURL: false)!
    parts.queryItems = [URLQueryItem(name: "key", value: key)]
    return parts.url!
  }
}

extension APIClient {
  /// The org's join key. Org admins only.
  public func orgKey(orgId: String) async throws -> ApiOrgKey {
    try await send("GET", "/api/orgs/\(orgId)")
  }

  /// A fresh random key; the old one stops working at once.
  public func rotateJoinKey(orgId: String) async throws -> ApiOrgKey {
    struct Body: Encodable { let rotateKey = true }
    return try await send("PATCH", "/api/orgs/\(orgId)", body: Body())
  }
}

// MARK: - The org's Slack DMs (Org settings › Notifications on the web)

public struct ApiOrgNotifications: Decodable, Sendable {
  /// Only the types an admin has decided on; a missing one is ON.
  public let notificationPrefs: [String: Bool]?
  public let digestUpcomingDays: Int?
}

public enum OrgNotifications {
  public struct Kind: Hashable, Sendable {
    public let key: String
    public let label: String
  }

  /// lib/notificationPrefs.ts NOTIFICATION_TYPES, in its order.
  public static let kinds: [Kind] = [
    .init(key: "COVER_REQUESTED", label: "Cover needed"),
    .init(key: "COVER_TAKEN", label: "Cover picked up"),
    .init(key: "COVER_DECLINED", label: "Someone passed on a cover"),
    .init(key: "SWAP_PROPOSED", label: "Swap offered"),
    .init(key: "SWAP_RESOLVED", label: "Swap answered"),
    .init(key: "ROSTER_CHANGE", label: "Added to or taken off a set"),
    .init(key: "AVAILABILITY_REQUEST", label: "Availability request"),
    .init(key: "APPROVAL_PENDING", label: "Approval waiting (admins)"),
    .init(key: "DAILY_DIGEST", label: "Morning summary"),
  ]

  /// Unrecorded = on, like the web, so nothing goes quiet by accident.
  public static func isOn(_ key: String, in prefs: [String: Bool]?) -> Bool {
    prefs?[key] ?? true
  }
}

extension APIClient {
  public func orgNotifications(orgId: String) async throws -> ApiOrgNotifications {
    try await send("GET", "/api/orgs/\(orgId)")
  }

  /// Switch one kind of DM on or off for the whole org (the server merges).
  public func setOrgNotification(orgId: String, key: String, on: Bool) async throws {
    struct Body: Encodable { let notificationPrefs: [String: Bool] }
    let _: Ignored = try await send("PATCH", "/api/orgs/\(orgId)", body: Body(notificationPrefs: [key: on]))
  }
}
