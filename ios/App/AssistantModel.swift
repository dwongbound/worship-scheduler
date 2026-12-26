import Foundation
import Observation
import SwiftUI
import TapWorshipKit

// The assistant's conversation and its hold on the screen: the phone's half of
// the web's components/assistant/useChat.ts and lib/assistant/screen.ts.
//
// Each screen says what it shows and which moves it can make by registering an
// `AssistantScreen` (`.assistantScreen(...)` below), read only when a question
// is sent. A move from the server runs at once against whatever is on screen
// then: it switches tab or Admin section first when it must, and waits for the
// page to be ready. A change runs only after Apply, through the APIClient calls
// the app's own buttons use (TapWorshipKit's `apply`).

/// One screen's say: what's on it, the moves it can make, and how to read its
/// data again once something it shows was changed.
struct AssistantScreen {
  var ready: () -> Bool = { true }
  var about: () -> [String]
  /// By the protocol's move name ("date", "open-set"...). Each answers with
  /// the words for what it did, or throws an `AssistantMoveError`.
  var moves: [String: (ScreenAction) async throws -> String] = [:]
  var refresh: (() async -> Void)?
}

/// Something the person reads about why a move didn't happen.
struct AssistantMoveError: Error { let message: String }

extension AppTab {
  var assistantTab: AssistantTab {
    switch self {
    case .calendar: .calendar
    case .mySets: .mySchedule
    case .availability: .availability
    case .admin: .admin
    case .account: .account
    }
  }
}

@MainActor
@Observable
final class AssistantModel {
  /// Set by AppModel once it exists.
  @ObservationIgnored weak var app: AppModel?

  /// GET /api/assistant said there's an AI. False = no trace of it anywhere.
  var ready = false
  /// The chat lies over the page.
  var open = false
  /// A set's page is pushed in these tabs (the button's page becomes `.set`).
  var pushedSet: Set<AssistantTab> = []

  /// Every conversation this session, one per person and org (the web keeps
  /// them for the tab's life; this, for the app's).
  private var conversations: [String: [AssistantMessage]] = [:]
  /// The conversation an answer is going into: pinned while it streams, so a
  /// move that switches org takes the conversation along.
  private var pinnedKey: String?
  var answering = false
  var applying = false
  /// The latest changes applied, while they can still be taken back.
  private(set) var undoable: Undoable?
  /// What's typed but not sent, kept while the chat is closed.
  var draft = "" {
    didSet { if draft.count > AssistantChat.maxAsk { draft = String(draft.prefix(AssistantChat.maxAsk)) } }
  }
  /// Bumps on every word, so the chat can follow the end of the answer.
  private(set) var tick = 0

  struct Undoable {
    let messageId: String
    let ids: [String]
    let steps: [AssistantUndoStep]
    /// Some of what was applied can't be taken back.
    let partial: Bool
  }

  @ObservationIgnored private var screens: [AssistantPage: AssistantScreen] = [:]
  @ObservationIgnored private var setLayers: [AssistantTab: AssistantScreen] = [:]
  @ObservationIgnored private var request: Task<Void, Never>?
  /// Stop was pressed: moves still queued for this answer are skipped.
  @ObservationIgnored private var stopRequested = false

  // MARK: Screens

  func register(_ page: AssistantPage, _ screen: AssistantScreen) { screens[page] = screen }

  /// A set's page is on top in this tab until `removeSet`.
  func registerSet(on tab: AssistantTab, _ screen: AssistantScreen) {
    setLayers[tab] = screen
    pushedSet.insert(tab)
  }
  func removeSet(on tab: AssistantTab) {
    setLayers[tab] = nil
    pushedSet.remove(tab)
  }

  private var tab: AssistantTab { app?.currentTab.assistantTab ?? .mySchedule }

  /// The page under the chat, ignoring anything pushed over it.
  private var pageOnScreen: AssistantPage? {
    switch tab {
    case .calendar: .calendar
    case .mySchedule: .mySchedule
    case .availability: .availability
    case .account: nil
    case .admin:
      switch app?.adminSection {
      case .approvals?: .approvals
      case .team?: .team
      case .chats?: .adminSets
      case .requests?: .requests
      case nil: nil
      }
    }
  }

  /// The page, then the set over it: the last one is on top.
  private var onScreen: [AssistantScreen] {
    [pageOnScreen.flatMap { screens[$0] }, setLayers[tab]].compactMap { $0 }.filter { $0.ready() }
  }

