import SwiftUI
import TapWorshipKit

/// Admin › Sets: the org's weekly set times, editable (Dylan 2026-12-16), and
/// who each one's Slack group chats add on top of the set's own people. The
/// org-wide list those stack on ("In every group chat") lives in org settings
/// (Dylan 2026-12-22: "this should be in the admin settings"; EveryChatView).
/// The set-time form saves on Save.
struct ChatsView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.dynamicTypeSize) private var typeSize

  @State private var users: [ApiAdminUser] = []
  @State private var templates: [ApiSetTemplate] = []
  @State private var teams: [ApiOrgTeam] = []
  @State private var editing: EditTarget?

  enum EditTarget: Identifiable {
    case new
    case edit(ApiSetTemplate)
    var id: String {
      switch self {
      case .new: "new"
      case .edit(let t): t.id
      }
    }
  }

  /// The live site doesn't send per-set chat lists until this branch reaches
  /// main: a server that does sends `chatMemberIds` on every row.
  private var perSetChatsLive: Bool { templates.contains { $0.chatMemberIds != nil } }
  @State private var phase: Phase = .loading
  /// The org the content on screen belongs to (OrgSwitchCover).
  @State private var loadedFor: String?
  @State private var error: String?

  enum Phase: Equatable { case loading, loaded, failed(String) }


  var body: some View {
    Group {
      switch phase {
      case .loading where users.isEmpty:
        RotalyLoader(label: "Loading group chats")
      case .failed(let message) where users.isEmpty:
        BrandedEmpty(title: "Couldn't load group chats", systemImage: "wifi.exclamationmark", message: message) {
          Button("Try Again") { Task { await load() } }
            .buttonStyle(.borderedProminent)
        }
      default:
        ScrollView {
          VStack(spacing: 12) {
            if templates.isEmpty {
              BrandedEmpty(
                title: "No weekly times yet",
                systemImage: "calendar.badge.clock",
                message: model.readOnly ? nil : "Tap + to add the first one."
              ) { EmptyView() }
              .padding(.top, 80)
            } else {
              ForEach(templates) { templateCard($0) }
            }
          }
          .padding(.horizontal, 16)
          .padding(.top, 4)
          // Clears the floating tab bar and the + button.
          .padding(.bottom, 170)
        }
        .refreshable { await load() }
        .assistantScreen(.adminSets) { assistantSay() }
        .overlay(alignment: .bottomTrailing) {
          if !model.readOnly {
            Button { editing = .new } label: { PlusDisc() }
            .buttonStyle(.plain)
            .accessibilityLabel("New weekly set time")
            .padding(.trailing, 20)
            .padding(.bottom, 104)
          }
        }
      }
    }
    // A failed load fades in like a loaded one, rather than popping.
    .animation(Motion.phase, value: phase)
    .adminHeaderInset()
    .background(Color.twPage)
    .orgSwitchCover(for: model.adminOrgID, showing: loadedFor, failure: { if case .failed(let m) = phase { m } else { nil } }()) { await load() }
    .task(id: model.adminOrgID) { await HiccupLog.watch("Sets") { await load() } }
    .sheet(item: $editing) { target in
      TemplateEditor(
        template: { if case .edit(let t) = target { t } else { nil } }(),
        teams: teams, users: users, perSetChatsLive: perSetChatsLive
      ) { await load() }
    }
    .alert("Couldn't save that", isPresented: Binding(
      get: { error != nil },
      set: { if !$0 { error = nil } }
    ), actions: {
      Button("OK") { error = nil }
    }, message: { Text(error ?? "") })
  }

  // MARK: Cards

  private func templateCard(_ template: ApiSetTemplate) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      // Not when a tab swipe just landed here (see RequestsView's cards).
      Button { if !model.justSwiped { editing = .edit(template) } } label: {
        HStack(spacing: 12) {
          WeekdayTile(dayOfWeek: template.dayOfWeek)
          VStack(alignment: .leading, spacing: 4) {
            Text(template.label).font(TW.headline).foregroundStyle(.primary)
            // Side by side, until big text would squeeze the team pill.
            let line = typeSize.isAccessibilitySize
              ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
              : AnyLayout(HStackLayout(spacing: 6))
            line {
              Text(GroupChats.timeRange(template))
                .font(TW.footnote)
                .foregroundStyle(.secondary)
              if let team = template.team { TeamPill(text: team.name) }
              let practices = template.practices?.count ?? 0
              if practices > 0 {
                Text("+\(practices)")
                  .font(TW.caption.weight(.semibold))
                  .foregroundStyle(Color.twAccent)
                  .accessibilityLabel("\(practices) practices")
              }
            }
          }
          Spacer(minLength: 0)
          Image(systemName: "chevron.right")
            .font(TW.footnote.weight(.semibold))
            .foregroundStyle(.tertiary)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityHint(model.readOnly ? "Shows its details" : "Edits this weekly set time")
    }
    .chatCard()
  }

  // MARK: Loading

  private func load() async {
    guard let orgId = await model.currentAdminOrgID() else {
      phase = .failed("Couldn't find the orgs you look after.")
      return
    }
    do {
      async let people = model.api.adminUsers(orgId: orgId)
      async let times = model.api.templates(orgId: orgId)
      async let catalog = model.api.teams(orgId: orgId)
      let (freshUsers, freshTemplates, freshTeams) = try await (people, times, catalog)
      // Switched again meanwhile: this answer is for the old org.
      guard !Task.isCancelled, OrgSwitch.accepts(answerFor: orgId, chosen: model.adminOrgID) else { return }
      loadedFor = orgId
      withAnimation(.smooth) {
        users = freshUsers
        templates = freshTemplates
        teams = freshTeams
        phase = .loaded
      }
    } catch {
      if let message = model.handle(error) { phase = .failed(message) }
    }
  }
}

