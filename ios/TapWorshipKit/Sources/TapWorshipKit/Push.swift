import Foundation

/// iPhone push notifications: where a tap goes, the token's spelling, the
/// person's own switches, and the routes (lib/push, api/mobile/push).
public enum PushDestination: Equatable, Hashable, Sendable {
  case set(String)
  case availability
  case approvals
  case mySchedule

  /// The `path` a push carries (the DM's first link) → the screen to open.
  /// "/calendar?set=X" and "/set-manager?set=X" open set X; "/schedule" is
  /// Availabilities, "/approvals" Admin › Approvals, "/set-manager" My Schedule.
  public static func parse(_ path: String?) -> PushDestination? {
    guard let path, let parts = URLComponents(string: path) else { return nil }
    if let id = parts.queryItems?.first(where: { $0.name == "set" })?.value, !id.isEmpty {
      return .set(id)
    }
    switch parts.path {
    case "/schedule": return .availability
    case "/approvals": return .approvals
    case "/set-manager": return .mySchedule
    default: return nil
    }
  }
}

public enum PushToken {
  /// APNs hands the app raw bytes; the server stores them as hex.
  public static func hex(_ data: Data) -> String {
    data.map { String(format: "%02x", $0) }.joined()
  }
}

public enum PushPrefs {
  /// The kinds a person can switch for themselves. The morning summary isn't
  /// pushed, so it isn't here; the approvals one is only for admins.
  public static func kinds(isAdmin: Bool) -> [OrgNotifications.Kind] {
    OrgNotifications.kinds.filter {
      $0.key != "DAILY_DIGEST" && (isAdmin || $0.key != "APPROVAL_PENDING")
    }
  }
}

public struct ApiPushPrefs: Decodable, Sendable {
  public let prefs: [String: Bool]
}

extension APIClient {
  /// Tell the server this phone can get my notifications.
  public func registerPush(token: String, sandbox: Bool, bundleId: String) async throws {
    struct Body: Encodable { let token: String; let environment: String; let bundleId: String }
    let _: Ignored = try await send(
      "POST", "/api/mobile/push",
      body: Body(token: token, environment: sandbox ? "sandbox" : "production", bundleId: bundleId)
    )
  }

  /// Stop sending to this phone (on sign-out).
  public func unregisterPush(token: String) async throws {
    struct Body: Encodable { let token: String }
    let _: Ignored = try await send("DELETE", "/api/mobile/push", body: Body(token: token))
  }

  public func pushPrefs() async throws -> ApiPushPrefs {
    try await send("GET", "/api/me/push-prefs")
  }

  public func setPushPref(key: String, on: Bool) async throws {
    struct Body: Encodable { let prefs: [String: Bool] }
    let _: Ignored = try await send("PATCH", "/api/me/push-prefs", body: Body(prefs: [key: on]))
  }

  /// One set, in the shape a calendar row has (GET /api/sets/[id]).
  public func set(id: String) async throws -> ApiSet {
    try await send("GET", "/api/sets/\(id)")
  }
}
