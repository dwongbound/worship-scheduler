import SwiftUI
import TapWorshipKit

/// The sets I'm on, soonest first — the phone's version of the web's My Schedule.
/// Sets that still need my answer get their own section on top, which is the
/// web's "Unconfirmed first" sort made the default: on a phone, that's the
/// reason to open the app. Above those sit the things other people are
/// waiting on me for: a trade someone proposed, and open cover requests in a
/// role I play.
struct MySetsView: View {
  @Environment(AppModel.self) private var model

  @State private var groups: [MySets.SetGroup] = []
  @State private var phase: Phase = .loading
  @State private var actionError: String?
  @State private var coverFor: ApiMyAssignment?
  @State private var covers: [ApiOpenCover] = []
  @State private var proposals: [ApiSwapProposal] = []
  @State private var swapFor: ApiMyAssignment?
  @State private var takeCover: ApiOpenCover?
  @State private var declineCover: ApiOpenCover?
  @State private var declineNote = ""
  /// The cover or proposal a request is out for.
  @State private var busyID: String?
  @State private var done = 0

  enum Phase: Equatable { case loading, loaded, failed(String) }

  /// Narrowed to the org picked in the chip row (All = every org).
  private var shown: [MySets.SetGroup] {
    groups.filter { OrgFilter.shows(orgId: $0.set.org?.id, selected: model.viewOrgID) }
  }
  private var shownCovers: [ApiOpenCover] {
    covers.filter { OrgFilter.shows(orgId: $0.set.org?.id, selected: model.viewOrgID) }
  }
  private var needsAnswer: [MySets.SetGroup] { shown.filter(\.needsAttention) }
  private var upcoming: [MySets.SetGroup] { shown.filter { !$0.needsAttention } }

  /// The set pages pushed over the list, so the assistant can open one.
  @State private var path: [MySets.SetGroup] = []

  var body: some View {
    NavigationStack(path: $path) {
      content
        .animation(.smooth(duration: 0.3), value: phase)
        .pageHeader("My Schedule") { EmptyView() }
        // All / one org (OrgMenu.swift); nothing when I'm in one org.
        .toolbar { OrgMenuToolbarItem() }
        .navigationDestination(for: MySets.SetGroup.self) { group in
          SetSeatsView(
            groupID: group.id, groups: groups, act: act,
            requestCover: { coverFor = $0 },
            proposeSwap: { swapFor = $0 },
            withdrawSwap: withdraw
          )
          .pausesTabSwipe()
          .assistantSet { assistantSet(group.id) }
        }
        .refreshable { await load() }
        .assistantScreen(.mySchedule) { assistantSay() }
        .task { if phase == .loading { await load() } }
        .sheet(item: $coverFor) { seat in Group {
          RequestCoverSheet(seat: seat) { reason in
            await act(seat, .requestSwap, reason: reason)
          }
        }.backdropFocus() }
        .sheet(item: $swapFor) { seat in Group {
          SwapPickerSheet(seat: seat) { await load() }
        }.backdropFocus() }
        .confirmationDialog(
          "Take this set?",
          isPresented: Binding(get: { takeCover != nil }, set: { if !$0 { takeCover = nil } }),
          titleVisibility: .visible,
          presenting: takeCover
        ) { cover in
          Button("Take it") { Task { await take(cover) } }
          Button("Close", role: .cancel) {}
        } message: { cover in
          Text("You'll play \(RoleLabels.label(for: cover.role)) for \(cover.user.name) on \(cover.set.startsAt.formatted(.dateTime.weekday(.wide).month().day())). An admin approves it.")
        }
        .alert(
          "Not me",
          isPresented: Binding(get: { declineCover != nil }, set: { if !$0 { declineCover = nil } }),
          presenting: declineCover
        ) { cover in
          TextField("Note (optional)", text: $declineNote)
          Button("Send") { Task { await decline(cover) } }
          Button("Close", role: .cancel) {}
        } message: { cover in
          Text("\(cover.user.name) is told. It stays open for others.")
        }
        .sensoryFeedback(.success, trigger: done)
        .alert("Couldn't save that", isPresented: Binding(
          get: { actionError != nil },
          set: { if !$0 { actionError = nil } }
        ), actions: {
          Button("OK") { actionError = nil }
        }, message: { Text(actionError ?? "") })
    }
  }

