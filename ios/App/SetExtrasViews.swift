import SwiftUI
import TapWorshipKit
import EventKit
import EventKitUI

// The parts of a set's page shared by Calendar and My Schedule, matching the web's
// set modal on a phone: the notes log and composer, who's free for a practice,
// and adding the set to your own calendar.

extension AppModel {
  /// Am I an admin of this org? (The server re-checks on every write.)
  func isAdmin(of orgId: String?) -> Bool {
    guard let orgId else { return false }
    return session?.user.memberships.contains { $0.orgId == orgId && $0.isAdmin } ?? false
  }
}

/// The set's notes: a composer for whoever may post (admins and the set's
/// worship leader), then the log, newest first. Like the web, the box is empty
/// on every open and a sent note becomes the set's current note.
struct SetNotesSection: View {
  @Environment(AppModel.self) private var model
  let setId: String
  /// The set's current note, shown when there's no log yet (older sets).
  let currentNotes: String?
  let canPost: Bool

  @State private var log: [ApiSetHistoryEvent] = []
  @State private var loaded = false
  @State private var draft = ""
  @State private var sending = false
  @State private var error: String?
  @FocusState private var composing: Bool

  var body: some View {
    if canPost || !log.isEmpty || !(currentNotes ?? "").isEmpty {
      Section {
        if canPost {
          HStack(alignment: .bottom, spacing: 8) {
            TextField("Write a note for the team", text: $draft, axis: .vertical)
              .lineLimit(1...5)
              .focused($composing)
              .disabled(sending)
            Button {
              Task { await send() }
            } label: {
              if sending {
                ProgressView()
              } else {
                Image(systemName: "arrow.up.circle.fill").font(TW.title2)
              }
            }
            .buttonStyle(.borderless)
            .disabled(SetNotes.ready(draft) == nil || sending)
            .accessibilityLabel("Send note")
          }
        }
        if let error {
          Label(error, systemImage: "exclamationmark.circle")
            .font(TW.footnote)
            .foregroundStyle(.red)
        }
        if !loaded {
          // The log's shape until it arrives, so the current note doesn't
          // show and then get replaced by the log.
          VStack(alignment: .leading, spacing: 4) {
            Text("A note for the team about this set")
            Text("Someone · 2 days ago").font(TW.footnote)
          }
          .skeleton("Loading notes")
        } else if log.isEmpty {
          if let notes = currentNotes, !notes.isEmpty {
            Text(notes)
          } else {
            Text("No notes yet").foregroundStyle(.secondary)
          }
        }
        ForEach(log) { entry in
          VStack(alignment: .leading, spacing: 4) {
            Text(SetNotes.text(fromDetail: entry.detail))
            Text("\(entry.actor?.name ?? "Someone") · \(entry.createdAt.formatted(.relative(presentation: .named)))")
              .font(TW.footnote)
              .foregroundStyle(.secondary)
          }
          .accessibilityElement(children: .combine)
        }
      } header: {
        Text("Notes")
      }
      .task(id: setId) { await load() }
    }
  }

  private func load() async {
    do {
      let fresh = try await model.api.noteLog(setId: setId)
      withAnimation(Motion.reveal) { log = fresh }
    } catch is CancellationError {
      return
    } catch {
      // The log is extra; the current note still shows without it.
      _ = model.handle(error)
    }
    withAnimation(Motion.reveal) { loaded = true }
  }

  private func send() async {
    guard let text = SetNotes.ready(draft) else { return }
    sending = true
    error = nil
    do {
      try await model.api.postNote(setId: setId, text: text)
      draft = ""
      composing = false
      await load()
    } catch {
      self.error = model.handle(error)
    }
    sending = false
  }
}

/// One practice row; tapping it shows who on the roster is free for it.
struct PracticeRow: View {
  let setId: String
  let practice: ApiPractice
  @State private var showing = false

  var body: some View {
    Button {
      showing = true
    } label: {
      HStack {
        VStack(alignment: .leading, spacing: 2) {
          Text(practice.startsAt, format: .dateTime.weekday(.wide).month().day())
          Text("\(practice.startsAt.formatted(date: .omitted, time: .shortened)) – \(practice.endsAt.formatted(date: .omitted, time: .shortened))")
            .font(TW.subheadline)
            .foregroundStyle(.secondary)
        }
        Spacer()
        Text("Who's free")
          .font(TW.subheadline)
          .foregroundStyle(.tint)
        Image(systemName: "chevron.right")
          .font(TW.footnote.weight(.semibold))
          .foregroundStyle(.tertiary)
      }
    }
    // Plain, so the date reads as text and only "Who's free" is tinted.
    .buttonStyle(.plain)
    .contentShape(Rectangle())
    .accessibilityElement(children: .combine)
    .accessibilityHint("Shows who on the roster is free for this practice")
    .sheet(isPresented: $showing) { Group {
      PracticeFreeView(setId: setId, practice: practice)
    }.backdropFocus() }
  }
}

