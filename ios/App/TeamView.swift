import SwiftUI
import TapWorshipKit

/// The org's people, by team: the web's Team tab for the things an admin
/// does from a phone. Who's on which team, what they play, whether they're
/// scheduled automatically, admin and MD, and removing someone from the org.
/// Every change saves as it's made, like the web.
struct TeamView: View {
  @Environment(AppModel.self) private var model

  @State private var users: [ApiAdminUser] = []
  @State private var teams: [ApiOrgTeam] = []
  @State private var phase: Phase = .loading
  @State private var query = ""
  /// The team chip picked; nil = All.
  @State private var teamFilter: String?

  enum Phase: Equatable { case loading, loaded, failed(String) }

  /// Layout A (Dylan 2026-12-12): one card, each person once; a team chip
  /// narrows it to that team.
  private var matches: [ApiAdminUser] {
    // Searching looks through EVERYONE in the org, whichever chip was on;
    // closing the search goes back to that chip.
    TeamList.members(TeamList.filter(users, query: query), teamID: model.teamSearchOpen ? nil : teamFilter)
  }

  @State private var inviting = false
  /// The org the list on screen belongs to (OrgSwitchCover).
  @State private var loadedFor: String?

  var body: some View {
    NavigationStack {
      content
        .animation(.smooth(duration: 0.3), value: phase)
        .navigationTitle("Team")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .navigationBar)
        .navigationDestination(for: String.self) { id in
          MemberDetailView(
            userID: id,
            users: $users,
            teams: teams
          )
          .pausesTabSwipe()
        }
        // The bar is hidden at the root (Admin's switch sits above both
        // halves), so the search box lives at the top of the page instead.
        .safeAreaInset(edge: .top, spacing: 0) {
          if phase == .loaded && !users.isEmpty {
            Group {
              if model.teamSearchOpen {
                TeamSearchField(query: $query) {
                  withAnimation(.smooth(duration: 0.25)) {
                    query = ""
                    model.teamSearchOpen = false
                  }
                }
                .transition(.opacity)
              } else {
                // Search leads the chips and scrolls with them (Dylan
                // 2026-12-22: "the search circle doesnt line up, it should
                // also scroll and not be cut off").
                TeamFilterChips(teams: teams, total: users.count, selection: $teamFilter) {
                  withAnimation(.smooth(duration: 0.25)) { model.teamSearchOpen = true }
                }
                .transition(.opacity)
              }
            }
            .frame(minHeight: 52)
            // A sideways drag on this row scrolls the chips (or does
            // nothing), never Admin's sections or the tabs, whichever end
            // the chips are at.
            .ownsSideSwipe(.both)
            // Opaque enough that rows passing under it don't read through.
            .background { Color.twPage.opacity(0.92).background(.ultraThinMaterial) }
          }
        }
        .refreshable { await load() }
        .orgSwitchCover(for: model.adminOrgID, showing: loadedFor, failure: { if case .failed(let m) = phase { m } else { nil } }()) { await load() }
        .task(id: model.adminOrgID) { await HiccupLog.watch("Team") { await load() } }
        .overlay(alignment: .bottomTrailing) {
          if phase == .loaded && !model.readOnly {
            Button { inviting = true } label: { PlusDisc(rotated: false) }
              .buttonStyle(.plain)
              .accessibilityLabel("Invite")
              .padding(.trailing, 20)
              .padding(.bottom, 104)
          }
        }
        .sheet(isPresented: $inviting) { InviteSheet() }
    }
  }

  @ViewBuilder private var content: some View {
    // Searched once per change, not once per use below.
    let rows = matches
    switch phase {
    case .loading where users.isEmpty:
      List { Group {
        Section("Band") {
          ForEach(AdminPreviewData.users) { MemberRow(user: $0, teamID: "t1") }
        }
      }
.listRowBackground(Color.twCard)
}
      .skeleton("Loading your team")
    case .failed(let message) where users.isEmpty:
      BrandedEmpty(title: "Couldn't load the team", systemImage: "wifi.exclamationmark", message: message) {
        Button("Try Again") { Task { await load() } }
          .buttonStyle(.borderedProminent)
      }
    default:
      if users.isEmpty {
        BrandedEmpty(title: "No one here yet", systemImage: "person.3", message: "People join with your org key, then show up here.")
      } else if rows.isEmpty {
        ContentUnavailableView.search(text: query)
      } else {
        List { Group {
          Section {
            ForEach(rows) { user in
              NavigationLink(value: user.id) {
                MemberRow(user: user, teamID: teamFilter)
              }
              .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
              .alignmentGuide(.listRowSeparatorLeading) { _ in 0 }
            }
          }
        }
.listRowBackground(Color.twCard)
}
        .listStyle(.insetGrouped)
        .twList()
        .environment(\.defaultMinListRowHeight, 44)
        // A new chip is a new list from the top: diffing one roster into
        // another left the card squared off with a stray line (Dylan 2026-12-14).
        .id(teamFilter)
        .animation(.smooth, value: query)
        // The chips sit right above the card, not a section's gap away.
        .contentMargins(.top, 4, for: .scrollContent)
        // No more tucking the Admin header on scroll (Dylan 2026-12-22): the
        // header and the list's top moved in two animations that didn't
        // always agree, leaving an empty band above the chips, and could
        // throw the list back to the top. The chips stay pinned under the switch.
      }
    }
  }

  private func load() async {
    guard let orgId = await model.currentAdminOrgID() else {
      phase = .failed("Couldn't find the orgs you look after.")
      return
    }
    do {
      async let people = model.api.adminUsers(orgId: orgId)
      async let catalog = model.api.teams(orgId: orgId)
      let (freshUsers, freshTeams) = try await (people, catalog)
      // Switched again meanwhile: this answer is for the old org.
      guard !Task.isCancelled, OrgSwitch.accepts(answerFor: orgId, chosen: model.adminOrgID) else { return }
      loadedFor = orgId
      withAnimation(.smooth) {
        users = freshUsers.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
        teams = freshTeams
      }
      model.adminPeopleCount = freshUsers.count
      // A chip for a team this org doesn't have (after switching org) resets.
      if let teamFilter, !freshTeams.contains(where: { $0.id == teamFilter }) { self.teamFilter = nil }
      withAnimation(.easeInOut(duration: 0.35)) { phase = .loaded }
    } catch {
      if let message = model.handle(error) { phase = .failed(message) }
    }
  }
}

