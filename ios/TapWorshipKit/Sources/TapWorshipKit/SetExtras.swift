import Foundation

// What a set's page does beyond showing it, matching the web's set modal on a
// phone: the notes log and composer, who's free for a practice, and My Schedule'
// "Confirm all".

/// One entry in a set's activity log (GET /api/sets/[id]/history).
public struct ApiSetHistoryEvent: Codable, Hashable, Identifiable, Sendable {
  public let id: String
  public let type: String
  public let detail: String?
  public let createdAt: Date
  public let actor: ApiUserRef?
}

/// GET /api/sets/[id]/practices/[practiceId]/availability.
public struct PracticeAvailability: Codable, Hashable, Sendable {
  public struct Person: Codable, Hashable, Identifiable, Sendable {
    public let userId: String
    public let name: String
    public let roles: [RoleKey]
    public let free: Bool
    public var id: String { userId }
  }
  public let people: [Person]

  /// Free people first, then busy, each alphabetical — who you can count on
  /// reads at the top.
  public var sorted: [Person] {
    people.sorted { a, b in
      if a.free != b.free { return a.free }
      return a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending
    }
  }
}

public enum SetNotes {
  /// Who may post a note: an org admin, or the set's worship leader (the web's
  /// `canEditNotes` in SetDetailModal; the PATCH route enforces the same).
  public static func canPost(on set: ApiSet, userId: String?, isOrgAdmin: Bool) -> Bool {
    if isOrgAdmin { return true }
    guard let userId else { return false }
    return set.assignments.contains { $0.role == "WORSHIP_LEADER" && $0.user.id == userId }
  }

  /// The note itself out of a logged line (lib/setNotes.ts noteTextFromDetail):
  /// `added a note: "Bring cables"` → `Bring cables`; a line with no quoted
  /// excerpt ("cleared the notes") comes back as it is.
  public static func text(fromDetail detail: String?) -> String {
    let text = (detail ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard let open = text.firstIndex(of: "\""), text.hasSuffix("\""), text.index(after: open) < text.endIndex else { return text }
    let inner = text[text.index(after: open)..<text.index(before: text.endIndex)]
    return String(inner)
  }

  /// The text to send, or nil when there's nothing to say.
  public static func ready(_ draft: String) -> String? {
    let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    return text.isEmpty ? nil : text
  }
}

extension APIClient {
  /// The set's NOTES_CHANGED entries, newest first.
  public func noteLog(setId: String) async throws -> [ApiSetHistoryEvent] {
    try await send("GET", "/api/sets/\(setId)/history?types=NOTES_CHANGED")
  }

  /// Post a note. Like the web, the latest note becomes the set's notes and
  /// the server logs the change.
  public func postNote(setId: String, text: String) async throws {
    struct Body: Encodable { let notes: String }
    let _: Ignored = try await send("PATCH", "/api/sets/\(setId)", body: Body(notes: text))
  }

  public func practiceAvailability(setId: String, practiceId: String) async throws -> PracticeAvailability {
    try await send("GET", "/api/sets/\(setId)/practices/\(practiceId)/availability")
  }

  /// Confirm every pending seat of mine. Answers how many changed.
  public func confirmAll() async throws -> Int {
    struct Answer: Decodable { let confirmed: Int }
    let answer: Answer = try await send("POST", "/api/assignments/confirm-all")
    return answer.confirmed
  }
}

// MARK: - Set options, team chat, playlist (parity with SetDetailModal)

/// The set's admin switches, as PATCH /api/sets/:id takes them. Only the
/// fields set are sent; `chatLeadDays` is sent even when nil, because nil
/// there is an answer ("no chat"), not "leave it".
public struct SetOptionsPatch: Encodable, Sendable {
  public var isPrivate: Bool?
  public var requiresMD: Bool?
  public var chatLeadDays: Int??

  public init(isPrivate: Bool? = nil, requiresMD: Bool? = nil, chatLeadDays: Int?? = nil) {
    self.isPrivate = isPrivate
    self.requiresMD = requiresMD
    self.chatLeadDays = chatLeadDays
  }

  enum CodingKeys: String, CodingKey { case isPrivate, requiresMD, groupChatLeadDays }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encodeIfPresent(isPrivate, forKey: .isPrivate)
    try c.encodeIfPresent(requiresMD, forKey: .requiresMD)
    if let lead = chatLeadDays {
      if let days = lead { try c.encode(days, forKey: .groupChatLeadDays) } else { try c.encodeNil(forKey: .groupChatLeadDays) }
    }
  }
}

