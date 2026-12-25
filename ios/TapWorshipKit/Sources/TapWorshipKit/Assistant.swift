import Foundation

// The AI assistant, the phone's half of the web's lib/assistant.ts. The server
// (POST /api/admin/assistant) answers in words plus SUGGESTED changes, already
// checked and labelled in its own words; nothing changes until the admin
// presses Apply, and then each change goes through the same admin routes the
// Team page's own controls use. Everything here is pure, so Checks covers it.

/// The pages the assistant works on. Only Team on the phone for now: the
/// schedule preview it also serves is web only.
public enum AssistantPage: String, Sendable {
  case team
}

public enum AssistantPlacement {
  /// Which assistant page is on screen, or nil for no button. ONE place to
  /// add a page. The button hides whenever the page underneath isn't the
  /// plain page: another tab or Admin section, a pushed member page, the
  /// search box open (its keyboard), a read-only build, or no AI on the server.
  public static func page(
    onAdminTab: Bool, adminSection: String, pushed: Bool, searching: Bool,
    readOnly: Bool, ready: Bool
  ) -> AssistantPage? {
    guard ready, !readOnly, onAdminTab, !pushed, !searching else { return nil }
    return adminSection == "team" ? .team : nil
  }
}

// ── The conversation ──────────────────────────────────────────────────────

public struct AssistantTurn: Codable, Hashable, Sendable {
  public enum From: String, Codable, Sendable { case admin, assistant }
  public enum Outcome: String, Codable, Sendable { case applied, dismissed }
  public let from: From
  public let text: String
  /// The labels of the changes that came with an assistant turn.
  public var suggested: [String]?
  public var outcome: Outcome?

  public init(from: From, text: String, suggested: [String]? = nil, outcome: Outcome? = nil) {
    self.from = from
    self.text = text
    self.suggested = suggested
    self.outcome = outcome
  }
}

/// The body of one ask. `public` so Checks can see what's sent.
public struct AssistantAsk: Encodable, Sendable {
  public let view: String
  public let turns: [AssistantTurn]
  public init(view: String, turns: [AssistantTurn]) { self.view = view; self.turns = turns }
}

// ── What it suggests ──────────────────────────────────────────────────────

/// One change on the Team page, as the server sends it (`do` + fields).
public enum TeamAssistantAction: Hashable, Sendable {
  case remove(userId: String)
  case join(userId: String, teamId: String, roles: [RoleKey])
  case leave(userId: String, teamId: String)
  case roles(userId: String, teamId: String, add: [RoleKey], remove: [RoleKey])
  case active(userId: String, teamId: String, active: Bool)
  case director(userId: String, on: Bool)
  case rename(userId: String, name: String)

  public var userId: String {
    switch self {
    case .remove(let u), .join(let u, _, _), .leave(let u, _), .roles(let u, _, _, _),
         .active(let u, _, _), .director(let u, _), .rename(let u, _):
      return u
    }
  }
}

extension TeamAssistantAction: Decodable {
  private enum Keys: String, CodingKey { case `do`, userId, teamId, roles, add, remove, active, on, name }
  struct Unknown: Error {}

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    let user = try c.decode(String.self, forKey: .userId)
    let team = { try c.decode(String.self, forKey: .teamId) }
    let list = { (k: Keys) in try c.decodeIfPresent([String].self, forKey: k) ?? [] }
    switch try c.decode(String.self, forKey: .do) {
    case "remove": self = .remove(userId: user)
    case "join": self = .join(userId: user, teamId: try team(), roles: try list(.roles))
    case "leave": self = .leave(userId: user, teamId: try team())
    case "roles": self = .roles(userId: user, teamId: try team(), add: try list(.add), remove: try list(.remove))
    case "active": self = .active(userId: user, teamId: try team(), active: try c.decode(Bool.self, forKey: .active))
    case "director": self = .director(userId: user, on: try c.decode(Bool.self, forKey: .on))
    case "rename": self = .rename(userId: user, name: try c.decode(String.self, forKey: .name))
    default: throw Unknown()
    }
  }
}

public struct AssistantSuggestion: Hashable, Sendable {
  /// What Apply does, in the server's words (never the AI's).
  public let label: String
  public let warning: String?
  /// Can't be taken back with another click.
  public let danger: Bool
  public let action: TeamAssistantAction

  public init(label: String, warning: String? = nil, danger: Bool = false, action: TeamAssistantAction) {
    self.label = label
    self.warning = warning
    self.danger = danger
    self.action = action
  }
}

public struct AssistantReply: Decodable, Hashable, Sendable {
  public let reply: String
  public let suggestions: [AssistantSuggestion]
  /// What it was asked for that can't be done, and why.
  public let refused: [String]

  private enum Keys: String, CodingKey { case reply, suggestions, refused }
  private struct Raw: Decodable {
    let label: String
    let warning: String?
    let danger: Bool?
    let action: TeamAssistantAction?