  /// What the server is told about the screen with each question.
  private var screenState: AssistantScreenState {
    var can = ["go", "org", "open-set"]
    if app?.isAdminAnywhere == true { can.append("open-person") }
    if setLayers[tab] != nil { can.append("close") }
    for screen in onScreen { for name in screen.moves.keys where !can.contains(name) { can.append(name) } }
    let page = setLayers[tab] != nil ? AssistantPage.set : pageOnScreen
    return AssistantScreenState(
      path: page?.path ?? "/profile",
      about: ["They're on the iPhone app. The schedule review and Auto schedule are on the website only."]
        + onScreen.flatMap { $0.about() },
      can: can)
  }

  // MARK: The conversation

  /// The org a question is about: the one Calendar and My Schedule show, or All.
  private var orgId: String { app?.viewOrgID ?? "all" }
  private var liveKey: String { AssistantChat.key(userId: app?.session?.user.id ?? "", orgId: orgId) }
  private var key: String { pinnedKey ?? liveKey }

  var messages: [AssistantMessage] { conversations[key] ?? [] }
  private func show(_ next: [AssistantMessage]) {
    conversations[key] = Array(next.suffix(AssistantChat.kept))
  }
  private func edit(_ id: String, _ change: (inout AssistantMessage) -> Void) {
    var all = messages
    guard let i = all.firstIndex(where: { $0.id == id }) else { return }
    change(&all[i])
    show(all)
  }

  func send(_ text: String) {
    let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !words.isEmpty, !answering, !applying else { return }
    draft = ""
    undoable = nil
    answer(AssistantChat.settleOpen(messages) + [.person(words)])
  }

  /// The last question again, in place of the answer it got.
  func retry() {
    guard !answering, let at = messages.lastIndex(where: { $0.from == .person }) else { return }
    answer(Array(messages[...at]))
  }

  func stop() {
    stopRequested = true
    request?.cancel()
  }

  func clear() {
    stop()
    undoable = nil
    show([])
  }

  /// Signing out: nobody's conversation is left behind.
  func forget() {
    stop()
    conversations = [:]
    undoable = nil
    draft = ""
    open = false
    ready = false
  }

  private func answer(_ history: [AssistantMessage]) {
    guard let app else { return }
    pinnedKey = liveKey
    let reply = AssistantMessage.blankAnswer()
    let id = reply.id
    show(history + [reply])
    answering = true
    stopRequested = false
    moveQueue = nil
    let body = AssistantRequest(orgId: orgId, screen: screenState, turns: AssistantChat.turns(history))
    let api = app.api

    request = Task { [weak self] in
      // One move at a time, each on the screen the last one left. When one
      // can't be made, those after it were meant for a screen that isn't there.
      var moves: [ScreenAction] = []
      var failure: String?
      var finished = false
      do {
        for try await event in api.askAssistant(body) {
          guard let self else { return }
          switch event {
          case .screen(let action): moves.append(action); self.queue(action, in: id)
          case .done: finished = true
          case .error(let text): finished = true; failure = text; self.edit(id) { $0 = AssistantChat.with(event, $0) }
          default: self.edit(id) { $0 = AssistantChat.with(event, $0) }
          }
          self.tick += 1
        }
        if !finished { failure = "The answer was cut off." }
      } catch is CancellationError {
      } catch {
        failure = self?.app?.handle(error) ?? "Couldn't reach the assistant."
      }
      guard let self else { return }
      _ = await self.moveQueue?.value
      self.edit(id) { $0 = AssistantChat.settle($0, stopped: Task.isCancelled, failure: failure) }
      self.answering = false
      self.pinnedKey = nil
      self.tick += 1
    }
  }

  // MARK: Moving the screen

  @ObservationIgnored private var moveQueue: Task<Bool, Never>?

  private func queue(_ action: ScreenAction, in answerId: String) {
    let part = AssistantPart(kind: .move, text: Self.describe(action), moveState: .running)
    edit(answerId) { $0.parts.append(part); $0.status = "" }
    let before = moveQueue
    moveQueue = Task { [weak self] in
      let ok = await before?.value ?? true
      guard let self else { return false }
      guard ok, !self.stopRequested else {
        self.setMove(part.id, in: answerId, .skipped, nil)
        return false
      }
      do {
        let said = try await self.perform(action)
        self.setMove(part.id, in: answerId, .done, said)
        return true
      } catch let error as AssistantMoveError {
        self.setMove(part.id, in: answerId, .failed, error.message)
      } catch {
        self.setMove(part.id, in: answerId, .failed, "That didn't work.")
      }
      return false
    }
  }

  private func setMove(_ partId: String, in answerId: String, _ state: AssistantPart.MoveState, _ text: String?) {
    edit(answerId) { m in
      guard let i = m.parts.firstIndex(where: { $0.id == partId }) else { return }
      m.parts[i].moveState = state
      if let text { m.parts[i].text = text }
    }
  }

