import SwiftUI
import TapWorshipKit

/// Admin › Requests: the org's availability requests (the web's Create tab
/// panel). Each card is a progress bar of who has answered; tap one for the
/// people, a reminder and delete. The + asks a new date range.
struct RequestsView: View {
  @Environment(AppModel.self) private var model

  @State private var requests: [ApiAdminRequest] = []
  @State private var users: [ApiAdminUser] = []
  @State private var teams: [ApiOrgTeam] = []
  @State private var phase: Phase = .loading
  /// The org the content on screen belongs to (OrgSwitchCover).
  @State private var loadedFor: String?
  @State private var creating = false
  @State private var open: ApiAdminRequest?

  enum Phase: Equatable { case loading, loaded, failed(String) }

  var body: some View {
    Group {
      switch phase {
      case .loading where requests.isEmpty:
        RotalyLoader(label: "Loading requests")
      case .failed(let message) where requests.isEmpty:
        BrandedEmpty(title: "Couldn't load requests", systemImage: "wifi.exclamationmark", message: message) {
          Button("Try Again") { Task { await load() } }
            .buttonStyle(.borderedProminent)
        }
      default:
        ScrollView {
          VStack(spacing: 12) {
            if requests.isEmpty {
              BrandedEmpty(
                title: "No requests yet",
                systemImage: "calendar.badge.clock",
                message: "Ask your teams when they're away before you schedule."
              ) { EmptyView() }
              .padding(.top, 40)
            }
            ForEach(requests) { request in
              // A quick flick across the card can still land as a tap once
              // the finger lifts (the scroll view replays it); a tab swipe
              // that just happened never opens it.
              Button { if !model.justSwiped { open = request } } label: { card(request) }
                .buttonStyle(.plain)
            }
          }
          .padding(.horizontal, 16)
          .padding(.top, 4)
          .padding(.bottom, 170)
        }
        .refreshable { await load() }
        .assistantScreen(.requests) { assistantSay() }
        .overlay(alignment: .bottomTrailing) {
          if !model.readOnly {
            Button { creating = true } label: { PlusDisc(rotated: false) }
              .buttonStyle(.plain)
              .accessibilityLabel("New request")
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
    .task(id: model.adminOrgID) { await HiccupLog.watch("Requests") { await load() } }
    .sheet(isPresented: $creating) {
      NewRequestSheet(teams: teams) { await load() }
    }
    .sheet(item: $open) { request in
      RequestDetailSheet(request: request, users: users) { await load() }
    }
  }

  private func card(_ request: ApiAdminRequest) -> some View {
    let (done, total) = AvailabilityRequests.progress(request, users: users)
    let title = AvailabilityRequests.title(request)
    return VStack(alignment: .leading, spacing: 10) {
      HStack(alignment: .firstTextBaseline) {
        VStack(alignment: .leading, spacing: 2) {
          Text(title).font(TW.headline)
          Text(subtitle(request)).font(TW.footnote).foregroundStyle(.secondary)
        }
        Spacer()
        Text("\(done)/\(total)")
          .font(TW.subheadline.weight(.semibold).monospacedDigit())
          // Rolls when a refresh brings in new answers.
          .contentTransition(.numericText())
          .foregroundStyle(done == total && total > 0 ? Color.green : .secondary)
      }
      ProgressBar(value: total == 0 ? 0 : Double(done) / Double(total))
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(16)
    .background(Color.twCard, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    .contentShape(RoundedRectangle(cornerRadius: 20))
    .accessibilityElement(children: .combine)
    .accessibilityLabel("\(title), \(done) of \(total) answered")
    .accessibilityAddTraits(.isButton)
  }

  /// The range (when the title is a name) and the teams asked.
  private func subtitle(_ request: ApiAdminRequest) -> String {
    var parts: [String] = []
    if request.name?.isEmpty == false { parts.append(AvailabilityRequests.range(request)) }
    let names = (request.teams ?? []).map(\.name)
    parts.append(names.isEmpty || names.count == teams.count ? "Everyone" : names.joined(separator: ", "))
    return parts.joined(separator: " · ")
  }

  private func load() async {
    guard let orgId = await model.currentAdminOrgID() else {
      phase = .failed("Couldn't find the orgs you look after.")
      return
    }
    do {
      async let r = model.api.adminRequests(orgId: orgId)
      async let u = model.api.adminUsers(orgId: orgId)
      async let t = model.api.teams(orgId: orgId)
      let (fresh, people, catalog) = try await (r, u, t)
      // Switched again meanwhile: this answer is for the old org.
      guard !Task.isCancelled, OrgSwitch.accepts(answerFor: orgId, chosen: model.adminOrgID) else { return }
      loadedFor = orgId
      withAnimation(.smooth) {
        requests = fresh
        users = people
        teams = catalog
        phase = .loaded
      }
    } catch {
      if let message = model.handle(error) { phase = .failed(message) }
    }
  }
}

/// A thin rounded bar, filled to `value` (0…1).
private struct ProgressBar: View {
  let value: Double
  var body: some View {
    GeometryReader { geo in
      ZStack(alignment: .leading) {
        Capsule().fill(Color.primary.opacity(0.08))
        Capsule().fill(Color.twAccent)
          .frame(width: max(value > 0 ? 8 : 0, geo.size.width * value))
      }
    }
    .frame(height: 8)
    .accessibilityHidden(true)
  }
}

// MARK: Assistant

extension RequestsView {
  /// What Admin › Requests tells the assistant: the org's availability requests.
  private func assistantSay() -> AssistantScreen {
    AssistantScreen(
      ready: { phase != .loading },
      about: {
        let ymd = { (d: Date) in d.formatted(.iso8601.year().month().day()) }
        return ["Admin › Requests lists the org's \(requests.count) availability requests."]
          + requests.prefix(6).map { "Request: \($0.name ?? "Availability"), \(ymd($0.startDate)) to \(ymd($0.endDate))." }
      },
      refresh: { await load() }
    )
  }
}

/// Who has answered one request, a reminder, and delete.
private struct RequestDetailSheet: View {
  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  let request: ApiAdminRequest
  let users: [ApiAdminUser]
  let changed: () async -> Void

  @State private var working = false
  @State private var reminded = false
  @State private var confirmDelete = false
  @State private var error: String?

  var body: some View {
    let asked = AvailabilityRequests.asked(request, users: users)
    let waiting = asked.filter { !AvailabilityRequests.answered($0, request: request) }
    let done = asked.filter { AvailabilityRequests.answered($0, request: request) }
    NavigationStack {
      List {
        Section {
          VStack(alignment: .leading, spacing: 10) {
            Text(AvailabilityRequests.range(request)).font(TW.headline)
            ProgressBar(value: asked.isEmpty ? 0 : Double(done.count) / Double(asked.count))
            Text("\(done.count) of \(asked.count) answered")
              .font(TW.footnote).foregroundStyle(.secondary)
          }
          .padding(.vertical, 4)
        }
        if !waiting.isEmpty {
          Section("Waiting") {
            ForEach(waiting) { person(name: $0.name, done: false, note: nil) }
          }
        }
        if !done.isEmpty {
          Section("Answered") {
            ForEach(done) { person(name: $0.name, done: true, note: AvailabilityRequests.note($0, request: request)) }
          }
        }
        if !model.readOnly {
          Section {
            Button("Delete request", role: .destructive) { confirmDelete = true }
          } footer: {
            if let error { Text(error).foregroundStyle(.red) }
          }
        }
      }
      .listRowBackground(Color.twCard)
      .twList()
      .navigationTitle(AvailabilityRequests.title(request))
      .navigationBarTitleDisplayMode(.inline)
      .sheetChrome(
        close: { dismiss() },
        action: model.readOnly || waiting.isEmpty ? nil : (reminded ? "Reminded" : "Remind"),
        busy: working, actionDisabled: reminded
      ) { remind() }
      .confirmationDialog("Delete this request?", isPresented: $confirmDelete, titleVisibility: .visible) {
        Button("Delete", role: .destructive) { delete() }
      } message: {
        Text("Everyone's answers to it are deleted too.")
      }
    }
    .presentationBackground(.regularMaterial)
    .sensoryFeedback(.success, trigger: reminded)
  }

  private func person(name: String, done: Bool, note: String?) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 10) {
      Image(systemName: done ? "checkmark.circle.fill" : "circle")
        .foregroundStyle(done ? Color.green : Color.secondary)
      VStack(alignment: .leading, spacing: 2) {
        Text(name)
        if let note {
          Text(note).font(TW.footnote).foregroundStyle(.secondary)
        }
      }
    }
    .accessibilityElement(children: .combine)
    .accessibilityValue(done ? "Answered" : "Waiting")
  }

  private func remind() {
    guard let orgId = model.adminOrgID else { return }
    working = true
    error = nil
    Task {
      do {
        try await model.api.remindRequest(id: request.id, orgId: orgId)
        reminded = true
      } catch {
        self.error = model.handle(error)
      }
      working = false
    }
  }

  private func delete() {
    guard let orgId = model.adminOrgID else { return }
    working = true
    Task {
      do {
        try await model.api.deleteRequest(id: request.id, orgId: orgId)
        await changed()
        dismiss()
      } catch {
        self.error = model.handle(error)
      }
      working = false
    }
  }
}

/// Ask for availability over a date range, of some or all teams. Sending
/// DMs everyone asked (when Slack is on), like the web.
private struct NewRequestSheet: View {
  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  let teams: [ApiOrgTeam]
  let created: () async -> Void

  @State private var name = ""
  @State private var start = Calendar.current.startOfDay(for: .now)
  @State private var end = Calendar.current.date(byAdding: .month, value: 1, to: Calendar.current.startOfDay(for: .now))!
  @State private var picked: Set<String> = []
  @State private var sending = false
  @State private var error: String?

  var body: some View {
    NavigationStack {
      Form {
        Section {
          TextField("Name (optional)", text: $name)
          DatePicker("From", selection: $start, displayedComponents: .date)
          DatePicker("To", selection: $end, in: start..., displayedComponents: .date)
        }
        if teams.count > 1 {
          Section("Ask") {
            ForEach(teams) { team in
              Toggle(team.name, isOn: Binding(
                get: { picked.contains(team.id) },
                set: { on in if on { picked.insert(team.id) } else { picked.remove(team.id) } }
              ))
            }
          }
        }
        if let error {
          Section { Text(error).foregroundStyle(.red) }
        }
      }
      .tint(Color.twAccent)
      .listRowBackground(Color.twCard)
      .twList()
      .navigationTitle("New Request")
      .navigationBarTitleDisplayMode(.inline)
      .sheetChrome(
        closeDisabled: sending, close: { dismiss() },
        action: "Send", busy: sending, actionDisabled: teams.count > 1 && picked.isEmpty
      ) { send() }
      .onChange(of: start) { _, s in if end < s { end = s } }
      .onAppear { if picked.isEmpty { picked = Set(teams.map(\.id)) } }
    }
    .presentationBackground(.regularMaterial)
    .interactiveDismissDisabled(sending)
  }

  private func send() {
    guard let orgId = model.adminOrgID else { return }
    sending = true
    error = nil
    let trimmed = name.trimmingCharacters(in: .whitespaces)
    let body = NewAvailabilityRequest(
      name: trimmed.isEmpty ? nil : trimmed,
      startDate: AvailabilityRequests.ymd(start),
      endDate: AvailabilityRequests.ymd(end),
      teamIds: teams.count > 1 ? Array(picked) : teams.map(\.id)
    )
    Task {
      do {
        try await model.api.createRequest(body, orgId: orgId)
        await created()
        dismiss()
      } catch {
        self.error = model.handle(error)
      }
      sending = false
    }
  }
}
