import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// The AI assistant, the phone's half of the web's lib/assistant/protocol.ts.
// POST /api/assistant answers in a stream of events, one JSON object per line
// (NDJSON): words as they're written, screen MOVES (run at once, nothing is
// saved by one) and suggested CHANGES (nothing happens until the person
// presses Apply, and then each goes through the routes the app's own buttons
// use, which check everything again). Everything here but "The server" is
// pure, so Checks covers it.

// ── The request ───────────────────────────────────────────────────────────

/// What the screen shows, written by the page. The server reads `path` with
/// the WEB's page names, so the phone says which web page it stands for.
public struct AssistantScreenState: Codable, Hashable, Sendable {
  public var path: String
  public var about: [String]
  public var can: [String]
  public init(path: String, about: [String], can: [String]) {
    self.path = path; self.about = about; self.can = can
  }
}

public struct AssistantChatTurn: Codable, Hashable, Sendable {
  public struct Outcome: Codable, Hashable, Sendable {
    public let label: String
    /// "applied" | "dismissed" | "failed" | "undone"
    public let outcome: String
    public init(label: String, outcome: String) { self.label = label; self.outcome = outcome }
  }
  /// "person" | "assistant"
  public let from: String
  public let text: String
  public var changes: [Outcome]?
  public init(from: String, text: String, changes: [Outcome]? = nil) {
    self.from = from; self.text = text; self.changes = changes
  }
}

public struct AssistantRequest: Codable, Hashable, Sendable {
  /// The org in view, or "all". The server clamps it to the caller's own.
  public let orgId: String
  public let screen: AssistantScreenState
  public let turns: [AssistantChatTurn]
  public init(orgId: String, screen: AssistantScreenState, turns: [AssistantChatTurn]) {
    self.orgId = orgId; self.screen = screen; self.turns = turns
  }
}

// ── Moving the screen ─────────────────────────────────────────────────────

/// The web's pages (protocol.ts AppPage).
public enum AssistantWebPage: String, Codable, CaseIterable, Sendable {
  case calendar, mySchedule = "my-schedule", availability, create, team, approvals
  case orgSettings = "org-settings", profile
}

public enum ScreenAction: Hashable, Sendable {
  case go(page: AssistantWebPage, tab: String?)
  case org(String)
  /// "YYYY-MM-DD"
  case date(String)
  case view(String)
  /// A field left out (nil) is left alone; "" clears it.
  case filter(text: String?, status: String?, teamId: String?)
  case openSet(String)
  case openPerson(String)
  case point(setIds: [String], userIds: [String])
  case close
  // The review workspace's: web only, never in the phone's `can`.
  case preview(from: String, to: String)
  case group(String)
  case autoSchedule

  /// The protocol's name for it ("open-set"), as `can` lists it.
  public var name: String {
    switch self {
    case .go: "go"
    case .org: "org"
    case .date: "date"
    case .view: "view"
    case .filter: "filter"
    case .openSet: "open-set"
    case .openPerson: "open-person"
    case .point: "point"
    case .close: "close"
    case .preview: "preview"
    case .group: "group"
    case .autoSchedule: "auto-schedule"
    }
  }
}

extension ScreenAction: Decodable {
  private enum Keys: String, CodingKey {
    case `do`, page, tab, orgId, date, view, text, status, teamId, setId, userId, setIds, userIds, from, to, by
  }
  struct Unknown: Error {}

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    let s = { (k: Keys) in try c.decode(String.self, forKey: k) }
    switch try s(.do) {
    case "go":
      // A page this app doesn't know (a newer server) fails, and is skipped.
      self = .go(page: try c.decode(AssistantWebPage.self, forKey: .page), tab: try c.decodeIfPresent(String.self, forKey: .tab))
    case "org": self = .org(try s(.orgId))
    case "date": self = .date(try s(.date))
    case "view": self = .view(try s(.view))
    case "filter":
      self = .filter(
        text: try c.decodeIfPresent(String.self, forKey: .text),
        status: try c.decodeIfPresent(String.self, forKey: .status),
        teamId: try c.decodeIfPresent(String.self, forKey: .teamId))
    case "open-set": self = .openSet(try s(.setId))
    case "open-person": self = .openPerson(try s(.userId))
    case "point":
      self = .point(
        setIds: try c.decodeIfPresent([String].self, forKey: .setIds) ?? [],
        userIds: try c.decodeIfPresent([String].self, forKey: .userIds) ?? [])
    case "close": self = .close
    case "preview": self = .preview(from: try s(.from), to: try s(.to))
    case "group": self = .group(try s(.by))
    case "auto-schedule": self = .autoSchedule
    default: throw Unknown()
    }
  }
}

// ── Changing something ────────────────────────────────────────────────────

/// A change the phone can apply. The web's plan.* (the review workspace) is
/// left out on purpose: the review never opens on a phone.
public enum AssistantChange: Hashable, Sendable {
  // Team (admins)
  case teamRemove(userId: String)
  case teamJoin(userId: String, teamId: String, roles: [RoleKey])
  case teamLeave(userId: String, teamId: String)
  case teamRoles(userId: String, teamId: String, add: [RoleKey], remove: [RoleKey])
  case teamActive(userId: String, teamId: String, active: Bool)
  case teamDirector(userId: String, on: Bool)
  case teamRename(userId: String, name: String)
  // Sets (admins, songs aside). Times stay the server's ISO strings.
  case setCreate(orgId: String, teamId: String?, startsAt: String, durationMinutes: Int, label: String?)
  /// `label` is double-optional: nil = leave it, .some(nil) = clear it.
  case setEdit(setId: String, startsAt: String?, durationMinutes: Int?, label: String??)
  case setDelete(setId: String)
  case setSeat(setId: String, role: RoleKey, outUserId: String?, inUserId: String?)
  case setPractice(setId: String, startsAt: String, endsAt: String)
  case setPracticeDelete(setId: String, practiceId: String)
  case setSongs(setId: String, songs: [Song])
  // My own (anyone)
  case myConfirm(assignmentIds: [String])
  case myCover(assignmentId: String, reason: String)
  case myCoverCancel(assignmentId: String)
  case myTake(assignmentId: String)
  case myBlock(dates: [String], startMinute: Int, endMinute: Int)
  case myBlockWeekly(daysOfWeek: [Int], startMinute: Int, endMinute: Int, until: String?)
  case myFree(dates: [String])
  // Admins: approvals and availability requests
  case adminDecide(kind: String, id: String, approve: Bool)
  case adminRequest(orgId: String, name: String, startDate: String, endDate: String, teamIds: [String])
  case adminRemind(requestId: String)

