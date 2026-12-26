import SwiftUI
import TapWorshipKit

/// Every set in my orgs, by month: the web's Calendar tab, for reading. Tap a
/// day for its sets, a set for its roster. Changing a roster stays on the
/// web, where Auto schedule and the staged edits live.
struct CalendarView: View {
  @Environment(AppModel.self) private var model

  @State private var month = SetCalendar.monthStart(Date(), calendar: .current)
  @State private var selected = SetCalendar.ymd(Date(), calendar: .current)
  /// Sets by month, so flipping back to a month shows it at once while the
  /// refresh runs behind it.
  @State private var loaded: [String: [ApiSet]] = [:]
  @State private var phase: Phase = .loading
  @State private var creatingSet = false
  /// The pushed set pages, so a tapped notification can open one.
  @State private var path: [SetLink] = []
  /// A set opened from a notification, until its month has loaded.
  @State private var opened: [String: ApiSet] = [:]

  enum Phase: Equatable { case loading, loaded, failed(String) }

  private var calendar: Calendar { .current }
  private var monthKey: String { SetCalendar.ymd(month, calendar: calendar) }
  /// This month's sets, narrowed to the org picked in the chip row (All = every org).
  private var sets: [ApiSet] {
    (loaded[monthKey] ?? []).filter { OrgFilter.shows(orgId: $0.org?.id, selected: model.viewOrgID) }
  }
  private var allSets: [ApiSet] { loaded.values.flatMap { $0 } }
  private var myID: String? { model.session?.user.id }

  var body: some View {
    NavigationStack(path: $path) {
      Group {
        if phase == .loading && loaded[monthKey] == nil {
          // Nothing of this month is known yet: the whole page as a
          // skeleton, so the grid's dots and the day's sets arrive together
          // instead of popping in one after the other.
          List { Group {
            Section {
              MonthGrid(month: .constant(month), calendar: calendar) { date in
                DayNumber(date: date, calendar: calendar).frame(maxWidth: .infinity, minHeight: 44)
              }
              .listRowInsets(EdgeInsets(top: 4, leading: 8, bottom: 4, trailing: 8))
            }
            Section {
              ForEach(0..<2, id: \.self) { _ in
                CalendarSetRow.placeholder
              }
            }
          }
          .listRowBackground(Color.twCard)
          }
          .listStyle(.insetGrouped)
          .twList()
          .skeleton("Loading the calendar")
        } else {
          loadedList.loadedContent()
        }
      }
      .animation(.easeInOut(duration: 0.35), value: phase == .loading && loaded[monthKey] == nil)
      .toolbar {
        // Top right, across from the title, like Apple's Calendar.
        // All / one org (OrgMenu.swift), the only thing up here: with "Today"
        // beside it iOS folded both into a "•••" (Dylan 2026-12-21). Today
        // lives in the month's own header now.
        OrgMenuToolbarItem()
      }
      .pageHeader("Calendar") {
        if model.isAdminAnywhere && !model.readOnly {
          HeaderIconButton(label: "New set", systemImage: "plus") { creatingSet = true }
        }
      }
      .sheet(isPresented: $creatingSet) { Group {
        NewSetSheet(day: SetCalendar.date(ymd: selected, calendar: calendar) ?? Date(), created: load)
      }.backdropFocus() }
      .navigationDestination(for: SetLink.self) { link in
        SetDetailView(set: allSets.first { $0.id == link.id } ?? opened[link.id], reload: load)
          .pausesTabSwipe()
          .assistantSet { assistantSet(link.id) }
      }
      // Its own Task: clearing the id straight away mustn't cancel the fetch.
      .onChange(of: model.openSetID, initial: true) { _, id in
        guard let id else { return }
        model.openSetID = nil
        Task { await openFromNotification(id) }
      }
      .refreshable { await load() }
      .assistantScreen(.calendar) { assistantSay() }
      .task(id: monthKey) { await load() }
      .onChange(of: monthKey) { _, key in
        // The day under the grid follows the month: today when it's this
        // month, otherwise the 1st.
        guard !selected.hasPrefix(String(key.prefix(7))) else { return }
        let today = SetCalendar.ymd(Date(), calendar: calendar)
        selected = today.hasPrefix(String(key.prefix(7))) ? today : key
      }
    }
  }