/// One person on one line: initials, name, an amber shield for admins, then
/// MD and the roles they play (on the chosen team, or every team with "All"),
/// folding into "+2" when they don't fit. Two lines at the largest text sizes.
struct MemberRow: View {
  @Environment(\.dynamicTypeSize) private var typeSize
  let user: ApiAdminUser
  /// The team chip picked; nil = All.
  let teamID: String?

  private var roles: [RoleKey] { TeamList.roles(of: user, teamID: teamID) }
  private var inactive: Bool {
    teamID.flatMap { id in user.teams.first { $0.id == id } }?.active == false
  }
  private var tags: [(text: String, tint: Color)] {
    (user.isMD ? [("MD", Color.twAccent)] : [])
      + roles.map { (RoleLabels.label(for: $0), Color.secondary) }
  }

  var body: some View {
    HStack(spacing: 10) {
      Text(TeamList.initials(user.name))
        .font(TW.caption.weight(.semibold))
        .foregroundStyle(Color.twAccent)
        .frame(width: 30, height: 30)
        .background(Circle().fill(Color.twAccentSoft))
        .accessibilityHidden(true)
      if typeSize.isAccessibilitySize {
        VStack(alignment: .leading, spacing: 4) {
          nameLine
          if tags.isEmpty { emptyNote } else {
            FlowLayout(spacing: 4) { ForEach(tags, id: \.text) { MemberTag($0.text, tint: $0.tint) } }
          }
        }
      } else {
        HStack(spacing: 6) {
          nameLine.layoutPriority(1)
          if tags.isEmpty { emptyNote.lineLimit(1) } else { FoldingTags(tags: tags) }
          Spacer(minLength: 0)
        }
      }
    }
    .accessibilityElement(children: .combine)
  }

  private var nameLine: some View {
    HStack(spacing: 5) {
      Text(user.name).font(TW.body.weight(.medium)).lineLimit(1)
      if user.isAdmin {
        Image(systemName: "shield.lefthalf.filled")
          .font(TW.caption)
          .foregroundStyle(Color.twAdmin)
          .accessibilityLabel("Admin")
      }
      if inactive { MemberTag("Inactive", tint: .gray) }
    }
  }

  private var emptyNote: some View {
    Text(user.isOnNoTeam ? "On no team" : "No roles yet")
      .font(TW.footnote)
      .foregroundStyle(.secondary)
  }
}