/// Who of the set's roster is free for one practice — fetched when opened,
/// never when the set opens, like the web.
struct PracticeFreeView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  let setId: String
  let practice: ApiPractice

  @State private var people: [PracticeAvailability.Person]?
  @State private var error: String?

  var body: some View {
    NavigationStack {
      Group {
        if let people {
          if people.isEmpty {
            BrandedEmpty(title: "Nobody on the roster yet", systemImage: "person.2.slash")
          } else {
            List { Group {
              let free = people.filter(\.free)
              let busy = people.filter { !$0.free }
              Section("Free · \(free.count)") {
                ForEach(free) { PersonRow(person: $0) }
              }
              if !busy.isEmpty {
                Section {
                  ForEach(busy) { PersonRow(person: $0) }
                } header: {
                  Text("Busy · \(busy.count)")
                } footer: {
                  EmptyView()
                }
              }
            }
.listRowBackground(Color.twCard)
}
            .listStyle(.insetGrouped)
            .twList()
          }
        } else if let error {
          BrandedEmpty(title: "Couldn't load", systemImage: "wifi.exclamationmark", message: error) {
            Button("Try Again") { Task { await load() } }
              .buttonStyle(.borderedProminent)
          }
        } else {
          List { Group {
            Section("Free") {
              ForEach(0..<4, id: \.self) { _ in
                Label("Firstname Lastname", systemImage: "checkmark.circle.fill")
              }
            }
          }
.listRowBackground(Color.twCard)
}
          .skeleton("Loading who's free")
        }
      }
      .animation(.smooth(duration: 0.35), value: people == nil)
      .navigationTitle(practice.startsAt.formatted(.dateTime.weekday(.abbreviated).month().day().hour().minute()))
      .navigationBarTitleDisplayMode(.inline)
      .sheetChrome(close: { dismiss() })
      .task { await load() }
    }
    .presentationDetents([.medium, .large])
  }

  private func load() async {
    error = nil
    do {
      let fresh = try await model.api.practiceAvailability(setId: setId, practiceId: practice.id).sorted
      withAnimation(Motion.reveal) { people = fresh }
    } catch {
      self.error = model.handle(error)
    }
  }

  private struct PersonRow: View {
    let person: PracticeAvailability.Person
    var body: some View {
      HStack {
        Image(systemName: person.free ? "checkmark.circle.fill" : "xmark.circle.fill")
          .foregroundStyle(person.free ? .green : .red)
          .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 2) {
          Text(person.name)
          if !person.roles.isEmpty {
            Text(person.roles.map { RoleLabels.label(for: $0) }.joined(separator: ", "))
              .font(TW.footnote)
              .foregroundStyle(.secondary)
          }
        }
      }
      .accessibilityElement(children: .combine)
      .accessibilityValue(person.free ? "Free" : "Busy")
    }
  }
}

/// What goes on the calendar event: the set's own fields, prefilled into
/// iOS's event editor. The person picks the calendar and taps Add, so the app
/// never needs calendar permission (iOS 17 runs this editor out of process).
struct CalendarEventDraft: Identifiable {
  let id = UUID()
  let title: String
  let startsAt: Date
  let endsAt: Date
  let notes: String?
}

/// "Add to Calendar" for a toolbar.
struct AddToCalendarButton: View {
  let draft: () -> CalendarEventDraft
  @State private var showing: CalendarEventDraft?

  var body: some View {
    Button {
      showing = draft()
    } label: {
      Label("Add to Calendar", systemImage: "calendar.badge.plus")
    }
    .sheet(item: $showing) { draft in Group {
      EventEditor(draft: draft).ignoresSafeArea()
    }.backdropFocus() }
  }
}

/// iOS's own "New Event" screen, prefilled.
struct EventEditor: UIViewControllerRepresentable {
  let draft: CalendarEventDraft
  @Environment(\.dismiss) private var dismiss

  func makeUIViewController(context: Context) -> EKEventEditViewController {
    let store = EKEventStore()
    let event = EKEvent(eventStore: store)
    event.title = draft.title
    event.startDate = draft.startsAt
    event.endDate = draft.endsAt
    event.notes = draft.notes
    let editor = EKEventEditViewController()
    editor.eventStore = store
    editor.event = event
    editor.editViewDelegate = context.coordinator
    return editor
  }

  func updateUIViewController(_ controller: EKEventEditViewController, context: Context) {}

  func makeCoordinator() -> Coordinator { Coordinator(dismiss: dismiss) }

