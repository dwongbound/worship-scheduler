import SwiftUI
import TapWorshipKit

/// Admin › Sets: the org's weekly set times, editable (Dylan 2026-12-16), and
/// who's added to their Slack group chats on top of each set's own people
/// (2026-12-13): the org-wide list, then each recurring set's own list, which
/// STACKS on it. Each card shows the org-wide people dimmed so the stacking
/// reads. Chat chips save at once; the set-time form saves on Save.
struct ChatsView: View {
  @Environment(AppModel.self) private var model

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
  @State private var adding: AddTarget?
  @State private var everyChatOpen = false
  @State private var error: String?
  @State private var saved = 0

  enum Phase: Equatable { case loading, loaded, failed(String) }

  /// Which list the Add sheet is adding to.
  enum AddTarget: Identifiable, Equatable {
    case everyChat
    case template(String)
    var id: String {
      switch self {
      case .everyChat: "every"
      case .template(let id): id
      }
    }
  }

  var body: some View {
    Group {
      switch phase {
      case .loading where users.isEmpty:
        ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
      case .failed(let message) where users.isEmpty:
        BrandedEmpty(title: "Couldn't load group chats", systemImage: "wifi.exclamationmark", message: message) {
          Button("Try Again") { Task { await load() } }
            .buttonStyle(.borderedProminent)
        }
      default:
        ScrollView {
          VStack(spacing: 12) {
            everyChatCard
            if templates.isEmpty {
              Text("No weekly set times yet. Tap + to add one.")
                .font(TW.footnote)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 4)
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
        .overlay(alignment: .bottomTrailing) {
          if !model.readOnly {
            Button { editing = .new } label: {
              Image(systemName: "plus")
                .font(TW.title3.weight(.semibold))
                .foregroundStyle(.white)
                .frame(width: 56, height: 56)
                .background(Circle().fill(Color.twAccent))
                .shadow(color: .black.opacity(0.18), radius: 8, y: 3)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("New weekly set time")
            .padding(.trailing, 20)
            .padding(.bottom, 104)
          }
        }
      }
    }
    .adminHeaderInset()
    .background(Color.twPage)
    .task(id: model.adminOrgID) { await load() }
    .sensoryFeedback(.success, trigger: saved)
    .sheet(item: $editing) { target in
      TemplateEditor(
        template: { if case .edit(let t) = target { t } else { nil } }(),
        teams: teams, users: users, perSetChatsLive: perSetChatsLive
      ) { await load() }
    }
    .sheet(isPresented: $everyChatOpen) { everyChatSheet }
    .alert("Couldn't save that", isPresented: Binding(
      get: { error != nil },
      set: { if !$0 { error = nil } }
    ), actions: {
      Button("OK") { error = nil }
    }, message: { Text(error ?? "") })
  }

  // MARK: Cards

  /// One quiet row; who's in every chat is edited on its own screen.
  private var everyChatCard: some View {
    let count = GroupChats.everyChat(users).count
    return Button { everyChatOpen = true } label: {
      HStack(spacing: 12) {
        Image(systemName: "bubble.left.and.bubble.right.fill")
          .font(TW.headline)
          .foregroundStyle(Color.twAccent)
          .frame(width: 52, height: 52)
          .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.twAccentSoft))
        VStack(alignment: .leading, spacing: 4) {
          Text("Every chat").font(TW.headline).foregroundStyle(.primary)
          Text(count == 0 ? "No one yet" : count == 1 ? "1 person" : "\(count) people")
            .font(TW.footnote)
            .foregroundStyle(.secondary)
        }
        Spacer(minLength: 0)
        Image(systemName: "chevron.right")
          .font(TW.footnote.weight(.semibold))
          .foregroundStyle(.tertiary)
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityHint("Shows who is added to every Slack group chat")
    .chatCard()
  }

  /// The people in every chat, with remove and add.
  private var everyChatSheet: some View {
    let people = GroupChats.everyChat(users)
    return NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 12) {
          Text("Added to every Slack group chat, on top of who's on the set.")
            .font(TW.footnote)
            .foregroundStyle(.secondary)
          FlowLayout(spacing: 6) {
            ForEach(people) { person in
              ChatPersonChip(name: person.name, remove: model.readOnly ? nil : { setEveryChat(person, on: false) })
            }
            if !model.readOnly { AddChatChip { adding = .everyChat } }
          }
          if people.isEmpty && model.readOnly {
            Text("No one yet").font(TW.footnote).foregroundStyle(.secondary)
          }
        }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .navigationTitle("Every chat")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) { Button("Done") { everyChatOpen = false } }
      }
      .sheet(item: $adding) { target in
        AddChatPeopleSheet(people: users, excluded: excluded(for: target)) { person in
          add(person, to: target)
        }
      }
    }
    .presentationDetents([.medium, .large])
  }

  private func templateCard(_ template: ApiSetTemplate) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      Button { editing = .edit(template) } label: {
        HStack(spacing: 12) {
          WeekdayTile(dayOfWeek: template.dayOfWeek)
          VStack(alignment: .leading, spacing: 4) {
            Text(template.label).font(TW.headline).foregroundStyle(.primary)
            HStack(spacing: 6) {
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

  // MARK: Saving

  private func excluded(for target: AddTarget) -> Set<String> {
    switch target {
    case .everyChat: Set(GroupChats.everyChat(users).map(\.id))
    case .template(let id): Set(templates.first { $0.id == id }?.chatMemberIds ?? [])
    }
  }

  private func add(_ person: ApiAdminUser, to target: AddTarget) {
    switch target {
    case .everyChat: setEveryChat(person, on: true)
    case .template(let id):
      guard let template = templates.first(where: { $0.id == id }) else { return }
      setOwn(template, ids: GroupChats.adding(person.id, to: template.chatMemberIds ?? []))
    }
  }

  /// Org-wide list: the person's "Include in all group chats".
  private func setEveryChat(_ person: ApiAdminUser, on: Bool) {
    guard let orgId = model.adminOrgID, let index = users.firstIndex(of: person) else { return }
    withAnimation(.smooth) {
      users[index] = ApiAdminUser(
        id: person.id, name: person.name, username: person.username, isMD: person.isMD, isAdmin: person.isAdmin,
        teams: person.teams, signInWith: person.signInWith, alwaysInGroupChats: on, slackConnected: person.slackConnected
      )
    }
    Task {
      do {
        try await model.api.updateMember(person.id, MemberPatch(alwaysInGroupChats: on), orgId: orgId)
        saved += 1
      } catch {
        await failed(error)
      }
    }
  }

  /// One recurring set's own list, replaced whole.
  private func setOwn(_ template: ApiSetTemplate, ids: [String]) {
    guard let orgId = model.adminOrgID, let index = templates.firstIndex(of: template) else { return }
    withAnimation(.smooth) { templates[index] = template.with(chatMemberIds: ids) }
    Task {
      do {
        let stored = try await model.api.setTemplateChatMembers(templateId: template.id, ids: ids, orgId: orgId)
        if let i = templates.firstIndex(where: { $0.id == template.id }) {
          templates[i] = templates[i].with(chatMemberIds: stored)
        }
        saved += 1
      } catch {
        await failed(error)
      }
    }
  }

  /// A refused save: say why, and show what's really stored.
  private func failed(_ failure: Error) async {
    if case APIError.server(status: 404, _) = failure {
      error = "Not on the live site yet."
    } else if let message = model.handle(failure) {
      error = message
    }
    await load()
  }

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
    Text(String(name.prefix(3)).uppercased())
      .font(TW.caption.weight(.bold))
      .foregroundStyle(Color.twAccent)
      .frame(width: 44, height: 44)
      .background(Color.twAccentSoft, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
      .accessibilityHidden(true)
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
    .background(Capsule().fill(Color(.tertiarySystemFill)))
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
            Text(TeamList.initials(person.name))
              .font(TW.caption.weight(.semibold))
              .foregroundStyle(Color.twAccent)
              .frame(width: 30, height: 30)
              .background(Circle().fill(Color.twAccentSoft))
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