  @ViewBuilder private var content: some View {
    switch phase {
    case .loading where groups.isEmpty:
      List { Group { ForEach(PreviewData.groups) { SetRow(group: $0) } }
.listRowBackground(Color.twCard)
}
        .skeleton("Loading your sets")
    case .failed(let message) where groups.isEmpty:
      BrandedEmpty(title: "Couldn't load your sets", systemImage: "wifi.exclamationmark", message: message) {
        Button("Try Again") { Task { await load() } }
          .buttonStyle(.borderedProminent)
      }
    default:
      if groups.isEmpty && covers.isEmpty && proposals.isEmpty {
        BrandedEmpty(title: "No upcoming sets", systemImage: "calendar", message: model.session?.user.hasNoOrg == true
               ? "You're not in an org yet. Join one with its key in Account."
               : "When you're scheduled on a set, it shows up here.")
      } else {
        list.loadedContent()
      }
    }
  }

  private var list: some View {
    List { Group {
      if !proposals.isEmpty {
        Section {
          ForEach(proposals) { proposal in
            SwapProposalRow(proposal: proposal, busy: busyID == proposal.id) { answer in
              Task { await respond(proposal, answer) }
            }
            .disabled(busyID != nil || model.readOnly)
          }
        } header: {
          Text("Swap requests")
        } footer: {
          Text("An admin approves after you accept.")
        }
      }
      if !shownCovers.isEmpty {
        Section {
          ForEach(shownCovers) { cover in
            OpenCoverRow(
              cover: cover,
              busy: busyID == cover.id,
              take: { takeCover = cover },
              decline: {
                declineNote = ""
                declineCover = cover
              }
            )
            .disabled(busyID != nil || model.readOnly)
          }
        } header: {
          Text("Cover needed")
        } footer: {
          EmptyView()
        }
      }
      if !needsAnswer.isEmpty {
        Section {
          ForEach(needsAnswer) { group in
            NavigationLink(value: group) { SetRow(group: group) }
              .swipeActions(edge: .leading) {
                if !model.readOnly {
                  Button("Confirm") { Task { await confirmAll(group) } }
                    .tint(.green)
                }
              }
              .ownsSideSwipe(.leading, enabled: !model.readOnly)
          }
          // The web's "Confirm all": one tap for every pending seat, offered
          // once there's more than one to answer.
          if pendingCount > 1 && !model.readOnly {
            Button {
              Task { await confirmEverything() }
            } label: {
              HStack {
                Label("Confirm all \(pendingCount)", systemImage: "checkmark.circle")
                Spacer()
                if busyID == "confirm-all" { ProgressView() }
              }
            }
            .disabled(busyID != nil)
          }
        } header: {
          Text("Needs your answer")
        } footer: {
          if model.readOnly { Text("Read-only preview: confirm on tapworship.com.") }
        }
      }
      if !upcoming.isEmpty {
        Section("Upcoming") {
          ForEach(upcoming) { group in
            NavigationLink(value: group) { SetRow(group: group) }
          }
        }
      }
    }
.listRowBackground(Color.twCard)
}
    .listStyle(.insetGrouped)
    .twList()
  }