public enum SetOptions {
  /// The choices offered for "Create group chat": off, or N days before.
  public static let leadDayChoices: [Int?] = [nil, 1, 2, 3, 5, 7, 14]

  public static func leadLabel(_ days: Int?) -> String {
    guard let days else { return "Off" }
    return days == 1 ? "1 day before" : "\(days) days before"
  }

  /// The web's rule for "Message team": an org admin, or someone playing.
  public static func canMessageTeam(_ set: ApiSet, userId: String?, isOrgAdmin: Bool) -> Bool {
    isOrgAdmin || set.assignments.contains { $0.user.id == userId }
  }

  /// My own seats on a set that still want a yes.
  public static func myPending(_ set: ApiSet, userId: String?) -> [ApiAssignment] {
    set.assignments.filter { $0.user.id == userId && $0.status == .pending }
  }

  /// A playlist link worth opening (http/https only).
  public static func playlistURL(_ set: ApiSet) -> URL? {
    guard let raw = set.spotifyPlaylistUrl?.trimmingCharacters(in: .whitespaces), !raw.isEmpty,
          let url = URL(string: raw), let scheme = url.scheme?.lowercased(),
          scheme == "https" || scheme == "http" else { return nil }
    return url
  }
}

public struct SlackStatus: Decodable, Sendable {
  public let enabled: Bool
}

public struct MessageTeamResult: Decodable, Sendable {
  public let ok: Bool?
  /// Why no playlist link went with the intro, when there's a reason.
  public let playlistNote: String?
}

extension APIClient {
  public func updateSetOptions(setId: String, _ patch: SetOptionsPatch) async throws {
    let _: Ignored = try await send("PATCH", "/api/sets/\(setId)", body: patch)
  }

  /// Can this org send Slack messages right now?
  public func slackStatus(orgId: String) async throws -> SlackStatus {
    try await send("GET", "/api/slack/status?orgId=\(orgId)")
  }

  /// Open (or reuse) the set's Slack group chat and post the intro.
  public func messageTeam(setId: String) async throws -> MessageTeamResult {
    try await send("POST", "/api/sets/\(setId)/slack-group")
  }
}

// MARK: - One set's team shape

/// How many seats a set wants in each of its team's roles — the web's
/// SlotCapacityEditor. A set with no override follows its team's defaults.
public enum SetShape {
  /// lib/constants.ts MAX_SLOTS_PER_ROLE.
  public static let maxPerRole = 20

  public struct Row: Identifiable, Hashable, Sendable {
    public let key: RoleKey
    public let label: String
    public let defaultCount: Int
    public var id: RoleKey { key }
  }

  /// The team's seat roles, in its order.
  public static func rows(_ set: ApiSet) -> [Row] {
    SetCalendar.slotted(set.team?.roles ?? SetCalendar.defaultCatalog)
      .map { Row(key: $0.key, label: $0.label, defaultCount: $0.defaultCount) }
  }

  /// Every role's count right now: the set's override, else the default.
  public static func counts(_ set: ApiSet) -> SlotCapacityMap {
    Dictionary(uniqueKeysWithValues: rows(set).map { ($0.key, set.slotCapacities?[$0.key] ?? $0.defaultCount) })
  }

  /// What to store: nil when every count is the team's default, so the set
  /// keeps following the team if its defaults change later.
  public static func stored(_ counts: SlotCapacityMap, rows: [Row]) -> SlotCapacityMap? {
    rows.allSatisfy { (counts[$0.key] ?? $0.defaultCount) == $0.defaultCount } ? nil : counts
  }

  /// "8 seats" / "8 seats · custom".
  public static func summary(_ set: ApiSet) -> String {
    let total = counts(set).values.reduce(0, +)
    let seats = total == 1 ? "1 seat" : "\(total) seats"
    return set.slotCapacities == nil ? seats : "\(seats) · custom"
  }
}

/// PATCH /api/sets/[id] { slotCapacities } — null goes back to the default.
public struct SetShapePatch: Encodable {
  public let slotCapacities: SlotCapacityMap?
  public init(slotCapacities: SlotCapacityMap?) { self.slotCapacities = slotCapacities }
  enum CodingKeys: String, CodingKey { case slotCapacities }
  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    if let slotCapacities { try c.encode(slotCapacities, forKey: .slotCapacities) }
    else { try c.encodeNil(forKey: .slotCapacities) }
  }
}

extension APIClient {
  public func updateSetShape(setId: String, _ shape: SlotCapacityMap?) async throws {
    let _: Ignored = try await send("PATCH", "/api/sets/\(setId)", body: SetShapePatch(slotCapacities: shape))
  }
}
