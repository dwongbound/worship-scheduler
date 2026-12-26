import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// The admin half of the app: Approvals and Team, the two admin pages that
// are a phone's job (approve a cover from the parking lot; pause someone who
// just told you they're away). Mirrors app/approvals and app/users. The web's
// Create tab (generating a schedule) stays on the web: its review workspace
// refuses phone widths there too (lib/layout.ts PREVIEW_MIN_WIDTH).

/// One org I belong to, with its name — from GET /api/me.
public struct ApiMyOrg: Codable, Hashable, Identifiable, Sendable {
  public let orgId: String
  public let orgName: String
  public let isAdmin: Bool
  /// The org's look in this app (see Branding.swift): a built-in icon key and
  /// an accent colour "#rrggbb". Optional so an older server still decodes.
  public let appIcon: String?
  public let brandColor: String?
  /// What its loading screens say: the app's name and the line under it
  /// (Org settings → Customize on the web). The server fills the defaults.
  public let appName: String?
  public let loadingMessage: String?
  public var id: String { orgId }
  /// Does the server know about org looks at all? A current one always fills
  /// `appIcon` (defaults included); a site from before branding sends none,
  /// and refuses a colour change with "Nothing to update."
  public var serverHasLook: Bool { appIcon != nil }

  public init(
    orgId: String, orgName: String, isAdmin: Bool, appIcon: String? = nil, brandColor: String? = nil,
    appName: String? = nil, loadingMessage: String? = nil
  ) {
    self.orgId = orgId
    self.orgName = orgName
    self.isAdmin = isAdmin
    self.appIcon = appIcon
    self.brandColor = brandColor
    self.appName = appName
    self.loadingMessage = loadingMessage
  }
}

public struct ApiMe: Codable, Hashable, Sendable {
  public let name: String
  public let email: String?
  public let memberships: [ApiMyOrg]

  public init(name: String, email: String?, memberships: [ApiMyOrg]) {
    self.name = name
    self.email = email
    self.memberships = memberships
  }

  /// The orgs whose admin pages I see, by name.
  public var adminOrgs: [ApiMyOrg] {
    memberships.filter(\.isAdmin).sorted { $0.orgName.localizedCaseInsensitiveCompare($1.orgName) == .orderedAscending }
  }
}

// MARK: Approvals

public struct ApprovalSetRef: Codable, Hashable, Sendable {
  public let id: String
  public let label: String?
  public let startsAt: Date

  public init(id: String, label: String?, startsAt: Date) {
    self.id = id
    self.label = label
    self.startsAt = startsAt
  }
}

/// A handoff waiting on an admin (GET /api/admin/approvals).
public enum ApiApproval: Decodable, Hashable, Identifiable, Sendable {
  /// Someone took an open cover request; the seat already shows them.
  case cover(id: String, role: RoleKey, reason: String?, taker: ApiUserRef, originalOwner: ApiUserRef?, set: ApprovalSetRef)
  /// Two people traded seats; both already show the new owner.
  case swap(id: String, role: RoleKey, reason: String?, requester: ApiUserRef, recipient: ApiUserRef, receive: ApprovalSetRef, giveUp: ApprovalSetRef)

  public var id: String {
    switch self {
    case .cover(let id, _, _, _, _, _), .swap(let id, _, _, _, _, _, _): id
    }
  }

  public var kind: String {
    switch self {
    case .cover: "cover"
    case .swap: "swap"
    }
  }

  public var role: RoleKey {
    switch self {
    case .cover(_, let role, _, _, _, _), .swap(_, let role, _, _, _, _, _): role
    }
  }

  /// The note the person left when they asked, if any.
  public var reason: String? {
    switch self {
    case .cover(_, _, let reason, _, _, _), .swap(_, _, let reason, _, _, _, _): reason
    }
  }

  /// The earliest set it touches — what the list sorts and dates rows by.
  public var firstDate: Date {
    switch self {
    case .cover(_, _, _, _, _, let set): set.startsAt
    case .swap(_, _, _, _, _, let receive, let giveUp): min(receive.startsAt, giveUp.startsAt)
    }
  }