  private func load() async {
    let api = model.api
    do {
      async let mine = api.myAssignments()
      async let open = api.openCovers()
      async let asks = api.incomingSwaps()
      let assignments = try await mine
      // The two lists on top are extras: one of them failing shouldn't cost
      // the sets themselves, so each keeps what it had.
      let freshCovers = (try? await open) ?? covers
      let freshAsks = (try? await asks) ?? proposals
      withAnimation(.smooth) {
        groups = MySets.grouped(assignments)
        covers = freshCovers
        proposals = freshAsks
      }
      withAnimation(.easeInOut(duration: 0.35)) { phase = .loaded }
    } catch {
      if let message = model.handle(error) { phase = .failed(message) }
    }
  }

  /// Every seat of mine still waiting on a yes.
  private var pendingCount: Int {
    groups.reduce(0) { $0 + $1.seats.filter { $0.status == .pending }.count }
  }

  private func confirmEverything() async {
    await send("confirm-all") { _ = try await model.api.confirmAll() }
  }

  private func confirmAll(_ group: MySets.SetGroup) async {
    for seat in group.seats where seat.status == .pending {
      await act(seat, .confirm, reason: nil)
    }
  }

  private func take(_ cover: ApiOpenCover) async {
    await send(cover.id) { try await model.api.takeCover(cover.id) }
  }

  private func decline(_ cover: ApiOpenCover) async {
    let note = Swaps.cleanNote(declineNote)
    await send(cover.id) { try await model.api.declineCover(cover.id, note: note) }
  }

  private func respond(_ proposal: ApiSwapProposal, _ answer: SwapAnswer) async {
    await send(proposal.id) { try await model.api.answerSwap(proposal.id, answer) }
  }

  private func withdraw(_ seat: ApiMyAssignment) async {
    guard let id = seat.pendingSwap?.proposalId else { return }
    await send(id) { try await model.api.withdrawSwap(id) }
  }

  /// One request about a cover or a trade, then the server's version of
  /// everything: any of these can move a seat on or off my list.
  private func send(_ id: String, _ action: () async throws -> Void) async {
    busyID = id
    do {
      try await action()
      done += 1
    } catch {
      actionError = model.handle(error)
    }
    await load()
    busyID = nil
  }

  /// Acts, then reloads from the server rather than guessing the new state:
  /// a cover request can land on PENDING_APPROVAL or a swap, and the server
  /// is the one that knows which.
  private func act(_ seat: ApiMyAssignment, _ action: AssignmentAction, reason: String?) async {
    do {
      try await model.api.act(on: seat.id, action, reason: reason)
    } catch {
      actionError = model.handle(error)
    }
    await load()
  }
}

// MARK: Assistant

extension MySetsView {
  /// What My Schedule tells the assistant: my sets (with their ids, so it can
  /// open one here), open covers and swaps waiting on me.
  private func assistantSay() -> AssistantScreen {
    AssistantScreen(
      ready: { phase != .loading },
      about: {
        let seats = shown.reduce(0) { $0 + $1.seats.count }
        return [
          "My Schedule lists the person's own upcoming sets (\(seats) seats), open covers and swap requests.",
          "\(needsAnswer.count) sets need an answer; \(shownCovers.count) covers are open; \(proposals.count) swap requests wait.",
        ] + shown.prefix(8).map { "Set: \($0.set.label ?? "Set"), \(AssistantWords.day($0.set.startsAt)) [set:\($0.set.id)]." }
      },
      moves: [
        "open-set": { action in
          guard case .openSet(let id) = action, let group = shown.first(where: { $0.id == id }) else {
            throw AssistantMoveError(message: "That set isn't listed here.")
          }
          path = [group]
          return "Opened \(group.set.label ?? "the set")"
        },
      ],
      refresh: { await load() }
    )
  }

  /// My seats on one set, pushed over the list.
  private func assistantSet(_ id: String) -> AssistantScreen {
    AssistantScreen(
      about: {
        guard let group = groups.first(where: { $0.id == id }) else { return ["A set is open [set:\(id)]."] }
        return ["A set is open: \(group.set.label ?? "Set"), \(AssistantWords.day(group.set.startsAt)) [set:\(id)], with the person's own seats on it."]
      },
      moves: ["close": { _ in path = []; return "Closed it" }]
    )
  }
}

