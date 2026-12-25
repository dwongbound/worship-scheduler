import SwiftUI
import TapWorshipKit

// The AI assistant on the phone: a sparkle button at the bottom left (across
// from the page's +) that opens a chat sheet. Only on pages that have one
// (AssistantPlacement.page — Admin › Team for now), only for admins, and only
// when the server has an AI. The server suggests; nothing changes until Apply.

/// The sparkle disc: the +'s size and weight, so the two read as a pair.
struct SparkleDisc: View {
  var body: some View {
    Image(systemName: "sparkles")
      .font(.system(size: 20, weight: .semibold))
      .foregroundStyle(.white)
      .frame(width: PlusDisc.size, height: PlusDisc.size)
      .background(Circle().fill(LinearGradient(
        colors: [Color(red: 0.55, green: 0.36, blue: 0.96), Color(red: 0.31, green: 0.27, blue: 0.9)],
        startPoint: .topLeading, endPoint: .bottomTrailing)))
      .shadow(color: .black.opacity(0.18), radius: 6, y: 2)
      .contentShape(Circle())
  }
}

/// The button, placed by the app over every page. It fades in when an
/// assistant page is on screen and out when it isn't.
struct AssistantButton: View {
  @Environment(AppModel.self) private var model
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  let onAdminTab: Bool

  private var page: AssistantPage? {
    AssistantPlacement.page(
      onAdminTab: onAdminTab,
      adminSection: model.adminSection.rawValue.lowercased(),
      pushed: model.teamPushed || model.adminPushed,
      searching: model.teamSearchOpen,
      readOnly: model.readOnly,
      ready: model.assistantReady
    )
  }

  var body: some View {
    ZStack {
      if page != nil {
        Button { model.assistantOpen = true } label: { SparkleDisc() }
          .buttonStyle(.plain)
          .accessibilityLabel("Ask the assistant")
          .transition(.opacity)
      }
    }
    .animation(reduceMotion ? nil : .easeInOut(duration: 0.25), value: page)
  }
}

// ── The sheet ─────────────────────────────────────────────────────────────

private struct ChatEntry: Identifiable {
  let id = UUID()
  var turn: AssistantTurn
  var suggestions: [AssistantSuggestion] = []
  var refused: [String] = []
  var failed = false
  /// "Applied" / "Dismissed" / what went wrong, under the card.
  var result: String?
}

struct AssistantSheet: View {
  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  let page: AssistantPage
  let examples: [String]
  /// The people on the page now, for tracking team lists while applying.
  let users: [ApiAdminUser]
  /// Reload the page once something was applied.
  let onApplied: () async -> Void

  @State private var entries: [ChatEntry] = []
  @State private var draft = ""
  @State private var asking = false
  @State private var applying: UUID?
  @State private var appliedTick = 0
  @FocusState private var typing: Bool