  /// One sentence, the web's wording: who is taking what from whom.
  public var summary: String {
    let role = RoleLabels.label(for: self.role)
    switch self {
    case .cover(_, _, _, let taker, let owner, _):
      return "\(taker.name) is covering \(owner?.name ?? "someone") on \(role)"
    case .swap(_, _, _, let requester, let recipient, _, _):
      return "\(requester.name) and \(recipient.name) are trading \(role)"
    }
  }

  private enum Keys: String, CodingKey {
    case kind, id, role, reason, taker, originalOwner, set, requester, recipient, receive, giveUp
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    let id = try c.decode(String.self, forKey: .id)
    let role = try c.decode(RoleKey.self, forKey: .role)
    let reason = try c.decodeIfPresent(String.self, forKey: .reason)
    switch try c.decode(String.self, forKey: .kind) {
    case "cover":
      self = .cover(
        id: id, role: role, reason: reason,
        taker: try c.decode(ApiUserRef.self, forKey: .taker),
        originalOwner: try c.decodeIfPresent(ApiUserRef.self, forKey: .originalOwner),
        set: try c.decode(ApprovalSetRef.self, forKey: .set)
      )
    case "swap":
      self = .swap(
        id: id, role: role, reason: reason,
        requester: try c.decode(ApiUserRef.self, forKey: .requester),
        recipient: try c.decode(ApiUserRef.self, forKey: .recipient),
        receive: try c.decode(ApprovalSetRef.self, forKey: .receive),
        giveUp: try c.decode(ApprovalSetRef.self, forKey: .giveUp)
      )
    default:
      throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "Unknown approval kind")
    }
  }
}

public enum ApprovalDecision: String, Codable, Sendable {
  case approve
  case reject
}

// MARK: Team

public struct ApiMemberTeam: Codable, Hashable, Identifiable, Sendable {
  public let id: String
  public let name: String
  public let roles: [RoleKey]
  /// Inactive = not auto-scheduled on this team, still hand-pickable.
  public let active: Bool

  public init(id: String, name: String, roles: [RoleKey], active: Bool) {
    self.id = id
    self.name = name
    self.roles = roles
    self.active = active
  }
}

public struct ApiAdminUser: Codable, Hashable, Identifiable, Sendable {
  public let id: String
  public let name: String
  public let username: String
  public let isMD: Bool
  public let isAdmin: Bool
  public let teams: [ApiMemberTeam]
  /// "google" or "apple" for someone who signs in that way (no username of
  /// their own); nil for a username + password account, or an older server.
  public let signInWith: String?
  /// In every Slack group chat of this org (Org settings' "Include in all
  /// group chats"). Absent from an older server = no.
  public let alwaysInGroupChats: Bool?
  /// Slack is linked for them in this org. Absent = unknown.
  public let slackConnected: Bool?
  /// Their answers to this org's availability requests. Absent from an
  /// older server.
  public let availabilityResponses: [ApiAdminResponse]?

  public init(
    id: String, name: String, username: String, isMD: Bool, isAdmin: Bool, teams: [ApiMemberTeam],
    signInWith: String? = nil, alwaysInGroupChats: Bool? = nil, slackConnected: Bool? = nil,
    availabilityResponses: [ApiAdminResponse]? = nil
  ) {
    self.id = id
    self.name = name
    self.username = username
    self.isMD = isMD
    self.isAdmin = isAdmin
    self.teams = teams
    self.signInWith = signInWith
    self.alwaysInGroupChats = alwaysInGroupChats
    self.slackConnected = slackConnected
    self.availabilityResponses = availabilityResponses
  }

  public var inEveryChat: Bool { alwaysInGroupChats ?? false }