  public struct Song: Codable, Hashable, Sendable {
    public let title: String
    public let key: String?
    public init(title: String, key: String?) { self.title = title; self.key = key }
  }

  /// The protocol's name ("team.join").
  public var name: String {
    switch self {
    case .teamRemove: "team.remove"
    case .teamJoin: "team.join"
    case .teamLeave: "team.leave"
    case .teamRoles: "team.roles"
    case .teamActive: "team.active"
    case .teamDirector: "team.director"
    case .teamRename: "team.rename"
    case .setCreate: "set.create"
    case .setEdit: "set.edit"
    case .setDelete: "set.delete"
    case .setSeat: "set.seat"
    case .setPractice: "set.practice"
    case .setPracticeDelete: "set.practice-delete"
    case .setSongs: "set.songs"
    case .myConfirm: "my.confirm"
    case .myCover: "my.cover"
    case .myCoverCancel: "my.cover-cancel"
    case .myTake: "my.take"
    case .myBlock: "my.block"
    case .myBlockWeekly: "my.block-weekly"
    case .myFree: "my.free"
    case .adminDecide: "admin.decide"
    case .adminRequest: "admin.request"
    case .adminRemind: "admin.remind"
    }
  }

  /// What the screens behind the chat should read again once it's applied.
  public var touches: AssistantTouch {
    if name.hasPrefix("team.") { return .team }
    if name.hasPrefix("my.block") || name == "my.free" { return .availability }
    if name.hasPrefix("admin.re") { return .requests }
    return .sets
  }
}

public enum AssistantTouch: Sendable { case team, availability, requests, sets }

extension AssistantChange: Decodable {
  private enum Keys: String, CodingKey {
    case `do`, userId, teamId, roles, add, remove, active, on, name, orgId, startsAt, durationMinutes, label
    case setId, role, outUserId, inUserId, endsAt, practiceId, songs, assignmentIds, assignmentId, reason
    case dates, startMinute, endMinute, daysOfWeek, until, kind, id, approve, startDate, endDate, teamIds, requestId
  }
  struct Unknown: Error {}

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    let s = { (k: Keys) in try c.decode(String.self, forKey: k) }
    let opt = { (k: Keys) in try c.decodeIfPresent(String.self, forKey: k) }
    let list = { (k: Keys) in try c.decodeIfPresent([String].self, forKey: k) ?? [] }
    let int = { (k: Keys) in try c.decode(Int.self, forKey: k) }
    let bool = { (k: Keys) in try c.decode(Bool.self, forKey: k) }
    switch try s(.do) {
    case "team.remove": self = .teamRemove(userId: try s(.userId))
    case "team.join": self = .teamJoin(userId: try s(.userId), teamId: try s(.teamId), roles: try list(.roles))
    case "team.leave": self = .teamLeave(userId: try s(.userId), teamId: try s(.teamId))
    case "team.roles":
      self = .teamRoles(userId: try s(.userId), teamId: try s(.teamId), add: try list(.add), remove: try list(.remove))
    case "team.active": self = .teamActive(userId: try s(.userId), teamId: try s(.teamId), active: try bool(.active))
    case "team.director": self = .teamDirector(userId: try s(.userId), on: try bool(.on))
    case "team.rename": self = .teamRename(userId: try s(.userId), name: try s(.name))
    case "set.create":
      self = .setCreate(
        orgId: try s(.orgId), teamId: try opt(.teamId), startsAt: try s(.startsAt),
        durationMinutes: try int(.durationMinutes), label: try opt(.label))
    case "set.edit":
      // Present-and-null clears the label; absent leaves it alone.
      let label: String?? = c.contains(.label) ? .some(try opt(.label)) : .none
      self = .setEdit(
        setId: try s(.setId), startsAt: try opt(.startsAt),
        durationMinutes: try c.decodeIfPresent(Int.self, forKey: .durationMinutes), label: label)
    case "set.delete": self = .setDelete(setId: try s(.setId))
    case "set.seat":
      self = .setSeat(setId: try s(.setId), role: try s(.role), outUserId: try opt(.outUserId), inUserId: try opt(.inUserId))
    case "set.practice": self = .setPractice(setId: try s(.setId), startsAt: try s(.startsAt), endsAt: try s(.endsAt))
    case "set.practice-delete": self = .setPracticeDelete(setId: try s(.setId), practiceId: try s(.practiceId))
    case "set.songs": self = .setSongs(setId: try s(.setId), songs: try c.decode([Song].self, forKey: .songs))
    case "my.confirm": self = .myConfirm(assignmentIds: try list(.assignmentIds))
    case "my.cover": self = .myCover(assignmentId: try s(.assignmentId), reason: try opt(.reason) ?? "")
    case "my.cover-cancel": self = .myCoverCancel(assignmentId: try s(.assignmentId))
    case "my.take": self = .myTake(assignmentId: try s(.assignmentId))
    case "my.block":
      self = .myBlock(dates: try list(.dates), startMinute: try int(.startMinute), endMinute: try int(.endMinute))
    case "my.block-weekly":
      self = .myBlockWeekly(
        daysOfWeek: try c.decode([Int].self, forKey: .daysOfWeek), startMinute: try int(.startMinute),
        endMinute: try int(.endMinute), until: try opt(.until))
    case "my.free": self = .myFree(dates: try list(.dates))
    case "admin.decide": self = .adminDecide(kind: try s(.kind), id: try s(.id), approve: try bool(.approve))
    case "admin.request":
      self = .adminRequest(
        orgId: try s(.orgId), name: try s(.name), startDate: try s(.startDate), endDate: try s(.endDate),
        teamIds: try list(.teamIds))
    case "admin.remind": self = .adminRemind(requestId: try s(.requestId))
    default: throw Unknown()
    }
  }
}