  final class Coordinator: NSObject, EKEventEditViewDelegate {
    let dismiss: DismissAction
    init(dismiss: DismissAction) { self.dismiss = dismiss }
    func eventEditViewController(_ controller: EKEventEditViewController, didCompleteWith action: EKEventEditViewAction) {
      dismiss()
    }
  }
}

extension CalendarEventDraft {
  /// A calendar-page set: title, time, and the roster as the event's notes.
  init(set: ApiSet) {
    let roster = SetCalendar.roster(set).compactMap { row -> String? in
      guard !row.people.isEmpty else { return nil }
      return "\(row.label): \(row.people.map(\.user.name).joined(separator: ", "))"
    }
    let parts = [set.notes, roster.isEmpty ? nil : roster.joined(separator: "\n")].compactMap { $0 }.filter { !$0.isEmpty }
    self.init(
      title: set.label ?? "Worship set",
      startsAt: set.startsAt,
      endsAt: set.endsAt,
      notes: parts.isEmpty ? nil : parts.joined(separator: "\n\n")
    )
  }

  /// A My Schedule set: title, time, and my roles on it.
  init(group: MySets.SetGroup) {
    let roles = group.seats.map { RoleLabels.label(for: $0.role) }.joined(separator: ", ")
    let parts = ["Playing: \(roles)", group.set.notes].compactMap { $0 }.filter { !$0.isEmpty }
    self.init(
      title: group.set.label ?? "Worship set",
      startsAt: group.set.startsAt,
      endsAt: group.set.endsAt,
      notes: parts.joined(separator: "\n\n")
    )
  }
}

// MARK: - Playlist, team chat, set options (the web's SetDetailModal)

/// The set's playlist link and "Message team" (its Slack group chat), for
/// anyone it's for. Draws nothing when neither applies.
struct SetTeamSection: View {
  @Environment(AppModel.self) private var model
  let set: ApiSet
  let isAdmin: Bool

  @State private var slackOn = false
  @State private var sending = false
  @State private var result: String?
  @State private var failed = false

  private var canMessage: Bool {
    !model.readOnly && slackOn && SetOptions.canMessageTeam(set, userId: model.session?.user.id, isOrgAdmin: isAdmin)
  }

  var body: some View {
    let playlist = SetOptions.playlistURL(set)
    Group {
      if playlist != nil || canMessage {
        Section {
          if let playlist {
            Link(destination: playlist) {
              Label("Playlist", systemImage: "music.note.list")
            }
          }
          if canMessage {
            Button {
              send()
            } label: {
              HStack {
                Label("Message team", systemImage: "bubble.left.and.bubble.right")
                Spacer()
                if sending { ProgressView() }
              }
            }
            .disabled(sending)
          }
        } footer: {
          if let result {
            Text(result).foregroundStyle(failed ? .red : .secondary)
          }
        }
      }
    }
    .task(id: set.org?.id) {
      guard let orgId = set.org?.id, !model.readOnly else { return }
      slackOn = (try? await model.api.slackStatus(orgId: orgId).enabled) ?? false
    }
  }

  private func send() {
    sending = true
    result = nil
    Task {
      do {
        let r = try await model.api.messageTeam(setId: set.id)
        failed = false
        result = r.playlistNote.map { "Group chat is open in Slack. \($0)" } ?? "Group chat is open in Slack."
      } catch {
        failed = true
        result = model.handle(error)
      }
      sending = false
    }
  }
}

/// An admin's switches for one set: private, needs an MD, and when its
/// Slack group chat opens. Each saves as soon as it changes.
struct SetOptionsSection: View {
  @Environment(AppModel.self) private var model
  let set: ApiSet
  var saved: () async -> Void = {}

  @State private var isPrivate = false
  @State private var requiresMD = false
  @State private var lead: Int?
  @State private var loaded = false
  @State private var error: String?
  @State private var editingShape = false

  var body: some View {
    Section {
      // How many seats each role wants on this set (the web's team shape).
      Button { editingShape = true } label: {
        LabeledContent("Team shape", value: SetShape.summary(set))
          .foregroundStyle(Color.primary)
      }
      .accessibilityHint("Changes how many people each role needs on this set")
      // On the row itself: a sheet hung on a List section never opened.
      .sheet(isPresented: $editingShape) {
        SetShapeSheet(set: set) { await saved() }
      }
      Toggle("Private", isOn: $isPrivate)
        .onChange(of: isPrivate) { _, v in save(SetOptionsPatch(isPrivate: v)) }
      Toggle("Needs an MD", isOn: $requiresMD)
        .onChange(of: requiresMD) { _, v in save(SetOptionsPatch(requiresMD: v)) }
      Picker("Group chat", selection: $lead) {
        ForEach(SetOptions.leadDayChoices, id: \.self) { days in
          Text(SetOptions.leadLabel(days)).tag(days)
        }
      }
      .onChange(of: lead) { _, v in save(SetOptionsPatch(chatLeadDays: .some(v))) }
    } header: {
      Text("Options")
    } footer: {
      if let error {
        Text(error).foregroundStyle(.red)
      } else {
        Text("Private sets show only to the people on them and admins.")
      }
    }
    .tint(Color.twAccent)
    .onAppear {
      guard !loaded else { return }
      isPrivate = set.isPrivate
      requiresMD = set.requiresMD
      lead = set.groupChatLeadDays
      // After the first values land, so setting them doesn't save.
      DispatchQueue.main.async { loaded = true }
    }
  }