/// One set: when, what, which org, and my seat(s) on it.
struct SetRow: View {
  let group: MySets.SetGroup

  var body: some View {
    HStack(alignment: .top, spacing: 12) {
      DateTile(date: group.set.startsAt)
      VStack(alignment: .leading, spacing: 6) {
        Text(group.set.label ?? "Worship Set")
          .font(TW.headline)
        Text([
          "\(group.set.startsAt.formatted(date: .omitted, time: .shortened)) – \(group.set.endsAt.formatted(date: .omitted, time: .shortened))",
          group.set.org?.name,
        ].compactMap { $0 }.joined(separator: " · "))
          .font(TW.subheadline)
          .foregroundStyle(.secondary)
        FlowLayout(spacing: 6) {
          ForEach(group.seats) { seat in
            SeatChip(role: RoleLabels.label(for: seat.role), status: seat.status)
          }
        }
      }
    }
    .padding(.vertical, 6)
    .accessibilityElement(children: .combine)
  }
}

/// The web's StatusBadge colours, as a pill. Colour is never the only signal:
/// the words are always there.
struct StatusPill: View {
  let status: AssignmentStatus

  private var tint: Color { Self.tint(status) }

  static func tint(_ status: AssignmentStatus) -> Color {
    switch status {
    case .pending, .pendingApproval: .orange
    case .confirmed: .green
    case .swapRequested: .red
    case .pendingSwap: .blue
    }
  }

  /// The pill's word: short, since it sits beside a name. VoiceOver and
  /// longer copy still use MySets.statusLabel.
  static func shortLabel(_ status: AssignmentStatus) -> String {
    status == .pending ? "Pending" : MySets.statusLabel(status)
  }

  static func icon(_ status: AssignmentStatus) -> String {
    switch status {
    case .pending, .pendingApproval: "clock"
    case .confirmed: "checkmark"
    case .swapRequested: "person.badge.plus"
    case .pendingSwap: "arrow.left.arrow.right"
    }
  }

  var body: some View {
    Text(Self.shortLabel(status))
      .font(TW.caption.weight(.semibold))
      .padding(.horizontal, 8)
      .padding(.vertical, 3)
      .foregroundStyle(tint)
      .background(tint.opacity(0.15), in: Capsule())
  }
}

/// A set's detail, opened from My Schedule: my seats on it first, with Confirm,
/// Request cover and Swap as real buttons, then the whole set as the Calendar
/// shows it (who else is on, the songs, the practices) so nobody has to go
/// and find it there (Dylan 2026-12-11).
struct SetSeatsView: View {
  @Environment(AppModel.self) private var model
  let groupID: String
  let groups: [MySets.SetGroup]
  let act: (ApiMyAssignment, AssignmentAction, String?) async -> Void
  let requestCover: (ApiMyAssignment) -> Void
  let proposeSwap: (ApiMyAssignment) -> Void
  let withdrawSwap: (ApiMyAssignment) async -> Void

  @State private var busy: String?
  @State private var confirmCancel: ApiMyAssignment?
  /// The whole set (roster, songs, practices). My Schedule only carries my own
  /// seats, so this is fetched when the page opens.
  @State private var full: ApiSet?

  /// Read from the live list, so the page reflects a reload after acting.
  private var group: MySets.SetGroup? { groups.first { $0.id == groupID } }