public struct AssistantSuggestion: Decodable, Hashable, Identifiable, Sendable {
  public let id: String
  /// What Apply does, in the server's words, never the AI's.
  public let label: String
  public let warning: String?
  /// Can't be taken back, or messages other people.
  public let danger: Bool
  public let change: AssistantChange

  public init(id: String, label: String, warning: String? = nil, danger: Bool = false, change: AssistantChange) {
    self.id = id; self.label = label; self.warning = warning; self.danger = danger; self.change = change
  }

  private enum Keys: String, CodingKey { case id, label, warning, danger, change }
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    id = try c.decode(String.self, forKey: .id)
    label = try c.decode(String.self, forKey: .label)
    warning = try c.decodeIfPresent(String.self, forKey: .warning)
    danger = try c.decodeIfPresent(Bool.self, forKey: .danger) ?? false
    change = try c.decode(AssistantChange.self, forKey: .change)
  }
}

// ── The answer ────────────────────────────────────────────────────────────

public enum AssistantEvent: Hashable, Sendable {
  case text(String)
  /// What it's busy with: "Checking who's free".
  case status(String)
  case screen(ScreenAction)
  case change(AssistantSuggestion)
  /// Something it tried that can't be done, and why.
  case refused(String)
  /// Up to three things worth asking next.
  case next([String])
  /// Always last, unless the connection drops.
  case done
  /// The server's words: a daily limit, the AI declining, a timeout.
  case error(String)
}

public enum AssistantStream {
  /// One line as an event, or nil for one this app doesn't know (a newer
  /// server's event, or a move or change it can't make): skipped, not fatal.
  public static func event(line: String) -> AssistantEvent? {
    let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty,
          let object = try? JSONSerialization.jsonObject(with: Data(trimmed.utf8)) as? [String: Any],
          let type = object["type"] as? String else { return nil }
    let text = object["text"] as? String
    func decode<T: Decodable>(_: T.Type, _ key: String) -> T? {
      guard let inner = object[key], let data = try? JSONSerialization.data(withJSONObject: inner) else { return nil }
      return try? TapWorship.makeDecoder().decode(T.self, from: data)
    }
    switch type {
    case "text": return text.map(AssistantEvent.text)
    case "status": return text.map(AssistantEvent.status)
    case "refused": return text.map(AssistantEvent.refused)
    case "error": return .error(text ?? "Something went wrong.")
    case "done": return .done
    case "next": return (object["prompts"] as? [String]).map { .next(Array($0.prefix(3))) }
    case "screen": return decode(ScreenAction.self, "action").map(AssistantEvent.screen)
    case "change": return decode(AssistantSuggestion.self, "suggestion").map(AssistantEvent.change)
    default: return nil
    }
  }
}

/// Bytes as they arrive, cut wherever the network cut them, into whole events.
/// Splits on the newline BYTE, which can't fall inside a UTF-8 character, so a
/// letter cut in half between two chunks is joined before it's read.
public struct AssistantLineSplitter: Sendable {
  private var held = Data()
  public init() {}

  public mutating func feed(_ chunk: Data) -> [AssistantEvent] {
    held.append(chunk)
    var events: [AssistantEvent] = []
    while let newline = held.firstIndex(of: 0x0A) {
      let line = held[held.startIndex..<newline]
      if let event = AssistantStream.event(line: String(decoding: line, as: UTF8.self)) { events.append(event) }
      held = Data(held[held.index(after: newline)...])
    }
    return events
  }

  /// The end of the stream: a last line sent without its newline still counts.
  public mutating func finish() -> [AssistantEvent] {
    defer { held = Data() }
    return AssistantStream.event(line: String(decoding: held, as: UTF8.self)).map { [$0] } ?? []
  }
}

// ── The conversation, as data (the web's lib/assistant/chat.ts) ──────────

public enum AssistantItemState: String, Hashable, Sendable {
  case open, applying, applied, failed, dismissed, undone
}

public struct AssistantItem: Hashable, Identifiable, Sendable {
  public var suggestion: AssistantSuggestion
  public var state: AssistantItemState
  /// Why it failed, or why Undo didn't.
  public var note: String?
  public var id: String { suggestion.id }
  public init(suggestion: AssistantSuggestion, state: AssistantItemState = .open, note: String? = nil) {
    self.suggestion = suggestion; self.state = state; self.note = note
  }
}

public struct AssistantPart: Hashable, Identifiable, Sendable {
  public enum Kind: Sendable { case text, move }
  public enum MoveState: Sendable { case running, done, failed, skipped }
  public let id: String
  public var kind: Kind
  public var text: String
  public var moveState: MoveState?
  public init(id: String = UUID().uuidString, kind: Kind, text: String, moveState: MoveState? = nil) {
    self.id = id; self.kind = kind; self.text = text; self.moveState = moveState
  }
}

public struct AssistantMessage: Hashable, Identifiable, Sendable {
  public enum From: Sendable { case person, assistant }
  public enum State: Sendable { case answering, done, stopped, failed }
  public let id: String
  public let from: From
  /// The person's words; an answer's are in `parts`.
  public var text: String
  public var parts: [AssistantPart] = []
  public var items: [AssistantItem] = []
  public var refused: [String] = []
  public var next: [String] = []
  /// What it's busy with, until the words arrive.
  public var status = ""
  public var state: State
  public var error: String?