  /// A copy with some fields changed and every other one kept, so a local
  /// edit can't quietly drop a field it didn't mention (Slack, chats, answers).
  public func with(
    name: String? = nil, isAdmin: Bool? = nil, isMD: Bool? = nil,
    teams: [ApiMemberTeam]? = nil, alwaysInGroupChats: Bool? = nil
  ) -> ApiAdminUser {
    ApiAdminUser(
      id: id, name: name ?? self.name, username: username, isMD: isMD ?? self.isMD,
      isAdmin: isAdmin ?? self.isAdmin, teams: teams ?? self.teams, signInWith: signInWith,
      alwaysInGroupChats: alwaysInGroupChats ?? self.alwaysInGroupChats,
      slackConnected: slackConnected, availabilityResponses: availabilityResponses
    )
  }

  /// On no team = scheduled for nothing — worth flagging to an admin.
  public var isOnNoTeam: Bool { teams.isEmpty }
  /// Paused everywhere they serve.
  public var isInactiveEverywhere: Bool { !teams.isEmpty && teams.allSatisfy { !$0.active } }
}

/// A team with its role catalog (GET /api/teams).
public struct ApiOrgTeam: Codable, Hashable, Identifiable, Sendable {
  public let id: String
  public let name: String
  public let orgId: String
  public let roles: [TeamRoleDef]

  public init(id: String, name: String, orgId: String, roles: [TeamRoleDef]) {
    self.id = id
    self.name = name
    self.orgId = orgId
    self.roles = roles
  }
}

/// PATCH /api/admin/users/:id — only the fields set are sent, and the route
/// applies only the fields it receives.
public struct MemberPatch: Encodable, Sendable {
  public struct TeamRoles: Encodable, Sendable {
    public let teamId: String
    public let roles: [RoleKey]
    public init(teamId: String, roles: [RoleKey]) { self.teamId = teamId; self.roles = roles }
  }
  public struct TeamActive: Encodable, Sendable {
    public let teamId: String
    public let active: Bool
    public init(teamId: String, active: Bool) { self.teamId = teamId; self.active = active }
  }

  public var isAdmin: Bool?
  public var isMD: Bool?
  public var teamIds: [String]?
  public var teamRoles: [TeamRoles]?
  public var teamActive: [TeamActive]?
  public var alwaysInGroupChats: Bool?

  public init(
    isAdmin: Bool? = nil, isMD: Bool? = nil, teamIds: [String]? = nil,
    teamRoles: [TeamRoles]? = nil, teamActive: [TeamActive]? = nil,
    alwaysInGroupChats: Bool? = nil
  ) {
    self.alwaysInGroupChats = alwaysInGroupChats
    self.isAdmin = isAdmin
    self.isMD = isMD
    self.teamIds = teamIds
    self.teamRoles = teamRoles
    self.teamActive = teamActive
  }
}

/// A practice on a weekly set time: a weekday (the one in the SET's Mon–Sun
/// week) and a window, as minutes from midnight.
public struct TemplatePractice: Codable, Hashable, Sendable {
  public var dayOfWeek: Int
  public var startMinute: Int
  public var endMinute: Int
  public init(dayOfWeek: Int, startMinute: Int, endMinute: Int) {
    self.dayOfWeek = dayOfWeek
    self.startMinute = startMinute
    self.endMinute = endMinute
  }
}

/// A weekly set time (GET /api/admin/templates).
public struct ApiSetTemplate: Codable, Hashable, Identifiable, Sendable {
  public struct Team: Codable, Hashable, Sendable {
    public let id: String
    public let name: String
    public init(id: String, name: String) { self.id = id; self.name = name }
  }
  public let id: String
  public let label: String
  public let dayOfWeek: Int
  public let startMinute: Int
  public let durationMinutes: Int
  public let team: Team?
  /// Extra people in every group chat of this recurring set. Absent on a
  /// server from before the per-set lists = none.
  public let chatMemberIds: [String]?
  public let requiresMD: Bool?
  /// Days before each set its Slack channel opens; nil = never.
  public let groupChatLeadDays: Int?
  /// A custom team shape, or nil for the team's default. The app doesn't edit
  /// it, but every save sends it back: the PATCH writes an omitted one as null.
  public let slotCapacities: SlotCapacityMap?
  public let practices: [TemplatePractice]?