    init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      label = try c.decode(String.self, forKey: .label)
      warning = try c.decodeIfPresent(String.self, forKey: .warning)
      danger = try c.decodeIfPresent(Bool.self, forKey: .danger)
      // A change this app doesn't know (a newer server) is skipped, not fatal.
      action = try? c.decode(TeamAssistantAction.self, forKey: .action)
    }
    enum CodingKeys: String, CodingKey { case label, warning, danger, action }
  }

  public init(reply: String, suggestions: [AssistantSuggestion], refused: [String] = []) {
    self.reply = reply
    self.suggestions = suggestions
    self.refused = refused
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    reply = try c.decodeIfPresent(String.self, forKey: .reply) ?? ""
    let raw = try c.decodeIfPresent([Raw].self, forKey: .suggestions) ?? []
    suggestions = raw.compactMap { r in
      r.action.map { AssistantSuggestion(label: r.label, warning: r.warning, danger: r.danger ?? false, action: $0) }
    }
    refused = try c.decodeIfPresent([String].self, forKey: .refused) ?? []
  }
}

// ── Applying ──────────────────────────────────────────────────────────────

/// One request Apply sends, in order.
public enum AssistantStep: Hashable, Sendable {
  case update(userId: String, patch: MemberPatchValue)
  case remove(userId: String)
  case rename(userId: String, name: String)
}

/// MemberPatch's fields as a comparable value, so the plan can be checked.
public struct MemberPatchValue: Hashable, Sendable {
  public var isMD: Bool?
  public var teamIds: [String]?
  public var teamRoles: [String: [RoleKey]]?
  public var teamActive: [String: Bool]?

  public init(
    isMD: Bool? = nil, teamIds: [String]? = nil,
    teamRoles: [String: [RoleKey]]? = nil, teamActive: [String: Bool]? = nil
  ) {
    self.isMD = isMD
    self.teamIds = teamIds
    self.teamRoles = teamRoles
    self.teamActive = teamActive
  }

  public var patch: MemberPatch {
    MemberPatch(
      isMD: isMD, teamIds: teamIds,
      teamRoles: teamRoles.map { $0.sorted { $0.key < $1.key }.map { .init(teamId: $0.key, roles: $0.value) } },
      teamActive: teamActive.map { $0.sorted { $0.key < $1.key }.map { .init(teamId: $0.key, active: $0.value) } }
    )
  }
}

public enum AssistantApply {
  /// The requests for approved suggestions, in order, tracking each person's
  /// team list as it goes (the routes take whole lists), as the web does.
  public static func steps(_ actions: [TeamAssistantAction], users: [ApiAdminUser]) -> [AssistantStep] {
    // userId → (teamId → roles), in the order teams were joined.
    var teamsOf: [String: [(id: String, roles: [RoleKey])]] = [:]
    for u in users { teamsOf[u.id] = u.teams.map { ($0.id, $0.roles) } }

    return actions.map { action in
      let user = action.userId
      var mine = teamsOf[user] ?? []
      defer { teamsOf[user] = mine }
      switch action {
      case .remove: return .remove(userId: user)
      case .rename(_, let name): return .rename(userId: user, name: name)
      case .director(_, let on): return .update(userId: user, patch: .init(isMD: on))
      case .active(_, let team, let active): return .update(userId: user, patch: .init(teamActive: [team: active]))
      case .leave(_, let team):
        mine.removeAll { $0.id == team }
        return .update(userId: user, patch: .init(teamIds: mine.map(\.id)))
      case .join(_, let team, let roles):
        if let i = mine.firstIndex(where: { $0.id == team }) { mine[i].roles = roles } else { mine.append((team, roles)) }
        return .update(userId: user, patch: .init(teamRoles: [team: roles]))
      case .roles(_, let team, let add, let remove):
        let had = mine.first { $0.id == team }?.roles ?? []
        var roles: [RoleKey] = []
        for r in had + add where !roles.contains(r) && !remove.contains(r) { roles.append(r) }
        if let i = mine.firstIndex(where: { $0.id == team }) { mine[i].roles = roles } else { mine.append((team, roles)) }
        return .update(userId: user, patch: .init(teamRoles: [team: roles]))
      }
    }
  }
}

// ── The server ────────────────────────────────────────────────────────────

extension APIClient {
  /// Whether the server has an AI to ask. An older server (404) = no.
  public func assistantReady(orgId: String) async -> Bool {
    struct Ready: Decodable { let ready: Bool }
    let answer: Ready? = try? await send("GET", "/api/admin/ai-schedule", orgId: orgId)
    return answer?.ready ?? false
  }

  /// One message to the assistant. Writes nothing.
  public func askAssistant(_ page: AssistantPage, turns: [AssistantTurn], orgId: String) async throws -> AssistantReply {
    try await send("POST", "/api/admin/assistant", body: AssistantAsk(view: page.rawValue, turns: turns), orgId: orgId)
  }

  /// Run one Apply step through the routes the Team page already uses.
  public func run(_ step: AssistantStep, orgId: String) async throws {
    switch step {
    case .update(let user, let patch): try await updateMember(user, patch.patch, orgId: orgId)
    case .remove(let user): try await removeMember(user, orgId: orgId)
    case .rename(let user, let name): try await renameMember(user, name: name, orgId: orgId)
    }
  }
}