  public static func person(_ text: String, id: String = UUID().uuidString) -> AssistantMessage {
    AssistantMessage(id: id, from: .person, text: text, state: .done)
  }
  public static func blankAnswer(id: String = UUID().uuidString) -> AssistantMessage {
    AssistantMessage(id: id, from: .assistant, text: "", state: .answering)
  }

  /// The answer's words, in one piece.
  public var words: String { parts.filter { $0.kind == .text }.map(\.text).joined() }
}

public enum AssistantChat {
  /// One conversation per person per org ("all" when no one org is picked),
  /// like the web: switching org shows that org's own chat.
  public static func key(userId: String, orgId: String) -> String { "\(userId)|\(orgId)" }

  /// The answer after one more event. Moves and endings are the caller's.
  public static func with(_ event: AssistantEvent, _ m: AssistantMessage) -> AssistantMessage {
    var m = m
    switch event {
    case .text(let text):
      if let last = m.parts.last, last.kind == .text {
        m.parts[m.parts.count - 1].text += text
      } else {
        // A new run of words starts at its first letter, not at a space.
        let start = String(text.drop { $0.isWhitespace })
        if !start.isEmpty { m.parts.append(AssistantPart(kind: .text, text: start)) }
      }
      m.status = ""
    case .status(let text): m.status = text
    case .change(let suggestion):
      if !m.items.contains(where: { $0.id == suggestion.id }) { m.items.append(AssistantItem(suggestion: suggestion)) }
    case .refused(let text): if !m.refused.contains(text) { m.refused.append(text) }
    case .next(let prompts): m.next = Array(prompts.prefix(3))
    case .error(let text):
      m.state = .failed
      m.error = text
      m.status = ""
    case .screen, .done: break
    }
    return m
  }

  /// Changes nobody answered are a no once the conversation moves on.
  public static func settleOpen(_ messages: [AssistantMessage]) -> [AssistantMessage] {
    messages.map { m in
      var m = m
      for i in m.items.indices where m.items[i].state == .open { m.items[i].state = .dismissed }
      return m
    }
  }

  /// How many past messages go along with a question: the server reads only
  /// its last 12 (lib/assistant/request.ts MAX_TURNS), so sending more is
  /// just a bigger request.
  public static let turnsSent = 12
  /// The longest question the server reads (MAX_ASKED); the box stops there
  /// rather than have the end of a long message quietly dropped.
  public static let maxAsk = 1_000
  /// Enough to scroll back through without keeping everything.
  public static let kept = 60

  /// The conversation as the server reads it.
  public static func turns(_ messages: [AssistantMessage]) -> [AssistantChatTurn] {
    let recent = Array(messages.suffix(turnsSent))
    return recent.indices.compactMap { i in
      let m = recent[i]
      if m.from == .person {
        // A question whose answer failed with nothing to show is left out
        // with its answer, or the next question arrives glued to it.
        if i + 1 < recent.count, recent[i + 1].from == .assistant,
           recent[i + 1].state == .failed, recent[i + 1].items.isEmpty { return nil }
        return AssistantChatTurn(from: "person", text: m.text)
      }
      if m.state == .failed && m.items.isEmpty { return nil }
      let text = m.parts
        .map { $0.kind == .text ? $0.text.trimmingCharacters(in: .whitespacesAndNewlines) : "[\($0.text)]" }
        .filter { !$0.isEmpty }
        .joined(separator: "\n")
      let settled: [AssistantItemState] = [.applied, .dismissed, .failed, .undone]
      let changes = m.items.filter { settled.contains($0.state) }
        .map { AssistantChatTurn.Outcome(label: $0.suggestion.label, outcome: $0.state.rawValue) }
      if text.isEmpty && changes.isEmpty { return nil }
      return AssistantChatTurn(from: "assistant", text: text, changes: changes.isEmpty ? nil : changes)
    }
  }

  /// An answer whose stream was cut, kept with nothing left in flight.
  public static func settle(_ m: AssistantMessage, stopped: Bool, failure: String?) -> AssistantMessage {
    var m = m
    m.status = ""
    for i in m.parts.indices where m.parts[i].moveState == .running { m.parts[i].moveState = .skipped }
    if stopped { m.state = .stopped } else if let failure { m.state = .failed; m.error = m.error ?? failure } else if m.state == .answering { m.state = .done }
    return m
  }
}

// ── Where the button shows ────────────────────────────────────────────────

/// The phone's screens that have the assistant.
public enum AssistantPage: String, CaseIterable, Sendable {
  case calendar, mySchedule, availability
  // Admin's four sections.
  case approvals, team, adminSets, requests
  /// A set's own page, pushed over Calendar or My Schedule.
  case set

  /// The web page it stands for, as the server reads `screen.path`.
  public var path: String {
    switch self {
    case .calendar: "/calendar"
    case .mySchedule: "/set-manager"
    case .availability: "/schedule"
    case .approvals: "/approvals"
    case .team: "/users"
    // Weekly set times and availability requests both live on the web's Create.
    case .adminSets, .requests: "/create"
    // The set opens over the page it came from; `about` says which set.
    case .set: "/calendar"
    }
  }
}

/// The phone's tabs, as far as the assistant cares.
public enum AssistantTab: String, Sendable { case calendar, mySchedule, availability, admin, account }

public enum AssistantPlacement {
  /// Which assistant page is on screen, or nil for no button. ONE place to
  /// add a page. No button on Settings, over a pushed page other than a set,
  /// while a sheet or the + menu is up (the chat lies on top of the page and
  /// never shares the screen with a dialog), while Team's search has the
  /// keyboard, in a read-only build, or when the server has no AI.
  public static func page(
    tab: AssistantTab, adminSection: String, pushedSet: Bool, pushedOther: Bool,
    searching: Bool, popup: Bool, readOnly: Bool, ready: Bool
  ) -> AssistantPage? {
    guard ready, !readOnly, !popup, !searching, !pushedOther else { return nil }
    switch tab {
    case .calendar: return pushedSet ? .set : .calendar
    case .mySchedule: return pushedSet ? .set : .mySchedule
    case .availability: return .availability
    case .account: return nil
    case .admin:
      if pushedSet { return nil }
      switch adminSection.lowercased() {
      case "approvals": return .approvals
      case "team": return .team
      case "sets": return .adminSets
      case "requests": return .requests
      default: return nil
      }
    }
  }