  var body: some View {
    if let group {
      List { Group {
        Section {
          SetHeaderRow(start: group.set.startsAt, end: group.set.endsAt, details: [group.set.org?.name])
        }
        ForEach(group.seats) { seat in
          Section {
            HStack {
              Text(RoleLabels.label(for: seat.role)).font(TW.headline)
              Spacer()
              StatusPill(status: seat.status)
            }
            let actions = model.readOnly ? [] : MySets.actions(for: seat.status)
            let canSwap = !model.readOnly && MySets.canProposeSwap(seat.status)
            if actions.contains(.confirm) || actions.contains(.requestSwap) || canSwap {
              // Real buttons, side by side, so what you can do about this
              // seat is the first thing you see. Each has its own style, so
              // a tap lands on one button and not on the whole row.
              // Confirm is the answer this seat is waiting for, so it gets
              // the full width; Cover and Swap share the row under it.
              VStack(spacing: 8) {
                if actions.contains(.confirm) {
                  Button { run(seat, .confirm) } label: {
                    seatButtonLabel("Confirm", systemImage: "checkmark", spinning: busy == seat.id)
                  }
                  .buttonStyle(FilledButtonStyle())
                }
                HStack(spacing: 8) {
                if actions.contains(.requestSwap) {
                  Button { requestCover(seat) } label: {
                    seatButtonLabel("Cover", systemImage: "person.badge.plus")
                  }
                  .buttonStyle(.bordered)
                  .accessibilityLabel("Request cover")
                }
                if canSwap {
                  Button { proposeSwap(seat) } label: {
                    seatButtonLabel("Swap", systemImage: "arrow.left.arrow.right")
                  }
                  .buttonStyle(.bordered)
                  .accessibilityLabel("Swap with someone")
                }
                }
              }
              .disabled(busy != nil)
            }
            if actions.contains(.cancelSwap) {
              Button(role: .destructive) {
                confirmCancel = seat
              } label: {
                HStack {
                  Text(AssignmentAction.cancelSwap.title)
                  Spacer()
                  if busy == seat.id { ProgressView() }
                }
              }
              .disabled(busy != nil)
            }
            if !model.readOnly, seat.status == .pendingSwap, seat.pendingSwap?.isRequester == true {
              Button(role: .destructive) {
                busy = seat.id
                Task {
                  await withdrawSwap(seat)
                  busy = nil
                }
              } label: {
                HStack {
                  Text("Cancel swap")
                  Spacer()
                  if busy == seat.id { ProgressView() }
                }
              }
              .disabled(busy != nil)
            }
            if let note = MySets.frozenNote(seat) {
              Text(note)
                .font(TW.footnote)
                .foregroundStyle(.secondary)
            }
          }
        }
        if let full {
          Section("Roster") {
            let rows = SetCalendar.roster(full)
            if rows.isEmpty {
              Text("No roles on this set yet").foregroundStyle(.secondary)
            }
            ForEach(rows) { row in
              RosterRowView(row: row, set: full)
            }
          }
          let songs = (full.songs ?? []).sorted { $0.order < $1.order }
          if !songs.isEmpty {
            Section("Songs") {
              ForEach(songs) { song in
                LabeledContent(song.title, value: song.key ?? "")
              }
            }
          }
          SetTeamSection(set: full, isAdmin: model.isAdmin(of: full.org?.id))
          let practices = (full.practices ?? []).sorted { $0.startsAt < $1.startsAt }
          if !practices.isEmpty {
            Section("Practices") {
              ForEach(practices) { practice in
                PracticeRow(setId: full.id, practice: practice)
              }
            }
          }
        }
        // Notes last: the worship leader (or an admin) can post here,
        // everyone else reads the log.
        SetNotesSection(
          setId: group.set.id,
          currentNotes: group.set.notes,
          canPost: !model.readOnly && (group.seats.contains { $0.role == "WORSHIP_LEADER" } || model.isAdmin(of: group.set.org?.id))
        )
      }
.listRowBackground(Color.twCard)
}
      .listStyle(.insetGrouped)
      .twList()
      .navigationTitle(group.set.label ?? "Set")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .primaryAction) {
          AddToCalendarButton { CalendarEventDraft(group: group) }
        }
      }
      // Again whenever my seats change (a confirm, a cover), so the roster's
      // statuses keep up with the buttons above it.
      .task(id: group.seats.map { "\($0.id) \($0.status)" }) { await loadFull(group) }
      .animation(.easeInOut(duration: 0.3), value: full?.id)
      .confirmationDialog(
        "Cancel your cover request?",
        isPresented: Binding(
          get: { confirmCancel != nil },
          set: { if !$0 { confirmCancel = nil } }
        ),
        titleVisibility: .visible,
        presenting: confirmCancel
      ) { seat in
        Button("Cancel cover", role: .destructive) { run(seat, .cancelSwap) }
        Button("Keep asking", role: .cancel) { confirmCancel = nil }
      } message: { _ in
        Text("You'll be back on this set, and you'll still need to confirm it.")
      }
    } else {
      BrandedEmpty(title: "This set is no longer on your list", systemImage: "calendar.badge.minus")
    }
  }

  /// A seat button's face: icon and one word, filling its share of the row.
  private func seatButtonLabel(_ title: String, systemImage: String, spinning: Bool = false) -> some View {
    HStack(spacing: 6) {
      if spinning {
        ProgressView()
      } else {
        Image(systemName: systemImage)
      }
      Text(title).lineLimit(1)
    }
    .font(TW.subheadline.weight(.semibold))
    .frame(maxWidth: .infinity, minHeight: 28)
  }

  /// The whole set, from the same call the Calendar uses, asked for just
  /// this set's day. If it fails the page still works with my seats alone.
  private func loadFull(_ group: MySets.SetGroup) async {
    let day = group.set.startsAt
    guard let sets = try? await model.api.sets(from: day, to: day, calendar: .current) else { return }
    if let match = sets.first(where: { $0.id == group.set.id }) { full = match }
  }

  private func run(_ seat: ApiMyAssignment, _ action: AssignmentAction) {
    confirmCancel = nil
    busy = seat.id
    Task {
      await act(seat, action, nil)
      busy = nil
    }
  }
}