/// As many tags as fit on the rest of the line, then "+N" for the others.
///
/// A Layout, not a ViewThatFits over every "first n tags, then +N" row
/// (2026-12-25): ViewThatFits built all k+1 candidate rows each time a row
/// was sized, about half the cost of sizing a Team row as search results
/// came and went. Here each tag and each possible "+N" exists once; the ones
/// not used are laid out at zero size. Folds at the same widths
/// (`TeamList.tagsShown`).
private struct FoldingTags: View {
  let tags: [(text: String, tint: Color)]

  var body: some View {
    FoldingTagsLayout(count: tags.count) {
      ForEach(tags.indices, id: \.self) { MemberTag(tags[$0].text, tint: tags[$0].tint).collapsible() }
      ForEach(1..<(tags.count + 1), id: \.self) { MemberTag("+\($0)", tint: .secondary).collapsible() }
    }
    // Every role, read once: the hidden tags and spare "+N"s are still in the
    // view tree, so VoiceOver gets the whole list rather than a "+2".
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(tags.map(\.text).joined(separator: ", "))
  }
}

/// Subviews: `count` tags, then "+1" … "+count". Shows the tags that fit and
/// the one "+N" for the rest, side by side 4pt apart, centred vertically
/// (the HStack it replaced); everything else gets zero size.
private struct FoldingTagsLayout: Layout {
  let count: Int
  private let spacing: CGFloat = 4

  /// The subviews on show at this width, left to right.
  private func shown(_ width: CGFloat?, _ sizes: [CGSize]) -> [Int] {
    let n = TeamList.tagsShown(
      tagWidths: sizes.prefix(count).map { Double($0.width) },
      plusWidths: sizes.dropFirst(count).map { Double($0.width) },
      spacing: Double(spacing), available: width.map(Double.init)
    )
    return Array(0..<n) + (n < count ? [count + (count - n) - 1] : [])
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let sizes = subviews.map { $0.sizeThatFits(.unspecified) }
    let on = shown(proposal.width, sizes)
    let width = on.reduce(0) { $0 + sizes[$1].width } + spacing * CGFloat(max(on.count - 1, 0))
    return CGSize(width: width, height: on.map { sizes[$0].height }.max() ?? 0)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    let sizes = subviews.map { $0.sizeThatFits(.unspecified) }
    let on = shown(proposal.width, sizes)
    var x = bounds.minX
    for index in subviews.indices {
      if on.contains(index) { continue }
      subviews[index].place(at: bounds.origin, proposal: .zero)
    }
    for index in on {
      subviews[index].place(at: CGPoint(x: x, y: bounds.midY), anchor: .leading, proposal: ProposedViewSize(sizes[index]))
      x += sizes[index].width + spacing
    }
  }
}

private extension View {
  /// Its own natural size when measured or shown; nothing at all when laid
  /// out at zero, which is how FoldingTagsLayout hides what it doesn't use.
  func collapsible() -> some View {
    fixedSize()
      .frame(minWidth: 0, maxWidth: .infinity, minHeight: 0, maxHeight: .infinity)
      .clipped()
  }
}

/// All, then one chip per team: picks whose roster the list shows.
private struct TeamFilterChips: View {
  @Environment(AppModel.self) private var model
  let teams: [ApiOrgTeam]
  /// Everyone in the org: the "All" chip carries the count.
  let total: Int
  @Binding var selection: String?
  /// Opens search across everyone. The circle is the row's first item.
  let onSearch: () -> Void
  /// A chip is 34pt until its text outgrows that; the circle follows the
  /// same rule so the two stay level at every text size.
  @ScaledMetric(relativeTo: .subheadline) private var textLine: CGFloat = 20
  private var circle: CGFloat { max(34, textLine) }