  /// Where a web page is on the phone, for a move's "go". Create's parts are
  /// Admin's Sets and Requests; generating a schedule stays on the web.
  public static func destination(_ page: AssistantWebPage, tab: String?) -> (tab: AssistantTab, adminSection: String?) {
    switch page {
    case .calendar: return (.calendar, nil)
    case .mySchedule: return (.mySchedule, nil)
    case .availability: return (.availability, nil)
    case .team: return (.admin, "team")
    case .approvals: return (.admin, "approvals")
    case .create:
      let words = (tab ?? "").lowercased()
      if words.contains("set") || words.contains("week") || words.contains("time") { return (.admin, "sets") }
      return (.admin, "requests")
    case .orgSettings, .profile: return (.account, nil)
    }
  }

  /// Moves only the web can make: the schedule review and its auto-fill.
  public static let webOnlyMoves: Set<String> = ["preview", "group", "auto-schedule"]
}

/// Matching what the assistant names to what a page offers: it's told the
/// names on screen but writes them its own way ("week", "3 months").
public enum AssistantChoice {
  /// The key meant, by key, label, part of one, or a few words more.
  public static func find(_ text: String, in choices: [(key: String, label: String)]) -> String? {
    let want = text.trimmingCharacters(in: .whitespaces).lowercased()
    guard !want.isEmpty else { return nil }
    let plain = choices.map { (key: $0.key, k: $0.key.lowercased(), l: $0.label.lowercased()) }
    return (plain.first { $0.k == want || $0.l == want }
      ?? plain.first { $0.k.hasPrefix(want) || $0.l.contains(want) }
      ?? plain.first { want.contains($0.l) })?.key
  }
}

// ── Plain helpers the apply code shares ──────────────────────────────────

public enum AssistantDates {
  /// Days in a row as ranges, the way the availability routes take them.
  public static func dayRuns(_ dates: [String]) -> [(start: String, end: String)] {
    var runs: [(start: String, end: String)] = []
    for date in Set(dates).sorted() {
      if let last = runs.last, nextDay(last.end) == date { runs[runs.count - 1].end = date } else { runs.append((date, date)) }
    }
    return runs
  }

  /// The day after a "YYYY-MM-DD", in UTC where every day has 24 hours.
  public static func nextDay(_ ymd: String) -> String? {
    var utc = Calendar(identifier: .gregorian)
    utc.timeZone = TimeZone(identifier: "UTC")!
    guard let day = date(ymd, calendar: utc), let next = utc.date(byAdding: .day, value: 1, to: day) else { return nil }
    let c = utc.dateComponents([.year, .month, .day], from: next)
    return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
  }

  /// "YYYY-MM-DD" as that day's start on `calendar`, or nil when it isn't one.
  public static func date(_ ymd: String, calendar: Calendar) -> Date? {
    let bits = ymd.split(separator: "-").compactMap { Int($0) }
    guard ymd.count == 10, bits.count == 3,
          let day = calendar.date(from: DateComponents(year: bits[0], month: bits[1], day: bits[2])),
          calendar.component(.month, from: day) == bits[1] else { return nil }
    return day
  }
}

/// One request that takes an applied change back. Only where it really puts
/// things as they were (the web's lib/assistant/undo.ts): an inverse that
/// would lose somebody's "confirmed", their other blocks or their seats isn't
/// one, and gets no Undo.
public enum AssistantUndoStep: Equatable, Sendable {
  case member(userId: String, patch: MemberPatchValue, orgId: String)
  case rename(userId: String, name: String, orgId: String)
  case deleteSet(String)
  case editSet(setId: String, startsAt: Date, durationMinutes: Int, label: String?)
  case roster(setId: String, diff: RosterDiff)
  case songs(setId: String, songs: [AssistantChange.Song])
  case deletePractice(setId: String, practiceId: String)
  case addPractice(setId: String, startsAt: Date, endsAt: Date)
  case seat(assignmentId: String, action: AssignmentAction)
  case deleteBlock(String)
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
  /// What the member route takes for one team edit (it wants whole lists),
  /// on top of where that person stands right now. nil for remove and
  /// rename, which have routes of their own.
  public static func teamPatch(_ change: AssistantChange, person: ApiAdminUser) -> MemberPatchValue? {
    switch change {
    case .teamDirector(_, let on): return .init(isMD: on)
    case .teamActive(_, let team, let active): return .init(teamActive: [team: active])
    case .teamJoin(_, let team, let roles): return .init(teamRoles: [team: roles])
    case .teamLeave(_, let team): return .init(teamIds: person.teams.map(\.id).filter { $0 != team })
    case .teamRoles(_, let team, let add, let remove):
      let had = person.teams.first { $0.id == team }?.roles ?? []
      var roles: [RoleKey] = []
      for r in had + add where !roles.contains(r) && !remove.contains(r) { roles.append(r) }
      return .init(teamRoles: [team: roles])
    default: return nil
    }
  }

  static func teamId(of change: AssistantChange) -> String? {
    switch change {
    case .teamJoin(_, let t, _), .teamLeave(_, let t), .teamRoles(_, let t, _, _), .teamActive(_, let t, _): t
    default: nil
    }
  }