  var body: some View {
    NavigationStack {
      ScrollViewReader { proxy in
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 12) {
            if entries.isEmpty { intro }
            ForEach(entries) { entry in
              bubble(entry).id(entry.id)
            }
            if asking {
              ProgressView().padding(.leading, 4).id("thinking")
            }
          }
          .padding(16)
        }
        .scrollDismissesKeyboard(.interactively)
        .onChange(of: entries.count) { _, _ in
          withAnimation { proxy.scrollTo(entries.last?.id, anchor: .bottom) }
        }
        .onChange(of: asking) { _, now in
          if now { withAnimation { proxy.scrollTo("thinking", anchor: .bottom) } }
        }
      }
      .background(Color.twPage)
      .navigationTitle("Assistant")
      .navigationBarTitleDisplayMode(.inline)
      .sheetChrome(close: { dismiss() })
      .safeAreaInset(edge: .bottom) { inputBar }
    }
    .sensoryFeedback(.impact(weight: .light), trigger: appliedTick)
    .presentationDetents([.large])
  }

  private var intro: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text("Ask about your team, or ask for a change. Nothing changes until you tap Apply.")
        .font(TW.subheadline)
        .foregroundStyle(.secondary)
      ForEach(examples, id: \.self) { example in
        Button { send(example) } label: {
          Text(example)
            .font(TW.subheadline)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .padding(.horizontal, 14)
            .background(RoundedRectangle(cornerRadius: 12).fill(Color.twAccentSoft))
        }
        .buttonStyle(.plain)
        .foregroundStyle(Color.twAccent)
      }
    }
  }

  @ViewBuilder private func bubble(_ entry: ChatEntry) -> some View {
    let mine = entry.turn.from == .admin
    VStack(alignment: mine ? .trailing : .leading, spacing: 8) {
      Text(entry.turn.text)
        .font(TW.body)
        .foregroundStyle(mine ? Color.white : entry.failed ? Color.red : Color.primary)
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(RoundedRectangle(cornerRadius: 18).fill(mine ? Color.twAccent : Color.twCard))
        .frame(maxWidth: 320, alignment: mine ? .trailing : .leading)
      ForEach(entry.refused, id: \.self) { line in
        Label(line, systemImage: "nosign").font(TW.footnote).foregroundStyle(.secondary)
      }
      if !entry.suggestions.isEmpty { card(entry) }
    }
    .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
  }

  private func card(_ entry: ChatEntry) -> some View {
    let danger = entry.suggestions.contains(where: \.danger)
    return VStack(alignment: .leading, spacing: 8) {
      Text(entry.suggestions.count == 1 ? "Suggested change" : "Suggested changes")
        .font(TW.caption.weight(.semibold))
        .foregroundStyle(.secondary)
        .textCase(.uppercase)
      ForEach(entry.suggestions, id: \.self) { s in
        VStack(alignment: .leading, spacing: 2) {
          Label(s.label, systemImage: s.danger ? "exclamationmark.triangle.fill" : "circle.fill")
            .labelStyle(SuggestionLabel(danger: s.danger))
            .font(TW.subheadline)
          if let warning = s.warning {
            Text(warning).font(TW.footnote).foregroundStyle(.orange).padding(.leading, 18)
          }
        }
      }
      if let result = entry.result {
        Text(result).font(TW.footnote).foregroundStyle(.secondary)
      } else {
        HStack(spacing: 10) {
          Button("Dismiss") { dismissSuggestions(entry.id) }
            .buttonStyle(.bordered)
          Button {
            Task { await apply(entry.id) }
          } label: {
            if applying == entry.id { ProgressView().tint(.white) } else { Text("Apply") }
          }
          .buttonStyle(.borderedProminent)
          .tint(danger ? .red : Color.twAccent)
        }
        // Large: a 44pt+ target, like every other button in a sheet.
        .controlSize(.large)
        .disabled(applying != nil)
      }
    }
    .padding(14)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(RoundedRectangle(cornerRadius: 16).fill(Color.twCard))
    .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(danger ? Color.red.opacity(0.4) : Color.twBorder))
  }

  private var inputBar: some View {
    HStack(alignment: .bottom, spacing: 8) {
      TextField("Ask or say what to change", text: $draft, axis: .vertical)
        .font(TW.body)
        .lineLimit(1...4)
        .focused($typing)
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .background(RoundedRectangle(cornerRadius: 22).fill(Color.twCard))
        .submitLabel(.send)
        .onSubmit { send(draft) }
      Button { send(draft) } label: {
        Image(systemName: "arrow.up")
          .font(.system(size: 17, weight: .semibold))
          .foregroundStyle(.white)
          .frame(width: 44, height: 44)
          .background(Circle().fill(Color.twAccent))
      }
      .buttonStyle(.plain)
      .disabled(asking || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      .opacity(asking || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? 0.4 : 1)
      .accessibilityLabel("Send")
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 8)
    .background(Color.twPage)
  }

  // ── Talking to the server ───────────────────────────────────────────────

  /// The conversation as the server takes it, with what became of each card.
  private var turns: [AssistantTurn] {
    entries.filter { !$0.failed }.map { e in
      var t = e.turn
      if !e.suggestions.isEmpty {
        t.suggested = e.suggestions.map(\.label)
        t.outcome = e.result == "Applied" ? .applied : .dismissed
      }
      return t
    }
  }

  private func send(_ text: String) {
    let question = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !question.isEmpty, !asking else { return }
    draft = ""
    entries.append(ChatEntry(turn: AssistantTurn(from: .admin, text: question)))
    asking = true
    let ask = turns
    Task {
      defer { asking = false }
      do {
        let reply = try await AssistantDemo.ask(page, turns: ask, users: users, model: model)
        entries.append(ChatEntry(
          turn: AssistantTurn(from: .assistant, text: reply.reply.isEmpty ? "Here's what I'd change." : reply.reply),
          suggestions: reply.suggestions, refused: reply.refused))
      } catch {
        let message = model.handle(error) ?? "Couldn't reach the assistant. Try again."
        entries.append(ChatEntry(turn: AssistantTurn(from: .assistant, text: message), failed: true))
      }
    }
  }

  private func dismissSuggestions(_ id: UUID) {
    guard let i = entries.firstIndex(where: { $0.id == id }) else { return }
    entries[i].result = "Dismissed"
  }

  private func apply(_ id: UUID) async {
    guard let i = entries.firstIndex(where: { $0.id == id }),
          let orgId = await model.currentAdminOrgID() else { return }
    applying = id
    defer { applying = nil }
    let suggestions = entries[i].suggestions
    let steps = AssistantApply.steps(suggestions.map(\.action), users: users)
    var failed: [String] = []
    for (step, suggestion) in zip(steps, suggestions) {
      do { try await AssistantDemo.run(step, orgId: orgId, model: model) } catch { failed.append(suggestion.label) }
    }
    entries[i].result = failed.isEmpty ? "Applied" : "Didn't work: \(failed.joined(separator: "; "))"
    appliedTick += 1
    await onApplied()
  }
}