  public init(
    id: String, label: String, dayOfWeek: Int, startMinute: Int, durationMinutes: Int, team: Team?,
    chatMemberIds: [String]?, requiresMD: Bool? = nil, groupChatLeadDays: Int? = nil,
    slotCapacities: SlotCapacityMap? = nil, practices: [TemplatePractice]? = nil
  ) {
    self.id = id
    self.label = label
    self.dayOfWeek = dayOfWeek
    self.startMinute = startMinute
    self.durationMinutes = durationMinutes
    self.team = team
    self.chatMemberIds = chatMemberIds
    self.requiresMD = requiresMD
    self.groupChatLeadDays = groupChatLeadDays
    self.slotCapacities = slotCapacities
    self.practices = practices
  }

  public func with(chatMemberIds ids: [String]) -> ApiSetTemplate {
    ApiSetTemplate(id: id, label: label, dayOfWeek: dayOfWeek, startMinute: startMinute, durationMinutes: durationMinutes,
                   team: team, chatMemberIds: ids, requiresMD: requiresMD, groupChatLeadDays: groupChatLeadDays,
                   slotCapacities: slotCapacities, practices: practices)
  }
}

/// lib/practices.ts validateTemplatePractices, ported: the same sentences, so
/// the form can't offer a save the API would refuse.
public enum TemplatePractices {
  public static let maxPerSet = 20
  public static let minMinutes = 15
  public static let maxMinutes = 12 * 60

  /// The cleaned list (duplicates of one weekday + start dropped, Mon–Sun
  /// order), or the sentence to show.
  public static func validate(_ raw: [TemplatePractice]) -> Result<[TemplatePractice], TemplateError> {
    var seen = Set<String>()
    var out: [TemplatePractice] = []
    for p in raw {
      guard (0...6).contains(p.dayOfWeek) else { return .failure(.init("A practice needs a day of the week.")) }
      guard (0..<1440).contains(p.startMinute), (1...1440).contains(p.endMinute) else {
        return .failure(.init("A practice needs a start time and an end time."))
      }
      if p.endMinute <= p.startMinute { return .failure(.init("A practice has to end after it starts.")) }
      let span = p.endMinute - p.startMinute
      if span < minMinutes { return .failure(.init("A practice has to run at least \(minMinutes) minutes.")) }
      if span > maxMinutes { return .failure(.init("A practice can't run longer than \(maxMinutes / 60) hours.")) }
      if seen.insert("\(p.dayOfWeek):\(p.startMinute)").inserted { out.append(p) }
    }
    if out.count > maxPerSet { return .failure(.init("A set can have at most \(maxPerSet) practices.")) }
    return .success(out.sorted { (($0.dayOfWeek + 6) % 7, $0.startMinute) < (($1.dayOfWeek + 6) % 7, $1.startMinute) })
  }
}

public struct TemplateError: Error, Equatable, Sendable {
  public let message: String
  public init(_ message: String) { self.message = message }
}

/// What the weekly set time form holds, and the body it sends. Pure, so the
/// rules (and the team-shape carry) are checked in the Kit.
public struct TemplateDraft: Equatable, Sendable {
  public var label: String
  public var days: Set<Int>
  public var startMinute: Int
  public var endMinute: Int
  public var teamId: String?
  public var requiresMD: Bool
  /// The number field as typed; blank = no channel.
  public var leadDays: String
  public var practices: [TemplatePractice]
  public var chatMemberIds: [String]
  /// Carried untouched, dropped only when the team changes (its keys are the
  /// old team's roles), the way the web form does.
  public let slotCapacities: SlotCapacityMap?
  public let originalTeamId: String?

  /// A new one: Sunday 9–10:30, the only team preselected.
  public static func new(teams: [String]) -> TemplateDraft {
    TemplateDraft(label: "", days: [0], startMinute: 540, endMinute: 630, teamId: teams.count == 1 ? teams[0] : nil,
                  requiresMD: false, leadDays: "", practices: [], chatMemberIds: [], slotCapacities: nil, originalTeamId: nil)
  }