  /// What a team change overwrote, restored (undo.ts undoTeam).
  public static func undoTeam(_ change: AssistantChange, before: ApiAdminUser, orgId: String) -> [AssistantUndoStep] {
    let patch = { (p: MemberPatchValue) in [AssistantUndoStep.member(userId: before.id, patch: p, orgId: orgId)] }
    let was = teamId(of: change).flatMap { id in before.teams.first { $0.id == id } }
    switch change {
    // Their seats have been opened and maybe filled by now.
    case .teamRemove: return []
    case .teamRename: return [.rename(userId: before.id, name: before.name, orgId: orgId)]
    case .teamDirector: return patch(.init(isMD: before.isMD))
    case .teamActive: return was.map { patch(.init(teamActive: [$0.id: $0.active])) } ?? []
    case .teamJoin:
      // Already on it: joining only rewrote their roles.
      if let was { return patch(.init(teamRoles: [was.id: was.roles])) }
      return patch(.init(teamIds: before.teams.map(\.id)))
    case .teamRoles, .teamLeave:
      guard let was else { return [] }
      return patch(.init(teamRoles: [was.id: was.roles], teamActive: [was.id: was.active]))
    default: return []
    }
  }

  /// One seat's edit as the roster route takes it, against the set as it is.
  /// nil = the seat it names isn't there any more.
  public static func seatDiff(role: RoleKey, outUserId: String?, inUserId: String?, set: ApiSet) -> RosterDiff? {
    guard let outUserId else {
      guard let inUserId else { return nil }
      return RosterDiff(removed: [], reassigned: [], added: [.init(role: role, userId: inUserId, guestTeamId: nil)])
    }
    guard let seat = set.assignments.first(where: { $0.role == role && $0.user.id == outUserId }) else { return nil }
    if let inUserId { return RosterDiff(removed: [], reassigned: [.init(id: seat.id, userId: inUserId)], added: []) }
    return RosterDiff(removed: [seat.id], reassigned: [], added: [])
  }

  /// A roster edit on a saved set, reversed seat for seat (undo.ts undoSeat).
  public static func undoSeat(role: RoleKey, outUserId: String?, inUserId: String?, before: ApiSet, after: ApiSet) -> [AssistantUndoStep] {
    // The set's director moved with the seat, and a roster edit can't move it back.
    if before.mdUserId != after.mdUserId { return [] }
    let seat = { (set: ApiSet, user: String) in set.assignments.first { $0.role == role && $0.user.id == user } }
    let was = outUserId.flatMap { seat(before, $0) }
    let now = inUserId.flatMap { seat(after, $0) }
    // Putting them back would ask someone who had already said yes to say it again.
    if let was, was.status != .pending { return [] }
    let roster = { (d: RosterDiff) in [AssistantUndoStep.roster(setId: before.id, diff: d)] }
    if let was, let now { return roster(RosterDiff(removed: [], reassigned: [.init(id: now.id, userId: was.user.id)], added: [])) }
    if let now { return roster(RosterDiff(removed: [now.id], reassigned: [], added: [])) }
    if let was {
      return roster(RosterDiff(removed: [], reassigned: [], added: [.init(role: was.role, userId: was.user.id, guestTeamId: was.guestTeamId)]))
    }
    return []
  }

  /// New availability blocks, deleted again. Only when adding them left every
  /// older block alone: the server also folds overlapping weekly ones together.
  public static func undoBlocks(before: [ApiUnavailability], after: [ApiUnavailability]) -> [AssistantUndoStep] {
    let now = Dictionary(after.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    if before.contains(where: { now[$0.id] != $0 }) { return [] }
    let had = Set(before.map(\.id))
    return after.filter { !had.contains($0.id) }.map { .deleteBlock($0.id) }
  }
}

/// Which orgs a change that doesn't name one can be about.
public struct AssistantScope: Sendable {
  /// The one in view, or "all".
  public let orgId: String
  /// Every org this person administers.
  public let adminOrgIds: [String]
  public init(orgId: String, adminOrgIds: [String]) { self.orgId = orgId; self.adminOrgIds = adminOrgIds }
  /// The admin orgs to try, the one in view first.
  public var orgsToTry: [String] {
    var orgs = adminOrgIds.contains(orgId) ? [orgId] : []
    for o in adminOrgIds where !orgs.contains(o) { orgs.append(o) }
    return orgs
  }
}

extension TapWorship {
  /// A date as the API spells it, for a body that carries a string.
  public static func isoString(_ date: Date) -> String {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f.string(from: date)
  }
}

// ── The server ────────────────────────────────────────────────────────────

extension APIClient {
  /// Whether the server has an AI (GET /api/assistant). An older server, or
  /// any failure, is a no: then nothing of the assistant shows.
  public func assistantReady() async -> Bool {
    struct Ready: Decodable { let ready: Bool }
    let answer: Ready? = try? await send("GET", "/api/assistant")
    return answer?.ready ?? false
  }

  /// The request one question sends. `public` so Checks can see it.
  public func assistantRequest(_ body: AssistantRequest) throws -> URLRequest {
    var request = try makeRequest("POST", "/api/assistant", body: body)
    request.setValue("application/x-ndjson", forHTTPHeaderField: "Accept")
    return request
  }

  #if canImport(Darwin)
  /// One question, answered event by event as the lines land. A refusal
  /// before the answer starts (signed out, a limit, no AI) throws with the
  /// server's own words; after that, trouble is an `.error` event. The stream
  /// ends without `.done` when the connection drops.
  public func askAssistant(_ body: AssistantRequest) -> AsyncThrowingStream<AssistantEvent, Error> {
    AsyncThrowingStream { continuation in
      let task = Task {
        do {
          if readOnly { throw APIError.readOnly }
          let (bytes, response) = try await URLSession.shared.bytes(for: try assistantRequest(body))
          let status = (response as? HTTPURLResponse)?.statusCode ?? 0
          if !(200..<300).contains(status) {
            var data = Data()
            for try await byte in bytes { data.append(byte) }
            try Self.check(status: status, data: data)
          }
          var splitter = AssistantLineSplitter()
          var line = Data()
          for try await byte in bytes {
            line.append(byte)
            guard byte == 0x0A else { continue }
            for event in splitter.feed(line) { continuation.yield(event) }
            line.removeAll(keepingCapacity: true)
          }
          for event in splitter.feed(line) + splitter.finish() { continuation.yield(event) }
          continuation.finish()
        } catch is CancellationError {
          continuation.finish(throwing: CancellationError())
        } catch let error as URLError where error.code == .cancelled {
          continuation.finish(throwing: CancellationError())
        } catch let error as APIError {
          continuation.finish(throwing: error)
        } catch {
          continuation.finish(throwing: APIError.network(error.localizedDescription))
        }
      }
      continuation.onTermination = { _ in task.cancel() }
    }
  }
  #endif