private extension View {
  func chatCard() -> some View {
    frame(maxWidth: .infinity, alignment: .leading)
      .padding(16)
      .background(Color.twCard, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
  }
}

/// "SUN" in the soft teal tile the set cards lead with.
private struct WeekdayTile: View {
  let dayOfWeek: Int

  var body: some View {
    let names = Availability.dayNames
    let name = names.indices.contains(dayOfWeek) ? names[dayOfWeek] : ""
    AccentTile(width: 44, height: 44, relativeTo: .caption) {
      Text(String(name.prefix(3)).uppercased())
        .font(TW.caption.weight(.bold))
        .foregroundStyle(Color.twAccent)
    }
    .tileTypeCap()
  }
}

// MARK: Assistant

extension ChatsView {
  /// What Admin › Sets tells the assistant: the org's weekly set times.
  private func assistantSay() -> AssistantScreen {
    AssistantScreen(
      ready: { phase != .loading },
      about: {
        ["Admin › Sets lists the org's \(templates.count) weekly set times and who each one's group chats add."]
          + templates.prefix(10).map { "Weekly: \($0.label), \(Availability.dayNames[$0.dayOfWeek % 7])." }
      },
      refresh: { await load() }
    )
  }
}

/// A person on a chat list. With `remove`, an x takes them off; `inherited`
/// (from the org-wide list) is dimmed and fixed.
struct ChatPersonChip: View {
  let name: String
  var inherited = false
  var remove: (() -> Void)?

  var body: some View {
    HStack(spacing: 4) {
      Text(name).lineLimit(1)
      if let remove {
        Button(action: remove) {
          Image(systemName: "xmark")
            .font(TW.caption2.weight(.bold))
            .frame(width: 28, height: 32)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Remove \(name)")
      }
    }
    .font(TW.footnote.weight(.medium))
    .padding(.leading, 11)
    .padding(.trailing, remove == nil ? 11 : 2)
    .frame(minHeight: 32)
    .foregroundStyle(inherited ? Color.secondary : Color.primary)
    .background(Capsule().fill(Color.twFill))
    .opacity(inherited ? 0.6 : 1)
    .accessibilityLabel(inherited ? "\(name), from every chat" : name)
  }
}

struct AddChatChip: View {
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      // Not a Label: inside a Form a Label drops its title.
      HStack(spacing: 4) { Image(systemName: "plus"); Text("Add") }
        .font(TW.footnote.weight(.semibold))
        .padding(.horizontal, 12)
        .frame(minHeight: 32)
        .foregroundStyle(Color.twAccent)
        .overlay(Capsule().strokeBorder(Color.twAccent.opacity(0.5), style: StrokeStyle(lineWidth: 1, dash: [4, 3])))
        .contentShape(Capsule())
    }
    .buttonStyle(.plain)
  }
}

/// The org's people, to add one at a time. Already-listed people are hidden;
/// someone without Slack linked is marked, since a chat can't add them yet.
struct AddChatPeopleSheet: View {
  let people: [ApiAdminUser]
  let excluded: Set<String>
  let add: (ApiAdminUser) -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var query = ""

  var body: some View {
    let matches = GroupChats.candidates(people, excluding: excluded, query: query)
      .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    NavigationStack {
      List(matches) { person in
        Button { add(person) } label: {
          HStack(spacing: 10) {
            InitialsAvatar(name: person.name)
            Text(person.name).foregroundStyle(.primary)
            Spacer()
            if person.slackConnected == false { MemberTag("No Slack", tint: .secondary) }
            Image(systemName: "plus.circle.fill").foregroundStyle(Color.twAccent)
          }
          .frame(minHeight: 44)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowBackground(Color.clear)
      }
      .listStyle(.plain)
      .scrollContentBackground(.hidden)
      .overlay {
        if matches.isEmpty {
          Text(query.isEmpty ? "Everyone's already added." : "No one matches.")
            .font(TW.footnote)
            .foregroundStyle(.secondary)
        }
      }
      .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always))
      .navigationTitle("Add people")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarTrailing) {
          Button { dismiss() } label: { Image(systemName: "xmark") }
            .accessibilityLabel("Close")
        }
      }
    }
    .presentationDetents([.medium, .large])
    .presentationBackground(.regularMaterial)
  }
}

#Preview("Chats") {
  ChatsView()
    .environment(AppModel.adminPreview())
}