private struct SuggestionLabel: LabelStyle {
  let danger: Bool
  func makeBody(configuration: Configuration) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      configuration.icon
        .font(.system(size: danger ? 11 : 5))
        .foregroundStyle(danger ? Color.red : Color.secondary)
        .frame(width: 10)
      configuration.title
    }
  }
}

// ── Canned answers for screenshots (DEBUG only) ──────────────────────────

/// With TAPWORSHIP_ASSISTANT_DEMO=1 on a debug build, the button shows and
/// the assistant answers from here instead of the server, and Apply changes
/// nothing — so screenshots never need an AI key or write anywhere. Every
/// other build goes straight to the server.
enum AssistantDemo {
  static var on: Bool {
    #if DEBUG
    ProcessInfo.processInfo.environment["TAPWORSHIP_ASSISTANT_DEMO"] == "1"
    #else
    false
    #endif
  }

  @MainActor
  static func ask(_ page: AssistantPage, turns: [AssistantTurn], users: [ApiAdminUser], model: AppModel) async throws -> AssistantReply {
    guard on else {
      guard let orgId = await model.currentAdminOrgID() else { throw APIError.network("No org") }
      return try await model.api.askAssistant(page, turns: turns, orgId: orgId)
    }
    try? await Task.sleep(for: .seconds(1))
    let someone = users.first { !$0.isMD } ?? users.first
    let team = someone?.teams.first
    guard let someone, let team else { return AssistantReply(reply: "No one's on a team yet.", suggestions: []) }
    if turns.last?.text.lowercased().contains("remove") == true {
      return AssistantReply(
        reply: "Removing \(someone.name) takes them off every team and every upcoming set.",
        suggestions: [AssistantSuggestion(
          label: "Remove \(someone.name) from the org", warning: "They're on 2 upcoming sets", danger: true,
          action: .remove(userId: someone.id))])
    }
    return AssistantReply(
      reply: "\(someone.name) plays on \(team.name) and has led before, so they'd make a good MD.",
      suggestions: [
        AssistantSuggestion(label: "Make \(someone.name) an MD", action: .director(userId: someone.id, on: true)),
        AssistantSuggestion(
          label: "Pause \(someone.name) on \(team.name)", warning: "They're on 2 upcoming sets",
          action: .active(userId: someone.id, teamId: team.id, active: false)),
      ])
  }

  @MainActor
  static func run(_ step: AssistantStep, orgId: String, model: AppModel) async throws {
    if on { return }
    try await model.api.run(step, orgId: orgId)
  }
}