  // Routes the assistant's Apply needs that no screen had yet, mirroring
  // lib/assistant/apply.ts call for call.

  /// POST /api/admin/approvals by kind and id (a card has no ApiApproval).
  public func decide(kind: String, id: String, approve: Bool, orgId: String) async throws {
    struct Body: Encodable { let kind: String; let id: String; let action: ApprovalDecision }
    let _: Ignored = try await send(
      "POST", "/api/admin/approvals", body: Body(kind: kind, id: id, action: approve ? .approve : .reject), orgId: orgId)
  }

  /// POST /api/sets, answering the new set's id (so Undo can delete it).
  public func createSet(teamId: String?, startsAt: String, durationMinutes: Int, label: String?) async throws -> String {
    struct Made: Decodable { let id: String }
    let made: Made = try await send(
      "POST", "/api/sets", body: NewSetBody(teamId: teamId, startsAt: startsAt, durationMinutes: durationMinutes, label: label))
    return made.id
  }

  /// PATCH /api/sets/[id]: only the fields given. `label: .some(nil)` clears it.
  public func editSet(_ setId: String, startsAt: String?, durationMinutes: Int?, label: String??) async throws {
    let _: Ignored = try await send(
      "PATCH", "/api/sets/\(setId)", body: SetEditBody(startsAt: startsAt, durationMinutes: durationMinutes, label: label))
  }

  /// POST a practice, answering its id (so Undo can delete it).
  public func addPractice(setId: String, startsAt: String, endsAt: String) async throws -> String {
    struct Body: Encodable { let startsAt: String; let endsAt: String }
    struct Made: Decodable { let id: String }
    let made: Made = try await send("POST", "/api/sets/\(setId)/practices", body: Body(startsAt: startsAt, endsAt: endsAt))
    return made.id
  }

  /// A block on a run of days (the web's SPECIFIC with an end date, which
  /// `addTimed` doesn't send).
  public func addTimed(from start: String, to end: String, startMinute: Int, endMinute: Int) async throws {
    struct Window: Encodable { let startMinute: Int; let endMinute: Int }
    struct Body: Encodable { let type = "SPECIFIC"; let date: String; let endDate: String?; let windows: [Window] }
    let _: Ignored = try await send(
      "POST", "/api/availability",
      body: Body(date: start, endDate: end == start ? nil : end, windows: [Window(startMinute: startMinute, endMinute: endMinute)]))
  }

  /// Apply one change through the routes the app's own buttons use, in the
  /// order the web sends them. Resolves to the steps that undo it (empty =
  /// it can't be), or throws the server's reason.
  public func apply(_ change: AssistantChange, scope: AssistantScope) async throws -> [AssistantUndoStep] {
    switch change {
    case .teamRemove(let user), .teamDirector(let user, _), .teamRename(let user, _),
         .teamJoin(let user, _, _), .teamLeave(let user, _), .teamRoles(let user, _, _, _), .teamActive(let user, _, _):
      return try await applyTeam(change, userId: user, scope: scope)

    case .setCreate(_, let teamId, let startsAt, let minutes, let label):
      let id = try await createSet(teamId: teamId, startsAt: startsAt, durationMinutes: minutes, label: label)
      return [.deleteSet(id)]
    case .setDelete(let setId):
      try await deleteSet(setId)
      return []
    case .setEdit(let setId, let startsAt, let minutes, let label):
      let before = try await set(id: setId)
      try await editSet(setId, startsAt: startsAt, durationMinutes: minutes, label: label)
      return [.editSet(setId: setId, startsAt: before.startsAt, durationMinutes: before.durationMinutes, label: before.label)]
    case .setSeat(let setId, let role, let out, let into):
      let before = try await set(id: setId)
      guard let diff = AssistantApply.seatDiff(role: role, outUserId: out, inUserId: into, set: before) else {
        throw APIError.server(status: 409, message: "That seat has changed since.")
      }
      try await saveRoster(setId: setId, diff: diff)
      let after = try await set(id: setId)
      return AssistantApply.undoSeat(role: role, outUserId: out, inUserId: into, before: before, after: after)
    case .setSongs(let setId, let songs):
      let before = try await set(id: setId)
      try await saveSetlist(setId: setId, songs: songs.map { Setlist.SongBody(title: $0.title, key: $0.key) })
      let was = (before.songs ?? []).sorted { $0.order < $1.order }.map { AssistantChange.Song(title: $0.title, key: $0.key) }
      return [.songs(setId: setId, songs: was)]
    case .setPractice(let setId, let startsAt, let endsAt):
      let id = try await addPractice(setId: setId, startsAt: startsAt, endsAt: endsAt)
      return [.deletePractice(setId: setId, practiceId: id)]
    case .setPracticeDelete(let setId, let practiceId):
      let was = try await set(id: setId).practices?.first { $0.id == practiceId }
      try await deletePractice(setId: setId, practiceId: practiceId)
      return was.map { [.addPractice(setId: setId, startsAt: $0.startsAt, endsAt: $0.endsAt)] } ?? []

    case .myConfirm(let ids):
      for id in ids { try await act(on: id, .confirm) }
      return []
    case .myCover(let id, let reason):
      let was = try await myAssignments().first { $0.id == id }?.status
      try await act(on: id, .requestSwap, reason: reason)
      let back = AssistantUndoStep.seat(assignmentId: id, action: .cancelSwap)
      // Taking the request back leaves a seat unconfirmed, so say yes again.
      switch was {
      case .pending?: return [back]
      case .confirmed?: return [back, .seat(assignmentId: id, action: .confirm)]
      default: return []
      }
    case .myCoverCancel(let id):
      try await act(on: id, .cancelSwap)
      return []
    case .myTake(let id):
      try await takeCover(id)
      return []
    case .myFree(let dates):
      for run in AssistantDates.dayRuns(dates) { try await blockDays(start: run.start, end: run.end, blocked: false) }
      return []
    case .myBlock(let dates, let start, let end):
      let before = try await availability().entries
      let taken = Availability.allDayBlockedDays(before, calendar: .current)
      let left = dates.filter { !taken.contains($0) }
      // A day already blocked from end to end would only gain a second row.
      if left.isEmpty { throw APIError.server(status: 409, message: "Already blocked.") }
      for run in AssistantDates.dayRuns(left) {
        try await addTimed(from: run.start, to: run.end, startMinute: start, endMinute: min(end, Availability.fullDay))
      }
      return AssistantApply.undoBlocks(before: before, after: try await availability().entries)
    case .myBlockWeekly(let days, let start, let end, let until):
      let before = try await availability().entries
      try await addWeekly(days.map { WeeklyBlockInput(dayOfWeek: $0, startMinute: start, endMinute: end, startDate: nil, endDate: until) })
      return AssistantApply.undoBlocks(before: before, after: try await availability().entries)

    case .adminRequest(let orgId, let name, let startDate, let endDate, let teamIds):
      try await createRequest(NewAvailabilityRequest(name: name, startDate: startDate, endDate: endDate, teamIds: teamIds), orgId: orgId)
      return []
    case .adminDecide(let kind, let id, let approve):
      try await inEachOrg(scope) { try await decide(kind: kind, id: id, approve: approve, orgId: $0) }
      return []
    case .adminRemind(let id):
      try await inEachOrg(scope) { try await remindRequest(id: id, orgId: $0) }
      return []
    }
  }