/// "Request cover", with the optional note the web's prompt asks for.
struct RequestCoverSheet: View {
  let seat: ApiMyAssignment
  let submit: (String?) async -> Void

  @Environment(\.dismiss) private var dismiss
  @State private var reason = ""
  @State private var sending = false
  @FocusState private var focused: Bool

  var body: some View {
    NavigationStack {
      Form { Group {
        Section {
          TextField("Optional, e.g. \"Out of town that weekend\"", text: $reason, axis: .vertical)
            .lineLimit(3...6)
            .focused($focused)
        } header: {
          Text("Note for your team")
        } footer: {
          Text("Everyone who plays \(RoleLabels.label(for: seat.role)) is asked.")
        }
      }
.listRowBackground(Color.twCard)
}.twList()
      .navigationTitle("Request cover")
      .navigationBarTitleDisplayMode(.inline)
      .sheetChrome(close: { dismiss() }, action: "Send", busy: sending) {
        sending = true
        Task {
          let trimmed = reason.trimmingCharacters(in: .whitespacesAndNewlines)
          await submit(trimmed.isEmpty ? nil : trimmed)
          dismiss()
        }
      }
      .interactiveDismissDisabled(sending)
      .onAppear { focused = true }
    }
    .presentationDetents([.medium, .large])
  }
}

#Preview("My Schedule") {
  MySetsView()
    .environment(AppModel.preview(signedIn: true))
}

#Preview("My Schedule · dark, largest text") {
  MySetsView()
    .environment(AppModel.preview(signedIn: true))
    .preferredColorScheme(.dark)
    .dynamicTypeSize(.accessibility5)
}

#Preview("My Schedule · covers and swaps") {
  MySetsView()
    .environment(AppModel.fullPreview())
}

#Preview("My Schedule · empty") {
  MySetsView()
    .environment(AppModel.preview(signedIn: true, assignments: []))
}

#Preview("My Schedule · offline") {
  MySetsView()
    .environment(AppModel.preview(signedIn: true, failWith: URLError(.notConnectedToInternet)))
}