  private var loadedList: some View {
      // Grouped once for the whole page, not once per day of the grid.
      let byDay = SetCalendar.byDay(sets, calendar: calendar)
      return List { Group {
        Section {
          MonthGrid(month: $month, calendar: calendar, onToday: onToday) { date in
            let ymd = SetCalendar.ymd(date, calendar: calendar)
            dayCell(date, ymd: ymd, sets: byDay[ymd] ?? [])
          }
          // Drawn on the GPU (2026-12-25): changing month or day animates
          // every number in the grid, and drawn the default way each frame of
          // that crossfade re-rasterised the whole grid's text on the main
          // thread (CGDrawingLayer, about a third of a month change).
          .drawingGroup()
          .listRowInsets(EdgeInsets(top: 4, leading: 8, bottom: 4, trailing: 8))
          // The month title, Today and seven columns share a phone's width.
          .dynamicTypeSize(...DynamicTypeSize.xLarge)
        } footer: {
          CalendarLegend()
        }
        daySection(byDay[selected] ?? [])
      }
.listRowBackground(Color.twCard)
}
      .listStyle(.insetGrouped)
      .twList(clearsAdd: true)
  }

  private func dayCell(_ date: Date, ymd: String, sets daySets: [ApiSet]) -> some View {
    let mine = daySets.contains { !SetCalendar.seats(of: myID, on: $0).isEmpty }
    return Button {
      withAnimation(.snappy(duration: 0.25)) { selected = ymd }
    } label: {
      VStack(spacing: 2) {
        DayNumber(date: date, calendar: calendar, isToday: calendar.isDateInToday(date), isSelected: selected == ymd)
        HStack(spacing: 3) {
          ForEach(daySets.prefix(3)) { set in
            Circle()
              .fill(SetStatusStyle.color(SetCalendar.status(set)))
              .frame(width: 6, height: 6)
          }
        }
        .frame(height: 6)
      }
      .frame(maxWidth: .infinity, minHeight: 44)
      .background {
        if mine && selected != ymd {
          RoundedRectangle(cornerRadius: 8).fill(Color.twAccent.opacity(0.12))
        }
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(dayLabel(date, sets: daySets, mine: mine))
    .accessibilityAddTraits(selected == ymd ? .isSelected : [])
  }

  private func dayLabel(_ date: Date, sets: [ApiSet], mine: Bool) -> String {
    let day = date.formatted(.dateTime.weekday(.wide).month(.wide).day())
    if sets.isEmpty { return "\(day), no sets" }
    let count = sets.count == 1 ? "1 set" : "\(sets.count) sets"
    return mine ? "\(day), \(count), you're on one" : "\(day), \(count)"
  }

  private func daySection(_ daySets: [ApiSet]) -> some View {
    Section {
      switch phase {
      case .failed(let message) where loaded[monthKey] == nil:
        VStack(alignment: .leading, spacing: 8) {
          Label("Couldn't load sets", systemImage: "wifi.exclamationmark")
            .font(TW.headline)
          Text(message).foregroundStyle(.secondary)
          Button("Try Again") { Task { await load() } }
            .buttonStyle(.borderedProminent)
        }
        .padding(.vertical, 4)
      default:
        if daySets.isEmpty {
          Text("No sets this day")
            .foregroundStyle(.secondary)
        } else {
          ForEach(daySets) { set in
            NavigationLink(value: SetLink(id: set.id)) {
              CalendarSetRow(set: set, mySeats: SetCalendar.seats(of: myID, on: set))
            }
          }
        }
      }
    } header: {
      if let date = SetCalendar.date(ymd: selected, calendar: calendar) {
        // A plain string: Text(date, format:) builds an attributed string
        // on every tap, and this header changes with every tap.
        Text(date.formatted(.dateTime.weekday(.wide).month(.wide).day()))
      }
    }
  }

  /// "Today" in the month header, only while today isn't what's on screen.
  private var onToday: (() -> Void)? {
    let now = Date()
    let onIt = monthKey == SetCalendar.ymd(SetCalendar.monthStart(now, calendar: calendar), calendar: calendar)
      && selected == SetCalendar.ymd(now, calendar: calendar)
    return onIt ? nil : { goToToday() }
  }

  private func goToToday() {
    let today = Date()
    withAnimation(.smooth(duration: 0.25)) {
      month = SetCalendar.monthStart(today, calendar: calendar)
      selected = SetCalendar.ymd(today, calendar: calendar)
    }
  }

  /// A tapped notification about a set: its month and day behind it, its
  /// page on top.
  private func openFromNotification(_ id: String) async {
    do {
      let set = try await model.api.set(id: id)
      opened[id] = set
      month = SetCalendar.monthStart(set.startsAt, calendar: calendar)
      selected = SetCalendar.ymd(set.startsAt, calendar: calendar)
      path = [SetLink(id: id)]
    } catch {
      // Gone, or not mine to see any more: stay on the calendar.
      _ = model.handle(error)
    }
  }

  private func load() async {
    let key = monthKey
    let start = SetCalendar.monthStart(month, calendar: calendar)
    guard let end = calendar.date(byAdding: DateComponents(month: 1, day: -1), to: start) else { return }
    if loaded[key] == nil { phase = .loading }
    do {
      let fresh = try await model.api.sets(from: start, to: end, calendar: calendar)
      // A month already fetched (the one either side, usually) comes back
      // the same: writing it again redrew the whole page a second time
      // after every month change, for nothing.
      if loaded[key] != fresh || phase != .loaded {
        withAnimation(.easeInOut(duration: 0.35)) {
          loaded[key] = fresh
          phase = .loaded
        }
      }
      // The months either side, quietly, so flipping to them is instant.
      for step in [-1, 1] {
        guard let other = calendar.date(byAdding: .month, value: step, to: start) else { continue }
        let otherKey = SetCalendar.ymd(other, calendar: calendar)
        guard loaded[otherKey] == nil,
              let otherEnd = calendar.date(byAdding: DateComponents(month: 1, day: -1), to: other),
              let sets = try? await model.api.sets(from: other, to: otherEnd, calendar: calendar)
        else { continue }
        loaded[otherKey] = sets
      }
    } catch is CancellationError {
      // The month changed mid-load; the new month's own load is running.
    } catch {
      if let message = model.handle(error), key == monthKey { phase = .failed(message) }
    }
  }
}

// MARK: Assistant

extension CalendarView {
  /// What the Calendar tells the assistant, and the moves it makes: the
  /// month and day on screen, a set opened, a set pointed out (its day).
  private func assistantSay() -> AssistantScreen {
    AssistantScreen(
      ready: { loaded[monthKey] != nil },
      about: {
        let day = SetCalendar.date(ymd: selected, calendar: calendar)
        let onDay = sets.filter { SetCalendar.ymd($0.startsAt, calendar: calendar) == selected }
        return [
          "The month on screen is \(AssistantWords.month(month)), with \(sets.count) sets.",
          "The day picked is \(day.map(AssistantWords.day) ?? selected): "
            + (onDay.isEmpty ? "no sets." : onDay.map { "\($0.label ?? "Set") [set:\($0.id)]" }.joined(separator: ", ") + "."),
        ]
      },
      moves: [
        "date": { action in
          guard case .date(let ymd) = action, let day = SetCalendar.date(ymd: ymd, calendar: calendar) else {
            throw AssistantMoveError(message: "That isn't a date.")
          }
          withAnimation(.smooth(duration: 0.25)) {
            month = SetCalendar.monthStart(day, calendar: calendar)
            selected = ymd
          }
          return "Showing \(AssistantWords.day(day))"
        },
        "point": { action in
          guard case .point(let ids, _) = action, let id = ids.first else {
            throw AssistantMoveError(message: "I couldn't find that on this page.")
          }
          let set: ApiSet
          if let known = allSets.first(where: { $0.id == id }) { set = known } else { set = try await model.api.set(id: id) }
          withAnimation(.smooth(duration: 0.25)) {
            month = SetCalendar.monthStart(set.startsAt, calendar: calendar)
            selected = SetCalendar.ymd(set.startsAt, calendar: calendar)
          }
          return "Showing \(AssistantWords.day(set.startsAt))"
        },
        "open-set": { action in
          guard case .openSet(let id) = action else { return "" }
          path = []
          await openFromNotification(id)
          guard path.last?.id == id else { throw AssistantMoveError(message: "That set didn't open.") }
          return "Opened \(opened[id]?.label ?? "the set")"
        },
      ],
      refresh: { await load() }
    )
  }

  /// The set pushed over the Calendar, while it's showing.
  private func assistantSet(_ id: String) -> AssistantScreen {
    AssistantScreen(
      about: {
        guard let set = allSets.first(where: { $0.id == id }) ?? opened[id] else { return ["A set is open [set:\(id)]."] }
        return ["A set is open: \(set.label ?? "Set"), \(AssistantWords.day(set.startsAt)) [set:\(id)]."]
      },
      moves: [
        "close": { _ in
          path = []
          return "Closed it"
        },
      ]
    )
  }
}

/// A set's id as a navigation value. Its own type so it can't collide with
/// another screen's String destinations.
struct SetLink: Hashable {
  let id: String
}

enum SetStatusStyle {
  /// The web's StatusDot colours.
  static func color(_ status: SetCalendar.Status) -> Color {
    switch status {
    case .cover, .understaffed: .red
    case .unconfirmed: .orange
    case .confirmed: .green
    }
  }
}

/// A set's status as a small coloured pill, the same shape as a seat's
/// StatusPill, so status reads one way on every screen. Short words.
struct SetStatusPill: View {
  let status: SetCalendar.Status

  private var text: String {
    switch status {
    case .understaffed: "Needs people"
    case .confirmed: "Confirmed"
    case .unconfirmed: "Waiting"
    case .cover: "Needs cover"
    }
  }

  var body: some View {
    let tint = SetStatusStyle.color(status)
    Text(text)
      .font(TW.caption.weight(.semibold))
      .padding(.horizontal, 8)
      .padding(.vertical, 3)
      .foregroundStyle(tint)
      .background(tint.opacity(0.15), in: Capsule())
      .accessibilityLabel(status.label)
  }
}

struct CalendarLegend: View {
  var body: some View {
    // Wraps like text when the four don't fit one line, instead of
    // stacking into a four-line list under the month.
    FlowLayout(spacing: 12) { items }
    .font(TW.footnote)
    .accessibilityElement(children: .combine)
  }

  @ViewBuilder private var items: some View {
    legend(.green, "Confirmed")
    legend(.orange, "Waiting")
    legend(.red, "Needs people")
    // The tinted days: ones I'm playing on.
    HStack(spacing: 4) {
      RoundedRectangle(cornerRadius: 3).fill(Color.twAccent.opacity(0.25)).frame(width: 10, height: 10)
      Text("You're on")
    }
  }

  private func legend(_ color: Color, _ text: String) -> some View {
    HStack(spacing: 4) {
      Circle().fill(color).frame(width: 6, height: 6)
      Text(text)
    }
  }
}

struct CalendarSetRow: View {
  @Environment(AppModel.self) private var model
  let set: ApiSet
  let mySeats: [ApiAssignment]

  /// The row's shape, for the loading skeleton.
  static var placeholder: some View {
    HStack(alignment: .top, spacing: 12) {
      RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.twAccentSoft).frame(width: 52, height: 52)
      VStack(alignment: .leading, spacing: 6) {
        Text("Sunday Morning Worship").font(TW.headline)
        Text("9:00 AM – 10:30 AM · Confirmed").font(TW.subheadline)
        Text("Sunday Team").font(TW.caption)
      }
    }
    .padding(.vertical, 6)
  }

  var body: some View {
    let status = SetCalendar.status(set)
    HStack(alignment: .top, spacing: 12) {
      // The time, where My Schedule has the date: the day is already chosen.
      // On a 24-hour phone there is no AM/PM: leave that line out, or its
      // empty row pushes the time off-centre in the tile (Dylan 2026-12-11).
      let amPM = set.startsAt.formatted(.dateTime.hour(.defaultDigits(amPM: .abbreviated))).filter(\.isLetter)
      VStack(spacing: 0) {
        Text(set.startsAt.formatted(.dateTime.hour(.defaultDigits(amPM: .omitted)).minute()))
          .font(TW.headline)
          .monospacedDigit()
          .lineLimit(1)
          .minimumScaleFactor(0.8)
        if !amPM.isEmpty {
          Text(amPM)
            .font(TW.caption2.weight(.bold))
            .foregroundStyle(Color.twAccent)
        }
      }
      .padding(.horizontal, 4)
      .frame(width: 52, height: 52)
      .background(Color.twAccentSoft, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
      .accessibilityHidden(true)

      VStack(alignment: .leading, spacing: 6) {
        // The tile already says when it starts: the row is the name, then
        // its status as a coloured pill beside the team (it used to repeat
        // the time in a second line that wrapped; Dylan 2026-12-11).
        Text(set.label ?? "Worship Set")
          .font(TW.headline)
        FlowLayout(spacing: 6) {
          SetStatusPill(status: status)
          if let team = set.team?.name { TeamPill(text: team) }
          // Under All, which org (My Schedule names it in its subtitle).
          if let org = model.orgNameUnderAll(set.org?.id) { TeamPill(text: org) }
          // All my roles in one chip ("You · Keys, Vox"), not a chip each.
          if !mySeats.isEmpty {
            RoleChip(text: "You · " + mySeats.map { RoleLabels.label(for: $0.role, in: set.team?.roles) }.joined(separator: ", "))
          }
        }
      }
    }
    .padding(.vertical, 6)
    .accessibilityElement(children: .combine)
  }
}

/// One set in full: when, who's on it and what's still open, the songs, the
/// notes, the practices.
struct SetDetailView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  let set: ApiSet?
  /// Refetches the calendar after an edit, so this page shows the saved set.
  var reload: () async -> Void = {}

  @State private var editingSetlist = false
  @State private var editingRoster = false
  @State private var addingPractice = false
  @State private var deletingPractice: ApiPractice?
  @State private var confirmDelete = false
  @State private var working = false
  @State private var actionError: String?

  var body: some View {
    if let set {
      // Everything below that writes is an admin's, so a read-only preview
      // simply doesn't count anyone as one here.
      let isAdmin = model.isAdmin(of: set.org?.id) && !model.readOnly
      List { Group {
        Section {
          SetHeaderRow(start: set.startsAt, end: set.endsAt, details: [set.team?.name, set.org?.name]) {
            SetStatusPill(status: SetCalendar.status(set)).padding(.top, 2)
          }
        }

        MyPendingSeatsSection(set: set, saved: reload)

        Section {
          let rows = SetCalendar.roster(set)
          if rows.isEmpty {
            Text("No roles on this set yet").foregroundStyle(.secondary)
          }
          ForEach(rows) { row in
            RosterRowView(row: row, set: set)
          }
        } header: {
          SectionHeader(title: "Roster", action: isAdmin ? ("Edit", { editingRoster = true }) : nil)
        }

        let songs = (set.songs ?? []).sorted { $0.order < $1.order }
        let canEditSongs = !model.readOnly && Setlist.canEdit(set, userId: model.session?.user.id, isOrgAdmin: isAdmin)
        if !songs.isEmpty || canEditSongs {
          Section {
            if songs.isEmpty {
              Text("No songs yet").foregroundStyle(.secondary)
            }
            ForEach(songs) { song in
              LabeledContent(song.title, value: song.key ?? "")
            }
          } header: {
            SectionHeader(title: "Songs", action: canEditSongs ? ("Edit", { editingSetlist = true }) : nil)
          }
        }

        SetTeamSection(set: set, isAdmin: isAdmin)

        let practices = (set.practices ?? []).sorted { $0.startsAt < $1.startsAt }
        if !practices.isEmpty || isAdmin {
          Section {
            ForEach(practices) { practice in
              PracticeRow(setId: set.id, practice: practice)
                .swipeActions {
                  if isAdmin {
                    Button("Delete", role: .destructive) { deletingPractice = practice }
                  }
                }
            }
            if isAdmin {
              Button {
                addingPractice = true
              } label: {
                Label("Add practice", systemImage: "plus")
              }
            }
          } header: {
            Text("Practices")
          } footer: {
            if isAdmin && !practices.isEmpty {
              EmptyView()
            }
          }
        }

        SetNotesSection(
          setId: set.id,
          currentNotes: set.notes,
          canPost: !model.readOnly && SetNotes.canPost(on: set, userId: model.session?.user.id, isOrgAdmin: isAdmin)
        )

        if isAdmin {
          SetOptionsSection(set: set, saved: reload)
        }

        if isAdmin {
          Section {
            Button("Delete set", role: .destructive) { confirmDelete = true }
              .disabled(working)
              // On the button, so the dialog points at it rather than the list.
              .confirmationDialog("Delete this set?", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("Delete set", role: .destructive) {
                  Task {
                    await run { try await model.api.deleteSet(set.id) }
                    if actionError == nil { dismiss() }
                  }
                }
              } message: {
                Text("Its roster, songs, notes and practices go too, and calendar invites are cancelled. This can't be undone.")
              }
          } footer: {
            if let actionError {
              Label(actionError, systemImage: "exclamationmark.circle").foregroundStyle(.red)
            }
          }
        }
      }
.listRowBackground(Color.twCard)
}
      .listStyle(.insetGrouped)
      .twList()
      .navigationTitle(set.label ?? "Set")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .primaryAction) {
          AddToCalendarButton { CalendarEventDraft(set: set) }
        }
      }
      .sheet(isPresented: $editingSetlist) { Group { SetlistEditorSheet(set: set, saved: reload) }.backdropFocus() }
      .sheet(isPresented: $editingRoster) { Group { RosterEditorSheet(set: set, saved: reload) }.backdropFocus() }
      .sheet(isPresented: $addingPractice) { Group { AddPracticeSheet(set: set, saved: reload) }.backdropFocus() }
      .confirmationDialog(
        "Cancel this practice?",
        isPresented: Binding(get: { deletingPractice != nil }, set: { if !$0 { deletingPractice = nil } }),
        titleVisibility: .visible,
        presenting: deletingPractice
      ) { practice in
        Button("Cancel practice", role: .destructive) {
          Task { await run { try await model.api.deletePractice(setId: set.id, practiceId: practice.id) } }
        }
      } message: { _ in
        Text("Everyone on the set gets a calendar cancellation.")
      }
    } else {
      BrandedEmpty(title: "This set is no longer on the calendar", systemImage: "calendar.badge.minus")
    }
  }

  private func run(_ action: () async throws -> Void) async {
    working = true
    actionError = nil
    do {
      try await action()
      await reload()
    } catch {
      actionError = model.handle(error)
    }
    working = false
  }
}