  public init(_ t: ApiSetTemplate) {
    self.init(
      label: t.label, days: [t.dayOfWeek], startMinute: t.startMinute,
      endMinute: (t.startMinute + t.durationMinutes) % 1440, teamId: t.team?.id, requiresMD: t.requiresMD ?? false,
      leadDays: t.groupChatLeadDays.map(String.init) ?? "", practices: t.practices ?? [],
      chatMemberIds: t.chatMemberIds ?? [], slotCapacities: t.slotCapacities, originalTeamId: t.team?.id
    )
  }

  public init(
    label: String, days: Set<Int>, startMinute: Int, endMinute: Int, teamId: String?, requiresMD: Bool,
    leadDays: String, practices: [TemplatePractice], chatMemberIds: [String], slotCapacities: SlotCapacityMap?,
    originalTeamId: String?
  ) {
    self.label = label
    self.days = days
    self.startMinute = startMinute
    self.endMinute = endMinute
    self.teamId = teamId
    self.requiresMD = requiresMD
    self.leadDays = leadDays
    self.practices = practices
    self.chatMemberIds = chatMemberIds
    self.slotCapacities = slotCapacities
    self.originalTeamId = originalTeamId
  }

  /// lib/dates.ts durationBetween: an end before the start runs past midnight.
  public var durationMinutes: Int? {
    if startMinute == endMinute { return nil }
    return endMinute > startMinute ? endMinute - startMinute : endMinute + 1440 - startMinute
  }

  /// lib/constants.ts parseGroupChatLeadDays: a whole number 1+, capped at 365.
  public var groupChatLeadDays: Int? {
    guard let n = Int(leadDays.trimmingCharacters(in: .whitespaces)), n >= 1 else { return nil }
    return min(n, 365)
  }

  /// The custom shape this save keeps, if any.
  public var keptShape: SlotCapacityMap? { teamId == originalTeamId ? slotCapacities : nil }

  /// The first thing stopping a save, in words; nil = good to go.
  public var problem: String? {
    if label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return "Give it a name." }
    if days.isEmpty { return "Pick a day." }
    if durationMinutes == nil { return "The end time has to differ from the start." }
    if teamId == nil { return "Pick a team." }
    if case .failure(let e) = TemplatePractices.validate(practices) { return e.message }
    return nil
  }

  /// The PATCH / POST body. `batch` sends every picked day (POST makes one
  /// time per day); otherwise the single day.
  public func body(batch: Bool) -> TemplateBody? {
    guard problem == nil, let durationMinutes, let teamId,
          case .success(let cleaned) = TemplatePractices.validate(practices) else { return nil }
    let sortedDays = days.sorted()
    return TemplateBody(
      label: label.trimmingCharacters(in: .whitespacesAndNewlines),
      dayOfWeek: batch ? nil : sortedDays.first, daysOfWeek: batch ? sortedDays : nil,
      startMinute: startMinute, durationMinutes: durationMinutes, slotCapacities: keptShape,
      requiresMD: requiresMD, groupChatLeadDays: groupChatLeadDays, teamId: teamId,
      practices: cleaned, chatMemberIds: chatMemberIds
    )
  }
}

public struct TemplateBody: Codable, Equatable, Sendable {
  public let label: String
  public let dayOfWeek: Int?
  public let daysOfWeek: [Int]?
  public let startMinute: Int
  public let durationMinutes: Int
  public let slotCapacities: SlotCapacityMap?
  public let requiresMD: Bool
  public let groupChatLeadDays: Int?
  public let teamId: String
  public let practices: [TemplatePractice]
  public let chatMemberIds: [String]
}

/// Who a Slack group chat adds on top of the set's own people: the org-wide
/// list, plus each recurring set's own. The two STACK (web 8231773).
public enum GroupChats {
  /// The org-wide list, by name.
  public static func everyChat(_ users: [ApiAdminUser]) -> [ApiAdminUser] {
    users.filter(\.inEveryChat).sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
  }

  /// One recurring set's own extra people, by name (ids nobody answers to are dropped).
  public static func own(_ template: ApiSetTemplate, _ users: [ApiAdminUser]) -> [ApiAdminUser] {
    let ids = Set(template.chatMemberIds ?? [])
    return users.filter { ids.contains($0.id) }
      .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
  }