  /// What a move is about to do, for its line in the chat while it does it.
  static func describe(_ action: ScreenAction) -> String {
    switch action {
    case .go: "Opening a page"
    case .org: "Switching org"
    case .date: "Changing the date"
    case .view, .group: "Changing the view"
    case .filter: "Filtering"
    case .openSet: "Opening the set"
    case .openPerson: "Finding them"
    case .point: "Pointing it out"
    case .close: "Closing"
    case .preview: "Opening the review"
    case .autoSchedule: "Filling the seats"
    }
  }

  private func cant(_ message: String) -> AssistantMoveError { AssistantMoveError(message: message) }

  /// Make one move. Resolves to what happened, or throws why not.
  private func perform(_ action: ScreenAction) async throws -> String {
    guard let app else { throw cant("That didn't work.") }
    if AssistantPlacement.webOnlyMoves.contains(action.name) {
      throw cant("That's on the website: the schedule review isn't on the phone.")
    }
    // A sheet or menu is up: moving underneath it would hide what changed.
    if app.backdropFocused { throw cant("Close what's open first.") }

    switch action {
    case .go(let page, let tabName):
      let (tab, section) = AssistantPlacement.destination(page, tab: tabName)
      try await go(tab, section: section)
      let title = section.flatMap(AdminSection.init(assistantKey:))?.rawValue ?? Self.title(of: tab)
      // A tab within the page ("week", "Requests") is a view of it.
      if page != .create, let tabName, let view = onScreen.last?.moves["view"] {
        if let said = try? await view(.view(tabName)) { return "Opened \(title) · \(said)" }
      }
      return "Opened \(title)"

    case .org(let id):
      if id == "all" {
        app.chooseViewOrg(nil)
        return "Showing all orgs"
      }
      guard let org = app.myOrgs.first(where: { $0.orgId == id }) else { throw cant("That isn't one of your orgs.") }
      app.chooseViewOrg(id)
      if org.isAdmin { app.adminOrgID = id }
      return "Switched to \(org.orgName)"

    case .close:
      guard let close = setLayers[tab]?.moves["close"] else { return "Nothing was open" }
      return try await close(action)

    case .openSet(let setId):
      if let open = onScreen.last?.moves["open-set"], let said = try? await open(action) { return said }
      // Calendar opens any set I may see, the way a tapped notification does.
      try await go(.calendar, section: nil)
      if setLayers[.calendar] != nil, let close = setLayers[.calendar]?.moves["close"] { _ = try? await close(.close) }
      app.openSetID = setId
      guard await until({ self.setLayers[.calendar] != nil }) else { throw cant("That set didn't open.") }
      return "Opened the set"

    case .openPerson:
      guard app.isAdminAnywhere else { throw cant("Only an admin can do that.") }
      try await go(.admin, section: "team")
      guard let open = screens[.team]?.moves["open-person"] else { throw cant("The team didn't open.") }
      return try await open(action)

    default:
      // On whatever is on top; a set's page steps back when only the page under it can.
      if let move = setLayers[tab]?.moves[action.name] { return try await move(action) }
      guard let page = pageOnScreen.flatMap({ screens[$0] }), let move = page.moves[action.name] else {
        throw cant("That can't be done on this page.")
      }
      if let close = setLayers[tab]?.moves["close"] { _ = try await close(.close) }
      return try await move(action)
    }
  }

  /// Switch to a tab (and Admin section), and wait until its page is ready.
  private func go(_ target: AssistantTab, section: String?) async throws {
    guard let app else { return }
    let appTab: AppTab = switch target {
    case .calendar: .calendar
    case .mySchedule: .mySets
    case .availability: .availability
    case .admin: .admin
    case .account: .account
    }
    if target == .admin && !app.isAdminAnywhere { throw cant("Only admins can open that.") }
    if let section, let admin = AdminSection(assistantKey: section) {
      withAnimation(.smooth(duration: 0.3)) { app.adminSection = admin }
    }
    if app.currentTab != appTab { app.tabRequest = appTab }
    let landed = await until {
      guard app.currentTab == appTab else { return false }
      guard let page = self.pageOnScreen, let screen = self.screens[page] else { return target == .account }
      return screen.ready()
    }
    if !landed { throw cant("\(Self.title(of: target)) didn't open in time.") }
  }

  private static func title(of tab: AssistantTab) -> String {
    switch tab {
    case .calendar: "Calendar"
    case .mySchedule: "My Schedule"
    case .availability: "Availability"
    case .admin: "Admin"
    case .account: "Settings"
    }
  }

  /// Wait for something to be so. False when it never is.
  private func until(_ look: @escaping @MainActor () -> Bool, seconds: Double = 8) async -> Bool {
    let end = Date().addingTimeInterval(seconds)
    while !look() {
      if Date() > end || Task.isCancelled { return false }
      try? await Task.sleep(for: .milliseconds(50))
    }
    // A frame for what changed to be drawn before the next move.
    try? await Task.sleep(for: .milliseconds(60))
    return true
  }