/// A section title with an optional button on the right ("Edit").
struct SectionHeader: View {
  let title: String
  var action: (String, () -> Void)?

  var body: some View {
    HStack {
      Text(title)
      Spacer()
      if let action {
        Button(action.0, action: action.1)
          .font(TW.subheadline.weight(.semibold))
          .textCase(nil)
      }
    }
  }
}

struct RosterRowView: View {
  let row: SetCalendar.RosterRow
  let set: ApiSet

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      // The role is a small secondary label above the names (like Contacts'
      // "mobile" above a number), so role and person never read as one line.
      HStack(alignment: .firstTextBaseline, spacing: 6) {
        Text(row.label)
          .font(TW.caption.weight(.semibold))
          .textCase(.uppercase)
          .foregroundStyle(.secondary)
        if let guest = row.guestTeam {
          Text("· \(guest)")
            .font(TW.caption)
            .foregroundStyle(.tertiary)
        }
      }
      ForEach(row.people) { seat in
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          Text(SetCalendar.isMD(seat, on: set) ? "\(seat.user.name) (MD)" : seat.user.name)
          Spacer(minLength: 8)
          StatusPill(status: seat.status)
        }
      }
      if row.open > 0 {
        Text(row.open == 1 ? "1 open seat" : "\(row.open) open seats")
          .font(TW.footnote)
          .foregroundStyle(.red)
      }
    }
    .padding(.vertical, 2)
    .accessibilityElement(children: .combine)
  }
}

#Preview("Calendar") {
  CalendarView()
    .environment(AppModel.fullPreview())
}

#Preview("Calendar · dark, largest text") {
  CalendarView()
    .environment(AppModel.fullPreview())
    .preferredColorScheme(.dark)
    .dynamicTypeSize(.accessibility5)
}

#Preview("Calendar · empty") {
  CalendarView()
    .environment(AppModel.fullPreview(sets: "[]"))
}

#Preview("Calendar · offline") {
  CalendarView()
    .environment(AppModel.fullPreview(failWith: URLError(.notConnectedToInternet)))
}

#Preview("Set detail") {
  NavigationStack {
    SetDetailView(set: FullPreviewData.sets.first)
  }
  .environment(AppModel.fullPreview())
}