  /// The org-wide people a recurring set's chat gets anyway, minus anyone
  /// it also lists itself: shown dimmed, so the stacking reads.
  public static func inherited(_ template: ApiSetTemplate, _ users: [ApiAdminUser]) -> [ApiAdminUser] {
    let ids = Set(template.chatMemberIds ?? [])
    return everyChat(users).filter { !ids.contains($0.id) }
  }

  /// Who the Add sheet offers: everyone not already listed, matching the search.
  public static func candidates(_ users: [ApiAdminUser], excluding ids: Set<String>, query: String) -> [ApiAdminUser] {
    TeamList.filter(users.filter { !ids.contains($0.id) }, query: query)
  }

  /// The list with one more (kept once) or one fewer.
  public static func adding(_ id: String, to ids: [String]) -> [String] { ids.contains(id) ? ids : ids + [id] }
  public static func removing(_ id: String, from ids: [String]) -> [String] { ids.filter { $0 != id } }

  /// "Sunday · 9 AM".
  public static func when(_ template: ApiSetTemplate) -> String {
    let day = Availability.dayNames.indices.contains(template.dayOfWeek) ? Availability.dayNames[template.dayOfWeek] : ""
    return "\(day) · \(Availability.timeLabel(template.startMinute))"
  }

  /// "9 AM – 10:30 AM".
  public static func timeRange(_ template: ApiSetTemplate) -> String {
    "\(Availability.timeLabel(template.startMinute)) – \(Availability.timeLabel(template.startMinute + template.durationMinutes))"
  }
}

public enum TeamList {
  /// The last section's title: people scheduled for nothing.
  public static let noTeamTitle = "On no team"

  /// Search by name or username, case- and accent-insensitive; blank = all.
  public static func filter(_ users: [ApiAdminUser], query: String) -> [ApiAdminUser] {
    let q = query.trimmingCharacters(in: .whitespaces)
    guard !q.isEmpty else { return users }
    return users.filter {
      $0.name.range(of: q, options: [.caseInsensitive, .diacriticInsensitive]) != nil
        || $0.username.range(of: q, options: [.caseInsensitive, .diacriticInsensitive]) != nil
    }
  }

  /// Sections by team, the way an admin thinks of the roster; people on no
  /// team get their own section last, since they're the ones to fix.
  public static func byTeam(_ users: [ApiAdminUser], teams: [ApiOrgTeam]) -> [(title: String, members: [ApiAdminUser])] {
    var out: [(String, [ApiAdminUser])] = teams.map { team in
      (team.name, users.filter { $0.teams.contains { $0.id == team.id } })
    }.filter { !$0.1.isEmpty }
    let teamless = users.filter(\.isOnNoTeam)
    if !teamless.isEmpty { out.append((noTeamTitle, teamless)) }
    return out.map { (title: $0.0, members: $0.1) }
  }

  /// The Team list's rows: everyone once (`teamID` nil, the "All" chip), or
  /// one team's members.
  public static func members(_ users: [ApiAdminUser], teamID: String?) -> [ApiAdminUser] {
    guard let teamID else { return users }
    return users.filter { $0.teams.contains { $0.id == teamID } }
  }

  /// The roles a row shows: that team's, or with "All" every team's, each
  /// once, in the order first met.
  public static func roles(of user: ApiAdminUser, teamID: String?) -> [RoleKey] {
    var seen = Set<RoleKey>()
    return user.teams
      .filter { teamID == nil || $0.id == teamID }
      .flatMap(\.roles)
      .filter { seen.insert($0).inserted }
  }

  /// Up to two initials for the row's circle.
  public static func initials(_ name: String) -> String {
    name.split(separator: " ").prefix(2).compactMap(\.first).map { String($0).uppercased() }.joined()
  }