  var body: some View {
    // Edge to edge: chips slide off at the screen's edge, and the circle
    // starts on the page's 16pt margin, centred on the chips.
    ScrollViewReader { proxy in
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 0) {
          // The row's very start, margin included: scrolling here shows the
          // circle on the 16pt margin, not flush with the screen's edge.
          Color.clear.frame(width: 0, height: 0).id(Self.start)
          HStack(alignment: .center, spacing: 8) {
            searchButton
            chip("All \(total)", id: nil)
            ForEach(teams) { chip($0.name, id: $0.id) }
          }
          .padding(.horizontal, 16)
        }
        .padding(.vertical, 4)
      }
      // Back at the start whenever the row reappears (search closed, or
      // Team shown again), so search is always where it's expected.
      .onAppear { proxy.scrollTo(Self.start, anchor: .leading) }
      .onChange(of: model.adminSection) { _, now in
        if now == .team { proxy.scrollTo(Self.start, anchor: .leading) }
      }
    }
    .sensoryFeedback(.selection, trigger: selection)
  }

  private static let start = "search"

  private var searchButton: some View {
    Button(action: onSearch) {
      Image(systemName: "magnifyingglass")
        .font(TW.subheadline.weight(.semibold))
        .frame(width: circle, height: circle)
        .background(Circle().fill(Color.twFill))
        // A 44pt touch area that doesn't widen the gap to the chips.
        .frame(width: max(44, circle), height: max(44, circle))
        .contentShape(Rectangle())
        .padding(.horizontal, -max(0, (44 - circle) / 2))
    }
    .buttonStyle(.plain)
    .foregroundStyle(Color.primary)
    .accessibilityLabel("Search everyone")
  }

  private func chip(_ title: String, id: String?) -> some View {
    let on = selection == id
    return Button {
      withAnimation(.smooth(duration: 0.2)) { selection = id }
    } label: {
      Text(title)
        .font(TW.subheadline.weight(on ? .semibold : .regular))
        .lineLimit(1)
        .padding(.horizontal, 14)
        .frame(minHeight: 34)
        .foregroundStyle(on ? Color.white : Color.primary)
        .background(Capsule().fill(on ? Color.twAccent : Color.twFill))
        .contentShape(Capsule())
        .frame(minHeight: 44)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(on ? .isSelected : [])
  }
}

struct MemberTag: View {
  let text: String
  let tint: Color

  init(_ text: String, tint: Color) {
    self.text = text
    self.tint = tint
  }

  var body: some View {
    Text(text)
      .font(TW.caption2.weight(.semibold))
      .padding(.horizontal, 6)
      .padding(.vertical, 2)
      .foregroundStyle(tint)
      .background(tint.opacity(0.15), in: Capsule())
  }
}