  private func save(_ patch: SetOptionsPatch) {
    guard loaded else { return }
    error = nil
    Task {
      do {
        try await model.api.updateSetOptions(setId: set.id, patch)
        await saved()
      } catch {
        self.error = model.handle(error)
      }
    }
  }
}

/// "You're on this set" with Confirm, on the calendar's set page, so a
/// pending seat can be answered wherever the set is opened.
struct MyPendingSeatsSection: View {
  @Environment(AppModel.self) private var model
  let set: ApiSet
  var saved: () async -> Void = {}
  @State private var working = false
  @State private var error: String?

  var body: some View {
    let mine = model.readOnly ? [] : SetOptions.myPending(set, userId: model.session?.user.id)
    if !mine.isEmpty {
      Section {
        HStack {
          VStack(alignment: .leading, spacing: 2) {
            Text("You're on this set").font(TW.headline)
            Text(mine.map { RoleLabels.label(for: $0.role) }.joined(separator: ", "))
              .font(TW.footnote)
              .foregroundStyle(.secondary)
          }
          Spacer()
          Button {
            confirm(mine)
          } label: {
            if working { ProgressView() } else { Text("Confirm") }
          }
          .buttonStyle(.borderedProminent)
          .disabled(working)
        }
      } footer: {
        if let error { Text(error).foregroundStyle(.red) }
      }
    }
  }

  private func confirm(_ seats: [ApiAssignment]) {
    working = true
    error = nil
    Task {
      do {
        for seat in seats { try await model.api.act(on: seat.id, .confirm) }
        await saved()
      } catch {
        self.error = model.handle(error)
      }
      working = false
    }
  }
}

/// One set's team shape: a stepper per role. Saving the team's own defaults
/// clears the override, so the set follows the team again.
struct SetShapeSheet: View {
  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  let set: ApiSet
  var saved: () async -> Void = {}

  @State private var counts: SlotCapacityMap = [:]
  @State private var saving = false
  @State private var error: String?

  private var rows: [SetShape.Row] { SetShape.rows(set) }

  var body: some View {
    NavigationStack {
      List {
        Section {
          ForEach(rows) { row in
            // The number rolls to its new value rather than swapping in
            // place (2026-12-25), so a tap on − or + reads as a change.
            Stepper(value: binding(row).animation(.snappy(duration: 0.2)), in: 0...SetShape.maxPerRole) {
              HStack {
                Text(row.label)
                Spacer()
                Text("\(counts[row.key] ?? row.defaultCount)")
                  .monospacedDigit()
                  .contentTransition(.numericText())
                  .foregroundStyle(.secondary)
              }
            }
            .accessibilityValue("\(counts[row.key] ?? row.defaultCount)")
          }
        } footer: {
          if let error {
            Text(error).foregroundStyle(.red)
          } else {
            Text("Only this set. People already on it stay if you lower a number.")
          }
        }
        if SetShape.stored(counts, rows: rows) != nil {
          Section {
            Button("Use team defaults") {
              withAnimation(.smooth) {
                counts = Dictionary(uniqueKeysWithValues: rows.map { ($0.key, $0.defaultCount) })
              }
            }
          }
        }
      }
      .listStyle(.insetGrouped)
      .navigationTitle("Team shape")
      .navigationBarTitleDisplayMode(.inline)
      .sheetChrome(closeDisabled: saving, close: { dismiss() },
                   action: "Save", busy: saving,
                   actionDisabled: counts == SetShape.counts(set)) { Task { await save() } }
    }
    .presentationDetents([.medium, .large])
    .onAppear { counts = SetShape.counts(set) }
  }

  private func binding(_ row: SetShape.Row) -> Binding<Int> {
    Binding(get: { counts[row.key] ?? row.defaultCount }, set: { counts[row.key] = $0 })
  }

  private func save() async {
    saving = true
    defer { saving = false }
    error = nil
    do {
      try await model.api.updateSetShape(setId: set.id, SetShape.stored(counts, rows: rows))
      await saved()
      dismiss()
    } catch {
      self.error = model.handle(error)
    }
  }
}