  /// How many of a row's tags show in `available` width, the rest folding
  /// into one "+N": the most that fit with their "+N", or none (just "+all")
  /// when even that doesn't. nil width = all of them. `tagWidths[i]` is tag
  /// i's width; `plusWidths[m - 1]` is "+m"'s. The rule ViewThatFits applied
  /// over every "first n tags, then +N" row, kept so the Layout that replaced
  /// it (2026-12-25) folds at exactly the same widths.
  public static func tagsShown(tagWidths: [Double], plusWidths: [Double], spacing: Double, available: Double?) -> Int {
    let count = tagWidths.count
    guard let available else { return count }
    for shown in stride(from: count, to: 0, by: -1)
    where tagRowWidth(shown, tagWidths: tagWidths, plusWidths: plusWidths, spacing: spacing) <= available {
      return shown
    }
    return 0
  }

  /// The width of the row showing the first `shown` tags, then "+N" for the rest.
  public static func tagRowWidth(_ shown: Int, tagWidths: [Double], plusWidths: [Double], spacing: Double) -> Double {
    let rest = tagWidths.count - shown
    let widths = tagWidths.prefix(shown) + (rest > 0 ? [plusWidths[rest - 1]] : [])
    return widths.reduce(0, +) + spacing * Double(max(widths.count - 1, 0))
  }
}

extension APIClient {
  public func me() async throws -> ApiMe {
    try await send("GET", "/api/me")
  }

  public func approvals(orgId: String) async throws -> [ApiApproval] {
    try await send("GET", "/api/admin/approvals", orgId: orgId)
  }

  public func decide(_ approval: ApiApproval, _ decision: ApprovalDecision, orgId: String) async throws {
    struct Body: Encodable { let kind: String; let id: String; let action: ApprovalDecision }
    let _: Ignored = try await send(
      "POST", "/api/admin/approvals",
      body: Body(kind: approval.kind, id: approval.id, action: decision), orgId: orgId
    )
  }

  public func adminUsers(orgId: String) async throws -> [ApiAdminUser] {
    try await send("GET", "/api/admin/users", orgId: orgId)
  }

  public func teams(orgId: String) async throws -> [ApiOrgTeam] {
    try await send("GET", "/api/teams?orgId=\(orgId)")
  }

  public func templates(orgId: String) async throws -> [ApiSetTemplate] {
    try await send("GET", "/api/admin/templates", orgId: orgId)
  }

  private struct ChatMembers: Codable { let chatMemberIds: [String] }

  /// Replaces ONE recurring set's extra group-chat people (never the
  /// template PATCH, which takes the whole template). Answers the saved list.
  public func setTemplateChatMembers(templateId: String, ids: [String], orgId: String) async throws -> [String] {
    let saved: ChatMembers = try await send(
      "PUT", "/api/admin/templates/\(templateId)/chat-members", body: ChatMembers(chatMemberIds: ids), orgId: orgId
    )
    return saved.chatMemberIds
  }

  /// POST: one weekly time per day in `body.daysOfWeek`.
  public func createTemplates(_ body: TemplateBody, orgId: String) async throws {
    let _: Ignored = try await send("POST", "/api/admin/templates", body: body, orgId: orgId)
  }

  /// PATCH takes the WHOLE template; build the body with TemplateDraft so the
  /// team shape travels back unchanged.
  public func updateTemplate(_ id: String, _ body: TemplateBody, orgId: String) async throws {
    let _: Ignored = try await send("PATCH", "/api/admin/templates/\(id)", body: body, orgId: orgId)
  }

  public func deleteTemplate(_ id: String, orgId: String) async throws {
    let _: Ignored = try await send("DELETE", "/api/admin/templates/\(id)", orgId: orgId)
  }

  public func updateMember(_ userId: String, _ patch: MemberPatch, orgId: String) async throws {
    let _: Ignored = try await send("PATCH", "/api/admin/users/\(userId)", body: patch, orgId: orgId)
  }

  /// Takes them out of THIS org (their account stays). The route refuses removing yourself.
  public func removeMember(_ userId: String, orgId: String) async throws {
    let _: Ignored = try await send("DELETE", "/api/admin/users/\(userId)", orgId: orgId)
  }
}