  /// Run one undo step.
  public func run(_ step: AssistantUndoStep) async throws {
    switch step {
    case .member(let user, let patch, let orgId): try await updateMember(user, patch.patch, orgId: orgId)
    case .rename(let user, let name, let orgId): try await renameMember(user, name: name, orgId: orgId)
    case .deleteSet(let id): try await deleteSet(id)
    case .editSet(let id, let startsAt, let minutes, let label):
      try await editSet(id, startsAt: TapWorship.isoString(startsAt), durationMinutes: minutes, label: .some(label))
    case .roster(let setId, let diff): try await saveRoster(setId: setId, diff: diff)
    case .songs(let setId, let songs):
      try await saveSetlist(setId: setId, songs: songs.map { Setlist.SongBody(title: $0.title, key: $0.key) })
    case .deletePractice(let setId, let id): try await deletePractice(setId: setId, practiceId: id)
    case .addPractice(let setId, let startsAt, let endsAt):
      _ = try await addPractice(setId: setId, startsAt: TapWorship.isoString(startsAt), endsAt: TapWorship.isoString(endsAt))
    case .seat(let id, let action): try await act(on: id, action)
    case .deleteBlock(let id): try await deleteAvailability(id)
    }
  }

  /// The Team page's edits, each on top of where that person stands now.
  private func applyTeam(_ change: AssistantChange, userId: String, scope: AssistantScope) async throws -> [AssistantUndoStep] {
    let teamId = AssistantApply.teamId(of: change)
    // The team's own org, or else the first org of mine they're in.
    var found: (orgId: String, person: ApiAdminUser)?
    for orgId in scope.orgsToTry {
      if let teamId, try await !teams(orgId: orgId).contains(where: { $0.id == teamId }) { continue }
      if let person = try await adminUsers(orgId: orgId).first(where: { $0.id == userId }) {
        found = (orgId, person)
        break
      }
      if teamId != nil { break }
    }
    guard let (orgId, person) = found else {
      throw APIError.server(status: 404, message: "They aren't in this organization.")
    }
    switch change {
    case .teamRemove: try await removeMember(userId, orgId: orgId)
    case .teamRename(_, let name): try await renameMember(userId, name: name, orgId: orgId)
    default:
      guard let patch = AssistantApply.teamPatch(change, person: person) else { return [] }
      try await updateMember(userId, patch.patch, orgId: orgId)
    }
    return AssistantApply.undoTeam(change, before: person, orgId: orgId)
  }

  /// An id belongs to one org and is "not found" in the others.
  private func inEachOrg(_ scope: AssistantScope, _ call: (String) async throws -> Void) async throws {
    let orgs = scope.orgsToTry
    if orgs.isEmpty { throw APIError.server(status: 403, message: "Only an admin can do that.") }
    for (i, orgId) in orgs.enumerated() {
      do {
        try await call(orgId)
        return
      } catch APIError.server(404, _) where i < orgs.count - 1 {
        continue
      }
    }
  }
}

/// POST /api/sets's body, with a null team or label said out loud.
struct NewSetBody: Encodable {
  let teamId: String?
  let startsAt: String
  let durationMinutes: Int
  let label: String?
  enum CodingKeys: String, CodingKey { case teamId, startsAt, durationMinutes, label }
  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encode(teamId, forKey: .teamId)
    try c.encode(startsAt, forKey: .startsAt)
    try c.encode(durationMinutes, forKey: .durationMinutes)
    try c.encode(label, forKey: .label)
  }
}

/// PATCH /api/sets/[id]'s body: absent fields are left alone.
struct SetEditBody: Encodable {
  let startsAt: String?
  let durationMinutes: Int?
  let label: String??
  enum CodingKeys: String, CodingKey { case startsAt, durationMinutes, label }
  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encodeIfPresent(startsAt, forKey: .startsAt)
    try c.encodeIfPresent(durationMinutes, forKey: .durationMinutes)
    if let label { try c.encode(label, forKey: .label) }
  }
}
