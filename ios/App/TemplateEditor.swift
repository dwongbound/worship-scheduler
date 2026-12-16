import SwiftUI
import TapWorshipKit

/// One weekly set time, the web's weekly set time form on a phone: name,
/// day, start and end, team, MD, Slack channel lead, practices, and the
/// set's own chat people. Saves on Save (it's a form, not a list of
/// switches). Adding picks several days at once, like the web; editing
/// moves the one. The team shape isn't edited here, but every save sends it
/// back unchanged (the PATCH writes an omitted one as "default").
struct TemplateEditor: View {
  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss

  /// nil = a new one.
  let template: ApiSetTemplate?
  let teams: [ApiOrgTeam]
  let users: [ApiAdminUser]
  let perSetChatsLive: Bool
  let saved: () async -> Void

  @State private var draft: TemplateDraft
  @State private var saving = false
  @State private var error: String?
  @State private var confirmDelete = false
  @State private var addingPeople = false
  @State private var savedCount = 0

  init(template: ApiSetTemplate?, teams: [ApiOrgTeam], users: [ApiAdminUser], perSetChatsLive: Bool, saved: @escaping () async -> Void) {
    self.template = template
    self.teams = teams
    self.users = users
    self.perSetChatsLive = perSetChatsLive
    self.saved = saved
    _draft = State(initialValue: template.map(TemplateDraft.init) ?? .new(teams: teams.map(\.id)))
  }

  private var readOnly: Bool { model.readOnly }