  // MARK: Applying

  func dismiss(_ messageId: String, ids: [String]) {
    setItems(messageId, ids) { $0.state = .dismissed }
  }

  private func setItems(_ messageId: String, _ ids: [String], _ change: (inout AssistantItem) -> Void) {
    edit(messageId) { m in
      for i in m.items.indices where ids.contains(m.items[i].id) { change(&m.items[i]) }
    }
  }

  /// Do these, one after another, and say how each one went.
  func apply(_ messageId: String, ids: [String]) async {
    guard let app, !answering, !applying,
          let message = messages.first(where: { $0.id == messageId }) else { return }
    let picked = message.items.filter { ids.contains($0.id) && $0.state == .open }
    guard !picked.isEmpty else { return }
    applying = true
    undoable = nil
    setItems(messageId, picked.map(\.id)) { $0.state = .applying; $0.note = nil }
    let scope = AssistantScope(orgId: orgId, adminOrgIds: app.adminOrgs?.map(\.orgId) ?? [])

    var steps: [AssistantUndoStep] = []
    var undoIds: [String] = []
    var partial = false
    for item in picked {
      do {
        let back = try await app.api.apply(item.suggestion.change, scope: scope)
        // Last applied, first undone.
        steps = back + steps
        if back.isEmpty { partial = true } else { undoIds.append(item.id) }
        setItems(messageId, [item.id]) { $0.state = .applied }
      } catch {
        let note = app.handle(error) ?? "That didn't go through."
        setItems(messageId, [item.id]) { $0.state = .failed; $0.note = note }
      }
    }
    if !undoIds.isEmpty {
      undoable = Undoable(messageId: messageId, ids: undoIds, steps: steps, partial: partial)
    }
    await refreshScreens()
    applying = false
  }

  /// Put the last applied changes back.
  func undo() async {
    guard let app, let undoable, !applying else { return }
    applying = true
    var problem: String?
    do {
      for step in undoable.steps { try await app.api.run(step) }
    } catch {
      problem = app.handle(error) ?? "That didn't go through."
    }
    self.undoable = nil
    setItems(undoable.messageId, undoable.ids) { item in
      if let problem { item.note = "Couldn't undo. \(problem)" } else { item.state = .undone; item.note = nil }
    }
    await refreshScreens()
    applying = false
  }

  /// Everything on screen reads its data again, and the tab badges with it.
  private func refreshScreens() async {
    let all = Array(screens.values) + Array(setLayers.values)
    await withTaskGroup(of: Void.self) { group in
      for screen in all { if let refresh = screen.refresh { group.addTask { await refresh() } } }
    }
    await app?.refreshBadges()
  }
}

extension AdminSection {
  /// "team", "sets"... as the assistant's placement rule spells them.
  init?(assistantKey: String) {
    guard let found = AdminSection.allCases.first(where: { $0.rawValue.lowercased() == assistantKey.lowercased() }) else { return nil }
    self = found
  }
}

// MARK: The screens' hooks

/// Registers a page with the assistant once it's on screen. Every tab stays
/// mounted, so a page registers once and stays; which one is in front is
/// read from the tab bar when a question is sent.
private struct AssistantScreenHook: ViewModifier {
  @Environment(AppModel.self) private var model
  let page: AssistantPage
  let make: () -> AssistantScreen
  func body(content: Content) -> some View {
    // Not for a read-only build or a server with no AI: nothing to register for.
    content.onAppear { model.assistant.register(page, make()) }
  }
}

/// A set's page, pushed over a tab, for as long as it's showing.
private struct AssistantSetHook: ViewModifier {
  @Environment(AppModel.self) private var model
  @Environment(\.appTab) private var tab
  let make: () -> AssistantScreen
  func body(content: Content) -> some View {
    content
      .onAppear { if let tab { model.assistant.registerSet(on: tab.assistantTab, make()) } }
      .onDisappear { if let tab { model.assistant.removeSet(on: tab.assistantTab) } }
  }
}

extension View {
  /// What this page tells the assistant, and the moves it can make. The
  /// closures read the page's @State when they're called, so they're current.
  func assistantScreen(_ page: AssistantPage, _ make: @escaping () -> AssistantScreen) -> some View {
    modifier(AssistantScreenHook(page: page, make: make))
  }

  /// The same for a set's page pushed over a tab.
  func assistantSet(_ make: @escaping () -> AssistantScreen) -> some View {
    modifier(AssistantSetHook(make: make))
  }
}

enum AssistantWords {
  /// "Sun, Jan 11"
  static func day(_ date: Date) -> String { date.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day()) }
  /// "January 2027"
  static func month(_ date: Date) -> String { date.formatted(.dateTime.month(.wide).year()) }
}