/// One person, every switch an admin has. Each change is sent at once and
/// shown at once; a refusal puts the switch back and says why.
struct MemberDetailView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss

  let userID: String
  @Binding var users: [ApiAdminUser]
  let teams: [ApiOrgTeam]

  @State private var saving = false
  @State private var error: String?
  @State private var confirmRemove = false
  @State private var saved = 0
  @State private var renaming = false
  @State private var newName = ""

  private var user: ApiAdminUser? { users.first { $0.id == userID } }
  private var isMe: Bool { userID == model.session?.user.id }

  var body: some View {
    if let user {
      Form { Group {
        Section {
          // The name everyone sees, with its own Edit: it's the display
          // name being changed, not how they sign in.
          LabeledContent {
            HStack(spacing: 10) {
              Text(user.name)
              if !model.readOnly {
                Button("Edit") {
                  newName = user.name
                  renaming = true
                }
                .buttonStyle(.borderless)
                .accessibilityLabel("Edit display name")
              }
            }
          } label: {
            Text("Display name")
          }
          SignInMethod(user: user, compact: false)
          // Admin access is granted on the web; MD is a role per team
          // (Dylan 2026-12-14), so neither has a switch here.
          if user.isAdmin {
            HStack(spacing: 6) {
              Text("Access")
              Spacer()
              Group {
                Image(systemName: "shield.lefthalf.filled")
                Text("Admin")
              }
              .foregroundStyle(Color.twAdmin)
            }
            .accessibilityElement(children: .combine)
          }
        } header: {
          Text("Account")
        } footer: {
          if model.readOnly {
            Text("Read-only preview: make changes on tapworship.com.")
          }
        }

        ForEach(teams) { team in
          teamSection(team, user: user)
        }

        if !model.readOnly {
        Section {
          Button("Remove from Org", role: .destructive) { confirmRemove = true }
            .disabled(isMe)
        } footer: {
          Text(isMe ? "Ask another admin to remove you." : "Their account stays.")
        }
        }
      }
.listRowBackground(Color.twCard)
}.twList()
      .listSectionSpacing(.compact)
      // Read-only switches off each control, never the Form itself: a
      // disabled Form doesn't scroll either (Dylan 2026-12-11: "can't scroll
      // down" on a person).
      .navigationTitle(user.name)
      .navigationBarTitleDisplayMode(.inline)
      // A solid bar: the translucent one let the rows show through under
      // the name as they scrolled.
      .toolbarBackground(Color.twPage, for: .navigationBar)
      .toolbarBackground(.visible, for: .navigationBar)
      .modifier(HardTopEdge())
      .toolbar {
        ToolbarItem(placement: .topBarTrailing) {
          if saving { ProgressView().accessibilityLabel("Saving") }
        }
      }
      .sensoryFeedback(.success, trigger: saved)
      .alert("Change display name", isPresented: $renaming) {
        TextField("Display name", text: $newName)
          .textContentType(.name)
        Button("Save") { Task { await rename() } }
          .disabled(ProfileRules.cleanName(newName) == nil)
        Button("Close", role: .cancel) {}
      } message: {
        Text("Doesn't change how they sign in.")
      }
      .confirmationDialog("Remove \(user.name) from this org?", isPresented: $confirmRemove, titleVisibility: .visible) {
        Button("Remove from Org", role: .destructive) { Task { await remove(user) } }
        Button("Close", role: .cancel) {}
      } message: {
        Text("They come off every team and upcoming set here. They can rejoin with the org key.")
      }
      .alert("Couldn't save that", isPresented: Binding(
        get: { error != nil },
        set: { if !$0 { error = nil } }
      ), actions: {
        Button("OK") { error = nil }
      }, message: { Text(error ?? "") })
    } else {
      BrandedEmpty(title: "Not in this org", systemImage: "person.crop.circle.badge.questionmark", message: "They may have been removed.")
    }
  }

  @ViewBuilder private func teamSection(_ team: ApiOrgTeam, user: ApiAdminUser) -> some View {
    let membership = user.teams.first { $0.id == team.id }
    Section {
      Toggle("On this team", isOn: Binding(
        get: { membership != nil },
        set: { on in setTeam(team, on: on, user: user) }
      ))
      .disabled(model.readOnly)
      if let membership {
        Toggle("Scheduled automatically", isOn: Binding(
          get: { membership.active },
          set: { on in
            save(MemberPatch(teamActive: [.init(teamId: team.id, active: on)])) {
              $0.with(team: team.id) { $0.with(active: on) }
            }
          }
        ))
        .disabled(model.readOnly)
        // Every role as a chip in one wrapping row: tap to give or take it.
        FlowLayout(spacing: 6) {
          ForEach(team.roles, id: \.key) { role in
            let plays = membership.roles.contains(role.key)
            ToggleChip(title: role.label, isOn: plays) {
              let roles = plays
                ? membership.roles.filter { $0 != role.key }
                : team.roles.map(\.key).filter { membership.roles.contains($0) || $0 == role.key }
              save(MemberPatch(teamRoles: [.init(teamId: team.id, roles: roles)])) {
                $0.with(team: team.id) { $0.with(roles: roles) }
              }
            }
          }
        }
        .padding(.vertical, 4)
        .disabled(model.readOnly)
      }
    } header: {
      Text(team.name)
    } footer: {
      if membership?.active == false {
        Text("Paused: not auto-scheduled or asked for availability.")
      }
    }
    .animation(.smooth, value: membership != nil)
  }

  private func setTeam(_ team: ApiOrgTeam, on: Bool, user: ApiAdminUser) {
    var ids = user.teams.map(\.id)
    if on { ids.append(team.id) } else { ids.removeAll { $0 == team.id } }
    save(MemberPatch(teamIds: ids)) { current in
      var teamsNow = current.teams.filter { $0.id != team.id }
      if on { teamsNow.append(ApiMemberTeam(id: team.id, name: team.name, roles: [], active: true)) }
      return current.with(teams: teamsNow)
    }
  }

  /// Shows the change at once, sends it, and puts it back if refused.
  private func save(_ patch: MemberPatch, _ change: @escaping (ApiAdminUser) -> ApiAdminUser) {
    guard let orgId = model.adminOrgID, let index = users.firstIndex(where: { $0.id == userID }) else { return }
    let before = users[index]
    withAnimation(.smooth) { users[index] = change(before) }
    saving = true
    Task {
      defer { saving = false }
      do {
        try await model.api.updateMember(userID, patch, orgId: orgId)
        saved += 1
      } catch {
        if let i = users.firstIndex(where: { $0.id == userID }) {
          withAnimation(.smooth) { users[i] = before }
        }
        self.error = model.handle(error)
      }
    }
  }

  private func rename() async {
    guard let orgId = model.adminOrgID, let name = ProfileRules.cleanName(newName),
          let index = users.firstIndex(where: { $0.id == userID }), users[index].name != name
    else { return }
    saving = true
    defer { saving = false }
    do {
      try await model.api.renameMember(userID, name: name, orgId: orgId)
      users[index] = users[index].with(name: name)
      if isMe { model.renameSession(to: name) }
      saved += 1
    } catch {
      self.error = model.handle(error)
    }
  }

  private func remove(_ user: ApiAdminUser) async {
    guard let orgId = model.adminOrgID else { return }
    saving = true
    defer { saving = false }
    do {
      try await model.api.removeMember(user.id, orgId: orgId)
      dismiss()
      withAnimation(.smooth) { users.removeAll { $0.id == user.id } }
    } catch {
      self.error = model.handle(error)
    }
  }
}