  var body: some View {
    NavigationStack {
      Form { Group {
        Section {
          TextField("Name, e.g. Sunday Service", text: $draft.label)
            .textInputAutocapitalization(.words)
        } header: { Text("Name") }

        Section {
          WeekdayPicker(selection: $draft.days, single: template != nil)
            .padding(.vertical, 4)
        } header: {
          Text(template == nil ? "Days" : "Day")
        } footer: {
          if template == nil && draft.days.count > 1 { Text("Makes one weekly time per day.") }
        }

        Section("Time") {
          DatePicker("Starts", selection: minutesBinding(\.startMinute), displayedComponents: .hourAndMinute)
          DatePicker("Ends", selection: minutesBinding(\.endMinute), displayedComponents: .hourAndMinute)
        }

        Section {
          Picker("Team", selection: $draft.teamId) {
            if draft.teamId == nil { Text("Pick a team").tag(String?.none) }
            ForEach(teams) { Text($0.name).tag(Optional($0.id)) }
          }
          Toggle("Needs an MD", isOn: $draft.requiresMD)
          HStack {
            Text("Slack channel")
            Spacer()
            TextField("Off", text: $draft.leadDays)
              .keyboardType(.numberPad)
              .multilineTextAlignment(.trailing)
              .frame(width: 56)
            Text("days before").foregroundStyle(.secondary)
          }
        } footer: {
          if draft.slotCapacities != nil {
            Text(draft.teamId == draft.originalTeamId
                 ? "Team shape is edited on the web."
                 : "A new team starts with its default shape.")
          }
        }

        practicesSection

        if perSetChatsLive || template == nil {
          chatSection
        } else {
          Section {
            Text("Adding people to just this set's chat isn't on the live site yet.")
              .font(TW.footnote)
              .foregroundStyle(.secondary)
          }
        }

        if let template, !readOnly {
          Section {
            Button("Delete Weekly Time", role: .destructive) { confirmDelete = true }
          } footer: {
            Text("Sets already made from it stay.")
          }
          .confirmationDialog("Delete \(template.label)?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete", role: .destructive) { Task { await delete(template) } }
            Button("Close", role: .cancel) {}
          } message: {
            Text("New schedules won't include it. Sets already made from it stay.")
          }
        }
      }
      .listRowBackground(Color.twCard)
      .disabled(readOnly)
      }
      .twList()
      .listSectionSpacing(.compact)
      .navigationTitle(template == nil ? "New Weekly Time" : (readOnly ? template!.label : "Edit Weekly Time"))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarTrailing) {
          Button { dismiss() } label: { Image(systemName: "xmark") }
            .accessibilityLabel("Close")
        }
      }
      .safeAreaInset(edge: .bottom) {
        if !readOnly { saveBar }
      }
      .sheet(isPresented: $addingPeople) {
        AddChatPeopleSheet(people: users, excluded: Set(draft.chatMemberIds)) { person in
          draft.chatMemberIds = GroupChats.adding(person.id, to: draft.chatMemberIds)
        }
      }
    }
    .presentationBackground(.regularMaterial)
    .sensoryFeedback(.success, trigger: savedCount)
    .interactiveDismissDisabled(saving)
  }

  // MARK: Sections

  private var practicesSection: some View {
    Section {
      ForEach(draft.practices.indices, id: \.self) { index in
        HStack(spacing: 8) {
          if !readOnly {
            Button {
              withAnimation(.smooth) { _ = draft.practices.remove(at: index) }
            } label: {
              Image(systemName: "minus.circle.fill").foregroundStyle(.red)
                .frame(width: 32, height: 44)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Remove practice")
          }
          Picker("Day", selection: $draft.practices[index].dayOfWeek) {
            ForEach(0..<7, id: \.self) { Text(String(Availability.dayNames[$0].prefix(3))).tag($0) }
          }
          .labelsHidden()
          .fixedSize()
          Spacer(minLength: 0)
          DatePicker("From", selection: practiceBinding(index, \.startMinute), displayedComponents: .hourAndMinute)
            .labelsHidden()
          Text("–").foregroundStyle(.secondary)
          DatePicker("To", selection: practiceBinding(index, \.endMinute), displayedComponents: .hourAndMinute)
            .labelsHidden()
        }
      }
      if !readOnly {
        Button {
          withAnimation(.smooth) {
            // Wednesday 7–9 PM, the usual midweek rehearsal.
            draft.practices.append(TemplatePractice(dayOfWeek: 3, startMinute: 1140, endMinute: 1260))
          }
        } label: {
          Label("Add Practice", systemImage: "plus")
        }
      }
    } header: {
      Text("Practices")
    } footer: {
      if case .failure(let e) = TemplatePractices.validate(draft.practices) {
        Text(e.message).foregroundStyle(.red)
      } else if draft.practices.isEmpty {
        Text("The weekday is the one in the set's own week (Mon–Sun).")
      }
    }
  }

  private var chatSection: some View {
    Section {
      let mine = users.filter { draft.chatMemberIds.contains($0.id) }
      let everyone = GroupChats.everyChat(users).filter { !draft.chatMemberIds.contains($0.id) }
      FlowLayout(spacing: 6) {
        ForEach(mine) { person in
          ChatPersonChip(name: person.name, remove: readOnly ? nil : {
            draft.chatMemberIds = GroupChats.removing(person.id, from: draft.chatMemberIds)
          })
        }
        ForEach(everyone) { ChatPersonChip(name: $0.name, inherited: true) }
        if !readOnly { AddChatChip { addingPeople = true } }
      }
      .padding(.vertical, 4)
    } header: {
      Text("Also in the chat")
    } footer: {
      Text("Dimmed: in every chat already.")
    }
  }

  private var saveBar: some View {
    VStack(spacing: 6) {
      if let message = error ?? draft.problem.flatMap({ draft.label.isEmpty && template == nil ? nil : $0 }) {
        Text(message)
          .font(TW.footnote)
          .foregroundStyle(.red)
          .multilineTextAlignment(.center)
      }
      Text("Changes apply to sets generated from now on.")
        .font(TW.caption)
        .foregroundStyle(.secondary)
      Button {
        Task { await save() }
      } label: {
        Group {
          if saving { ProgressView().tint(.white) } else { Text("Save") }
        }
        .font(TW.headline)
        .frame(maxWidth: .infinity, minHeight: 50)
      }
      .buttonStyle(.borderedProminent)
      .buttonBorderShape(.capsule)
      .disabled(saving || draft.problem != nil)
    }
    .padding(.horizontal, 16)
    .padding(.top, 8)
    .padding(.bottom, 8)
    .background(.bar)
  }

  // MARK: Bindings

  private func minutesBinding(_ key: WritableKeyPath<TemplateDraft, Int>) -> Binding<Date> {
    Binding(get: { Self.date(draft[keyPath: key]) }, set: { draft[keyPath: key] = Self.minutes($0) })
  }

  private func practiceBinding(_ index: Int, _ key: WritableKeyPath<TemplatePractice, Int>) -> Binding<Date> {
    Binding(
      get: { draft.practices.indices.contains(index) ? Self.date(draft.practices[index][keyPath: key]) : Date() },
      set: { if draft.practices.indices.contains(index) { draft.practices[index][keyPath: key] = Self.minutes($0) } }
    )
  }

  private static func date(_ minutes: Int) -> Date {
    Calendar.current.date(bySettingHour: (minutes / 60) % 24, minute: minutes % 60, second: 0, of: Date()) ?? Date()
  }

  private static func minutes(_ date: Date) -> Int {
    let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
    return (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
  }

  // MARK: Saving

  private func save() async {
    guard let orgId = model.adminOrgID, let body = draft.body(batch: template == nil) else { return }
    saving = true
    error = nil
    defer { saving = false }
    do {
      if let template {
        try await model.api.updateTemplate(template.id, body, orgId: orgId)
      } else {
        try await model.api.createTemplates(body, orgId: orgId)
      }
      savedCount += 1
      await saved()
      dismiss()
    } catch {
      self.error = model.handle(error)
    }
  }

  private func delete(_ template: ApiSetTemplate) async {
    guard let orgId = model.adminOrgID else { return }
    saving = true
    defer { saving = false }
    do {
      try await model.api.deleteTemplate(template.id, orgId: orgId)
      savedCount += 1
      await saved()
      dismiss()
    } catch {
      self.error = model.handle(error)
    }
  }
}
