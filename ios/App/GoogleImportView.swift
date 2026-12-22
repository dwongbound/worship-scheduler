import AuthenticationServices
import SwiftUI
import TapWorshipKit

/// Import from Google Calendar (Dylan 2026-12-22: "import from a fixed range
/// based on availability form, then select hours then see preview, then
/// import"). One sheet: which form (its dates are the range, never typed),
/// which hours of the day, which calendars; then a preview step that shows
/// ONLY what Google would add, merged busy times with no event names; then
/// import. The first time it sends you to Google once to allow reading, and
/// comes back into this sheet.
struct GoogleImportView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  @Environment(\.webAuthenticationSession) private var webAuth

  /// The forms that can be imported into; the picker offers these.
  let requests: [ApiAvailabilityRequest]
  /// Called after an import, so the page reloads its blocks.
  let imported: () async -> Void

  enum Step: Equatable { case loading, consent, pick, failed(String) }

  enum HoursMode: String, CaseIterable, Hashable {
    case allDay, custom
    var title: String { self == .allDay ? "All day" : "Custom" }
  }

  @State private var requestId: String
  @State private var step: Step = .loading
  @State private var calendars: [GoogleImport.Calendar] = []
  @State private var chosen: Set<String> = []
  @State private var hoursMode: HoursMode = .allDay
  // The custom window, as times of day. Default: the week grid's own hours.
  @State private var from = GoogleImportView.time(WeekView.viewStart)
  @State private var to = GoogleImportView.time(WeekView.viewEnd)
  @State private var previewing = false
  @State private var preview: [GoogleImport.Window] = []
  /// Custom hours were asked for but the site didn't apply them (an older
  /// tapworship.com): the preview shows whole days and Import waits.
  @State private var hoursIgnored = false
  @State private var previewWeek = Date()
  /// What the blocking overlay says while a Google call runs; nil = none.
  @State private var working: String?
  @State private var connecting = false
  @State private var done = 0

  init(requests: [ApiAvailabilityRequest], initial: ApiAvailabilityRequest, imported: @escaping () async -> Void) {
    self.requests = requests
    self.imported = imported
    _requestId = State(initialValue: initial.id)
  }

  private var calendar: Calendar { AppConfig.appCalendar }
  private var request: ApiAvailabilityRequest {
    requests.first { $0.id == requestId } ?? requests[0]
  }

  /// nil = all day, which is what the server does with no hours at all.
  private var hours: GoogleImport.Hours? {
    guard hoursMode == .custom else { return nil }
    return GoogleImport.Hours(fromMinute: minutes(from), toMinute: minutes(to))
  }
  private var hoursValid: Bool { hours?.isValid ?? true }

  var body: some View {
    NavigationStack {
      Group {
        switch step {
        case .loading:
          List { Group {
            Section { ForEach(0..<3, id: \.self) { _ in Label("A calendar name", systemImage: "square") } }
          }
          .listRowBackground(Color.twCard)
          }
          .twList()
          .skeleton("Reading your calendars")
        case .consent:
          BrandedEmpty(title: "Allow Rotaly to read your calendar",
                       systemImage: "calendar.badge.plus",
                       message: "Once only. We only read when you're busy, never what an event is.") {
            Button {
              Task { await connect() }
            } label: {
              ZStack {
                Text("Continue with Google").opacity(connecting ? 0 : 1)
                if connecting { ProgressView() }
              }
            }
            .buttonStyle(.borderedProminent)
            .disabled(connecting)
          }
        case .failed(let message):
          BrandedEmpty(title: "Couldn't reach Google Calendar", systemImage: "wifi.exclamationmark", message: message) {
            Button("Try Again") { Task { await loadCalendars() } }
              .buttonStyle(.borderedProminent)
          }
        case .pick:
          form
        }
      }
      .animation(.easeInOut(duration: 0.3), value: step)
      .navigationTitle("Import from Google")
      .navigationBarTitleDisplayMode(.inline)
      .sheetChrome(
        closeDisabled: working != nil, close: { dismiss() },
        action: step == .pick ? "See preview" : nil,
        actionDisabled: chosen.isEmpty || !hoursValid
      ) { Task { await loadPreview() } }
      .navigationDestination(isPresented: $previewing) { previewPage }
      .working(working)
      .interactiveDismissDisabled(working != nil)
      .sensoryFeedback(.success, trigger: done)
      .task { await loadCalendars() }
    }
  }

  // MARK: Step 1 — form, hours, calendars

  private var form: some View {
    List { Group {
      Section("Form") {
        if requests.count > 1 {
          Picker("Form", selection: $requestId) {
            ForEach(requests) { r in Text(r.name ?? "Availability request").tag(r.id) }
          }
          .pickerStyle(.menu)
        } else {
          Text(request.name ?? "Availability request")
        }
        LabeledContent("Dates", value: rangeText(request))
      }

      Section {
        PillSegments(HoursMode.allCases, selection: $hoursMode.animation(.easeInOut(duration: 0.25))) { $0.title }
          .frame(maxWidth: .infinity)
        if hoursMode == .custom {
          DatePicker("From", selection: $from, displayedComponents: .hourAndMinute)
          DatePicker("To", selection: $to, displayedComponents: .hourAndMinute)
        }
      } header: {
        Text("Hours")
      } footer: {
        if !hoursValid {
          Text("The end has to be after the start.").foregroundStyle(.red)
        } else if hoursMode == .custom {
          Text("Only busy time inside these hours is imported. An all-day event blocks just these hours.")
        }
      }

      Section {
        ForEach(calendars) { cal in
          Button {
            if chosen.contains(cal.id) { chosen.remove(cal.id) } else { chosen.insert(cal.id) }
          } label: {
            HStack {
              Image(systemName: chosen.contains(cal.id) ? "checkmark.circle.fill" : "circle")
                .foregroundStyle(chosen.contains(cal.id) ? Color.twAccent : Color.secondary)
                .font(.title3)
              Text(cal.name)
              if cal.primary {
                Text("Main").font(TW.caption).foregroundStyle(.secondary)
              }
              Spacer()
            }
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityAddTraits(chosen.contains(cal.id) ? .isSelected : [])
        }
      } header: {
        HStack {
          Text("Calendars")
          Spacer()
          Button(chosen.isEmpty ? "Select all" : "Deselect all") {
            chosen = chosen.isEmpty ? Set(calendars.map(\.id)) : []
          }
          .font(TW.subheadline)
          .textCase(nil)
        }
      }
    }
    .listRowBackground(Color.twCard)
    }
    .listStyle(.insetGrouped)
    .twList()
  }

  // MARK: Step 2 — preview, then import

  private var previewPage: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 12) {
        Text(countText)
          .font(TW.headline)
        if hoursIgnored {
          Label("Custom hours arrive with the next site update. Go back and pick All day to import now.", systemImage: "clock.badge.exclamationmark")
            .font(TW.subheadline)
            .foregroundStyle(.orange)
        }
        AvailabilityWeekGrid(
          entries: GoogleImport.previewEntries(preview, calendar: calendar),
          weekStart: clampedWeek, calendar: calendar, legend: [.google], onDay: { _ in })
        Text("Only what Google would add is shown: busy times, never what the events are. Importing again for this form replaces its last Google import; blocks you made yourself stay.")
          .font(TW.footnote)
          .foregroundStyle(.secondary)
      }
      .padding(16)
    }
    .background(Color.twPage)
    .navigationTitle("Preview")
    .navigationBarTitleDisplayMode(.inline)
    .sheetChrome(
      closeDisabled: working != nil, close: { dismiss() },
      action: "Import", actionDisabled: working != nil || hoursIgnored
    ) { Task { await runImport() } }
  }

  private var countText: String {
    let n = preview.count
    if n == 0 { return "Nothing to block in \(rangeText(request))" }
    return "\(n) busy \(n == 1 ? "time" : "times") in \(rangeText(request))"
  }

  /// The preview's week, kept inside the form's own dates.
  private var clampedWeek: Binding<Date> {
    Binding(
      get: { previewWeek },
      set: { new in
        let first = WeekView.weekStart(request.startDate, calendar: calendar)
        let last = WeekView.weekStart(request.endDate, calendar: calendar)
        previewWeek = min(max(new, first), last)
      })
  }

  // MARK: Calls

  private func loadCalendars() async {
    step = .loading
    do {
      switch try await model.api.importCalendars(requestId: requestId) {
      case .needsConsent: withAnimation { step = .consent }
      case .ok(let list):
        calendars = list.sorted { ($0.primary ? 0 : 1, $0.name) < ($1.primary ? 0 : 1, $1.name) }
        withAnimation { step = .pick }
      }
    } catch {
      if let message = model.handle(error) { step = .failed(message) }
    }
  }

  private func loadPreview() async {
    working = "Reading your calendars…"
    defer { working = nil }
    do {
      switch try await model.api.importPreview(requestId: requestId, calendarIds: Array(chosen), hours: hours) {
      case .needsConsent: step = .consent
      case .ok(let answer):
        let windows = answer.windows
        preview = windows
        hoursIgnored = answer.ignoredHours(hours)
        // Open on the first week with something in it, else the form's first.
        let start = windows.first.flatMap { SetCalendar.date(ymd: $0.ymd, calendar: calendar) } ?? request.startDate
        previewWeek = WeekView.weekStart(start, calendar: calendar)
        previewing = true
      }
    } catch {
      _ = model.handle(error)
    }
  }

  private func connect() async {
    connecting = true
    defer { connecting = false }
    do {
      let url = try await model.api.importAuthorizeURL(requestId: requestId)
      let back = try await webAuth.authenticate(using: url, callbackURLScheme: GoogleImport.returnScheme)
      switch GoogleImport.returnStatus(back) {
      case "connected": await loadCalendars()
      case "denied": break
      default: step = .failed("Google didn't finish connecting. Try again.")
      }
    } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
      return
    } catch {
      if let message = model.handle(error) { step = .failed(message) }
    }
  }

  private func runImport() async {
    working = "Importing…"
    defer { working = nil }
    do {
      switch try await model.api.runImport(requestId: requestId, calendarIds: Array(chosen), hours: hours) {
      case .needsConsent:
        previewing = false
        step = .consent
      case .ok:
        done += 1
        await imported()
        dismiss()
      }
    } catch {
      _ = model.handle(error)
    }
  }

  // MARK: Formatting

  private func rangeText(_ r: ApiAvailabilityRequest) -> String {
    var style = Date.FormatStyle.dateTime.month(.abbreviated).day()
    style.timeZone = AppConfig.appTimeZone
    return "\(r.startDate.formatted(style)) – \(r.endDate.formatted(style))"
  }

  private func minutes(_ date: Date) -> Int {
    let c = calendar.dateComponents([.hour, .minute], from: date)
    return (c.hour ?? 0) * 60 + (c.minute ?? 0)
  }

  /// Today at `minute` on the app's clock, for the time pickers.
  private static func time(_ minute: Int) -> Date {
    let cal = AppConfig.appCalendar
    return cal.date(bySettingHour: minute / 60, minute: minute % 60, second: 0, of: Date()) ?? Date()
  }
}

private extension View {
  /// Blocks the sheet with a worded spinner while a Google call runs.
  func working(_ text: String?) -> some View {
    overlay {
      if let text {
        ZStack {
          Color.black.opacity(0.12).ignoresSafeArea()
          VStack(spacing: 10) {
            ProgressView()
            Text(text).font(TW.subheadline)
          }
          .padding(.horizontal, 24)
          .padding(.vertical, 18)
          .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
        }
        .transition(.opacity)
        .accessibilityElement(children: .combine)
      }
    }
    .animation(.easeInOut(duration: 0.2), value: text)
  }
}