private extension ApiAdminUser {
  func with(team id: String, _ change: (ApiMemberTeam) -> ApiMemberTeam) -> ApiAdminUser {
    with(teams: teams.map { $0.id == id ? change($0) : $0 })
  }
}

private extension ApiMemberTeam {
  func with(roles: [RoleKey]? = nil, active: Bool? = nil) -> ApiMemberTeam {
    ApiMemberTeam(id: id, name: name, roles: roles ?? self.roles, active: active ?? self.active)
  }
}

#Preview("Team") {
  TeamView()
    .environment(AppModel.adminPreview())
}

#Preview("Team · dark, largest text") {
  TeamView()
    .environment(AppModel.adminPreview())
    .preferredColorScheme(.dark)
    .dynamicTypeSize(.accessibility5)
}

#Preview("Team · error") {
  TeamView()
    .environment(AppModel.adminPreview(failWith: APIError.server(status: 403, message: "Forbidden")))
}

/// Holds the list a member screen edits, as TeamView does.
private struct MemberPreview: View {
  @State var users = AdminPreviewData.users
  let id: String

  var body: some View {
    NavigationStack {
      MemberDetailView(userID: id, users: $users, teams: AdminPreviewData.teams)
    }
  }
}

#Preview("Member") {
  MemberPreview(id: "u2")
    .environment(AppModel.adminPreview())
}

#Preview("Member · paused, largest text") {
  MemberPreview(id: "u1")
    .environment(AppModel.adminPreview())
    .dynamicTypeSize(.accessibility5)
}

/// Search box for the Team list: the system's look, without needing a bar.
private struct TeamSearchField: View {
  @Binding var query: String
  let close: () -> Void
  @FocusState private var focused: Bool

  var body: some View {
    HStack(spacing: 8) {
      HStack(spacing: 6) {
        Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
        TextField("Search", text: $query)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled()
          .submitLabel(.search)
          .focused($focused)
      }
      .padding(.horizontal, 12)
      .frame(minHeight: 40)
      .background(Capsule().fill(Color.twFill))
      Button(action: close) {
        Image(systemName: "xmark")
          .font(TW.subheadline.weight(.semibold))
          .frame(width: 44, height: 44)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Close search")
    }
    .padding(.leading, 16)
    .padding(.trailing, 8)
    .padding(.vertical, 4)
    .onAppear { focused = true }
  }
}

/// How a person signs in: their username, or "Signed in with Google / Apple"
/// with that company's logo (a Google or Apple account has no username of its
/// own; the one on file is just their email).
struct SignInMethod: View {
  let user: ApiAdminUser
  let compact: Bool

  var body: some View {
    switch user.signInWith {
    case "google":
      label("Signed in with Google") {
        Image("GoogleG").resizable().scaledToFit()
      }
    case "apple":
      label("Signed in with Apple") {
        Image(systemName: "apple.logo").resizable().scaledToFit()
      }
    default:
      if compact {
        Text("@\(user.username)").font(TW.subheadline).foregroundStyle(.secondary)
      } else {
        LabeledContent("Username", value: user.username)
      }
    }
  }

  private func label<Icon: View>(_ text: String, @ViewBuilder icon: () -> Icon) -> some View {
    HStack(spacing: 8) {
      icon().frame(width: compact ? 13 : 18, height: compact ? 13 : 18)
      Text(text)
        .font(compact ? TW.subheadline : TW.body)
        .foregroundStyle(compact ? .secondary : .primary)
    }
    .accessibilityElement(children: .combine)
  }
}

/// iOS 26's soft scroll edge blurs rows into the bar; a hard edge doesn't.
private struct HardTopEdge: ViewModifier {
  func body(content: Content) -> some View {
    if #available(iOS 26.0, *) {
      content.scrollEdgeEffectStyle(.hard, for: .top)
    } else {
      content
    }
  }
}
