import SwiftUI
import TapWorshipKit

/// When I can't serve: the web's /schedule, called Availabilities here.
/// Tap a day to open its drawer (what's blocked, and block or free it);
/// weekly blocks and part-day blocks live in their own lists underneath; an
/// open request from an admin sits on top until it's submitted.
///
/// Days are read on the app's clock (`AppConfig.appCalendar`), not the
/// phone's: that's the clock the scheduler judges them on.
struct AvailabilityView: View {
  @Environment(AppModel.self) private var model

  @State private var data = ApiAvailability.empty
  @State private var phase: Phase = .loading
  @State private var month = SetCalendar.monthStart(Date(), calendar: AppConfig.appCalendar)
  /// Week first, like the web's toggle defaults here.
  @State private var mode = AvailabilityMode.week
  @State private var weekStart = WeekView.weekStart(Date(), calendar: AppConfig.appCalendar)
  @State private var actionError: String?
  /// Writes still on their way. A reload that lands while one is in flight
  /// would undo what the grid just showed, so it waits for the last one.
  @State private var inFlight = 0
  @State private var taps = 0
  /// Which kind of block the add sheet opens on; nil = closed.
  @State private var adding: AddBlockSheet.Kind?
  @State private var importingFrom: ApiAvailabilityRequest?
  @State private var submitting: ApiAvailabilityRequest?
  @State private var busyRequest: String?
  /// The request the one-row selector shows; nil = the default pick.
  @State private var pickedRequest: String?
  /// The day whose drawer is open.
  @State private var openDay: OpenDay?

  struct OpenDay: Identifiable { let ymd: String; let date: Date; var id: String { ymd } }

  enum Phase: Equatable { case loading, loaded, failed(String) }

  private var calendar: Calendar { AppConfig.appCalendar }
  /// An import writes its blocks against a request, so it needs one open.
  /// The form the import starts on: the one on screen. None = no Google
  /// option in the menu.
  private var importRequest: ApiAvailabilityRequest? { currentRequest }
  private var today: String { SetCalendar.ymd(Date(), calendar: calendar) }

  var body: some View {
    NavigationStack {
      content
        .animation(.smooth(duration: 0.3), value: phase)
        .pageHeader("Availabilities") {
          // The form bar, sticky above the tab bar and riding it as it
          // slims (Dylan 2026-12-21/22). Its + is a separate thing above it.
          if phase == .loaded { requestBar }
        } actions: {
          // The + only adds blocks.
          if !model.readOnly {
            AddMenuButton(
              options: [
                .init(title: "Block a day", systemImage: "calendar") { adding = .dates },
                .init(title: "Every week", systemImage: "repeat") { adding = .weekly },
              ] + (importRequest.map { request in
                [.init(title: "Import from Google", systemImage: "calendar.badge.plus") { importingFrom = request }]
              } ?? [])
            )
            .disabled(phase != .loaded)
          }
        }
        .refreshable { await load() }
        .assistantScreen(.availability) { assistantSay() }
        .task { if phase == .loading { await load() } }
        .sheet(item: $importingFrom) { request in Group {
          GoogleImportView(
            requests: Availability.activeRequests(data.requests), initial: request
          ) { await load() }
        }.backdropFocus() }
        .sheet(item: $adding) { kind in Group {
          AddBlockSheet(kind: kind) { await write($0) }
        }.backdropFocus() }
        .sheet(item: $openDay) { day in Group {
          DayDrawer(
            date: day.date,
            blocks: Availability.dayDetails(data.entries, on: day.ymd, calendar: calendar),
            canBlockAllDay: Availability.tapBlocks(data.entries, on: day.ymd, calendar: calendar),
            readOnly: model.readOnly,
            onBlockAllDay: { setDay(day.ymd, blocked: true) },
            onFree: { setDay(day.ymd, blocked: false) },
            onAddTime: { start, end in
              await write { try await model.api.addTimed(date: day.ymd, startMinute: start, endMinute: end) }
            }
          )
        }.backdropFocus() }
        .sheet(item: $submitting) { request in Group {
          SubmitAvailabilitySheet(
            request: request,
            blocked: Availability.blockedDays(data.entries, from: request.startDate, to: request.endDate, calendar: calendar),
            note: data.responses.first { $0.requestId == request.id }?.note ?? ""
          ) { note in
            await toggle(request, note: note)
          }
        }.backdropFocus() }
        .alert("Couldn't save that", isPresented: Binding(
          get: { actionError != nil },
          set: { if !$0 { actionError = nil } }
        ), actions: {
          Button("OK") { actionError = nil }
        }, message: { Text(actionError ?? "") })
        .sensoryFeedback(.selection, trigger: taps)
    }
  }

  @ViewBuilder private var content: some View {
    switch phase {
    case .loading:
      List { Group {
        Section {
          MonthGrid(month: .constant(month), calendar: calendar) { date in
            DayNumber(date: date, calendar: calendar).frame(maxWidth: .infinity, minHeight: 44)
          }
        }
      }
.listRowBackground(Color.twCard)
}
      .skeleton("Loading your availability")
    case .failed(let message):
      BrandedEmpty(title: "Couldn't load your availability", systemImage: "wifi.exclamationmark", message: message) {
        Button("Try Again") { Task { await load() } }
          .buttonStyle(.borderedProminent)
      }
    case .loaded:
      list.loadedContent()
    }
  }

  private var list: some View {
    List { Group {
      Section {
        if mode == .week {
          AvailabilityWeekGrid(entries: data.entries, weekStart: $weekStart, calendar: calendar,
                               accessory: AnyView(AvailabilityModeSwitch(mode: $mode))) { day in
            guard !model.justSwiped else { return }
            taps += 1
            openDay = OpenDay(ymd: SetCalendar.ymd(day, calendar: calendar), date: day)
          }
          // Drawn on the GPU (2026-12-25), like Calendar's month: changing
          // week fades seven old columns out and seven new ones in, and the
          // default renderer re-rasterised their text and blocks on the main
          // thread every frame of that fade.
          .drawingGroup()
          .listRowInsets(EdgeInsets(top: 8, leading: 8, bottom: 8, trailing: 12))
          // Seven day columns and an hour ruler in a phone's width: past
          // the default size every label truncated to "…".
          .dynamicTypeSize(...DynamicTypeSize.large)
        } else {
          let today = self.today
          let clock = Availability.phoneUses24Hour
          VStack(spacing: 10) {
            MonthGrid(month: $month, calendar: calendar,
                      accessory: AnyView(AvailabilityModeSwitch(mode: $mode)), spacing: 5) { date in
              dayCell(date, today: today, twentyFourHour: clock)
            }
            AvailabilityLegend()
          }
          // Drawn on the GPU (2026-12-25), like Calendar's month: a month
          // change crossfades all 42 numbers and tiles, which otherwise
          // re-rasterises the grid's text on the main thread every frame.
          .drawingGroup()
          .listRowInsets(EdgeInsets(top: 4, leading: 8, bottom: 12, trailing: 8))
          .dynamicTypeSize(...DynamicTypeSize.xLarge)
        }
      }

      weeklySection
      timedSection
    }
.listRowBackground(Color.twCard)
}
    .listStyle(.insetGrouped)
    .twList(clearsAdd: true)
    // No hide-on-scroll title bar here: on a phone it fought the bounce at
    // the end of the list (Dylan 2026-12-21), and the header now carries the
    // request menu.
  }

  // MARK: Requests

  /// One row for every open request (Dylan 2026-12-16): a menu naming the
  /// one picked, with its status, and its Submit or Edit on the same row.
  /// The dates and org live in the menu.
  /// The request on screen: the one picked in the top-right menu, else the
  /// first still waiting on me, else the first.
  private var currentRequest: ApiAvailabilityRequest? {
    let requests = Availability.activeRequests(data.requests)
    return requests.first(where: { $0.id == pickedRequest })
      ?? requests.first(where: { !isDone($0) }) ?? requests.first
  }

  private func isDone(_ r: ApiAvailabilityRequest) -> Bool {
    Availability.isSubmitted(r, responses: data.responses)
  }

  /// The bar pinned above the tab bar: the request on screen as a menu
  /// (grouped by org when there are several), where it stands beside it, and
  /// Submit or Edit at the right. Nothing when no request is open.
  @ViewBuilder private var requestBar: some View {
    let requests = Availability.activeRequests(data.requests)
    if let request = currentRequest {
      let done = isDone(request)
      HStack(spacing: 10) {
        Group {
          if requests.count > 1 {
            Menu {
              ForEach(Availability.requestsByOrg(requests), id: \.org) { group in
                Section(group.org) {
                  ForEach(group.requests) { r in
                    Button { pickedRequest = r.id } label: {
                      Label {
                        Text(r.name ?? "Availability request")
                        Text(requestDetail(r))
                      } icon: {
                        Image(systemName: r.id == request.id ? "checkmark" : (isDone(r) ? "checkmark.circle.fill" : "circle.fill"))
                      }
                    }
                  }
                }
              }
            } label: { requestLabel(request, done: done, pickable: true) }
          } else {
            requestLabel(request, done: done, pickable: false)
          }
        }
        .buttonStyle(.plain)
        .sensoryFeedback(.selection, trigger: pickedRequest)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(request.name ?? "Availability request"), \(done ? "submitted" : "not submitted yet")")
        .accessibilityHint(requests.count > 1 ? "Picks another request" : "")

        Spacer(minLength: 0)
        if !model.readOnly {
          if done {
            Button {
              Task { await toggle(request, note: nil) }
            } label: {
              compactBusyLabel("Edit", busy: busyRequest == request.id).frame(minWidth: 44)
            }
            .buttonStyle(.bordered)
          } else {
            Button { submitting = request } label: {
              Text("Submit").frame(minWidth: 56)
            }
            .buttonStyle(FilledButtonStyle())
          }
        }
      }
      .buttonBorderShape(.capsule)
      // The floating row asks for large glass buttons; these are the bar's own.
      .controlSize(.regular)
      .font(TW.subheadline.weight(.semibold))
      .disabled(busyRequest != nil)
      .padding(.leading, 16)
      .padding(.trailing, 8)
      .frame(maxHeight: .infinity)
      // The tab bar's own glass (TabBarMetrics: the slot sizes it).
      .modifier(GlassCapsule())
      // A bar pinned over the page: at the accessibility text sizes it grew
      // to a third of the screen. Capped like the tab bar under it; the
      // menu and the page itself still grow all the way.
      .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
      .animation(.smooth, value: done)
    }
  }

  /// The bar's left half: the request's months with its org's icon, and
  /// where it stands beside them (Dylan 2026-12-24: "besides the selected
  /// request not below"). Slim, or too narrow for the words, it's a dot.
  private func requestLabel(_ request: ApiAvailabilityRequest, done: Bool, pickable: Bool) -> some View {
    Group {
      if model.tabBarCompact {
        requestLine(request, done: done, pickable: pickable, words: false)
      } else {
        ViewThatFits(in: .horizontal) {
          requestLine(request, done: done, pickable: pickable, words: true)
          requestLine(request, done: done, pickable: pickable, words: false)
        }
      }
    }
    .layoutPriority(1)
    .frame(minHeight: 44)
    .contentShape(Rectangle())
  }

  /// That label's one line, its status in words or as a dot (VoiceOver reads
  /// the words either way).
  private func requestLine(_ request: ApiAvailabilityRequest, done: Bool, pickable: Bool, words: Bool) -> some View {
    HStack(spacing: 6) {
      OrgIcon(key: model.myOrgs.first { $0.orgId == request.orgId }?.appIcon).scaleEffect(0.8)
      // Short ("Jan – Feb 2027"): the request's own name is often long and
      // was cut off here. The full name is in the picker's menu.
      Text(Availability.shortRange(request, calendar: calendar))
        .font(TW.subheadline.weight(.semibold))
        .foregroundStyle(Color.primary)
        .lineLimit(1)
      if pickable {
        Image(systemName: "chevron.up.chevron.down")
          .font(TW.caption.weight(.semibold))
          .foregroundStyle(.secondary)
      }
      if words {
        Text(done ? "✓ Submitted" : "● Not submitted")
          .font(TW.caption.weight(.medium))
          .foregroundStyle(done ? Color.green : Color.orange)
          .lineLimit(1)
          .padding(.leading, 2)
          .transition(.opacity)
      } else {
        Circle().fill(done ? Color.green : Color.orange)
          .frame(width: 7, height: 7)
          .transition(.opacity)
      }
    }
  }

  private func statusMark(_ done: Bool) -> some View {
    Group {
      if done {
        Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
      } else {
        Circle().fill(Color.orange).frame(width: 9, height: 9).frame(width: 17)
      }
    }
    .font(TW.subheadline)
    .transition(.scale.combined(with: .opacity))
  }

  private func requestDetail(_ request: ApiAvailabilityRequest) -> String {
    ["\(dayText(request.startDate)) – \(dayText(request.endDate))", request.org?.name]
      .compactMap { $0 }.joined(separator: " · ")
  }

  /// A small button's word with a spinner laid over it, same width either way.
  private func compactBusyLabel(_ title: String, busy: Bool) -> some View {
    ZStack {
      Text(title).opacity(busy ? 0 : 1)
      if busy { ProgressView().controlSize(.mini).accessibilityLabel("Saving") }
    }
  }

  // MARK: Grid

  /// `today` and the clock are the grid's, looked up once for all its days.
  private func dayCell(_ date: Date, today: String, twentyFourHour: Bool) -> some View {
    let ymd = SetCalendar.ymd(date, calendar: calendar)
    // The day's own blocks, found once; everything the cell shows is about these.
    let blocks = Availability.blocks(on: ymd, in: data.entries, calendar: calendar)
    let level = Availability.level(of: blocks)
    let heat = MonthHeat.of(blocks)
    let repeating = blocks.contains { $0.type == .recurring }
    let past = ymd < today
    return Button {
      // A swipe between tabs ending over the grid isn't a tap on a day.
      guard !model.justSwiped else { return }
      taps += 1
      openDay = OpenDay(ymd: ymd, date: date)
    } label: {
      HeatTile(
        day: calendar.component(.day, from: date), heat: heat,
        repeating: repeating, isToday: ymd == today, past: past)
    }
    .buttonStyle(.plain)
    .disabled(past)
    .contextMenu {
      if !past && !model.readOnly {
        if level != .full || Availability.tapBlocks(over: blocks) {
          Button { setDay(ymd, blocked: true) } label: { Label("Block all day", systemImage: "nosign") }
        }
        if level != nil {
          Button { setDay(ymd, blocked: false) } label: { Label("Free this day", systemImage: "checkmark.circle") }
        }
      }
    }
    .accessibilityLabel(dayLabel(date, blocks: blocks, level: level, repeating: repeating, twentyFourHour: twentyFourHour))
    .accessibilityHint(past ? "" : "Shows this day's details")
  }

  /// "Wednesday, December 23, busy 6 AM to 10 PM, weekly": the state in
  /// words, since the tile says it in colour.
  private func dayLabel(
    _ date: Date, blocks: [ApiUnavailability], level: Availability.Level?, repeating: Bool, twentyFourHour: Bool
  ) -> String {
    var style = Date.FormatStyle.dateTime.weekday(.wide).month(.wide).day()
    style.timeZone = calendar.timeZone
    let state: String
    switch level {
    case .full: state = "busy all day"
    case .partial:
      let ranges = WeekView.busyRanges(WeekView.dayBlocks(blocks))
      state = "busy " + ranges.map {
        "\(Availability.timeLabel($0.start, twentyFourHour: twentyFourHour)) to \(Availability.timeLabel($0.end, twentyFourHour: twentyFourHour))"
      }
        .joined(separator: ", ")
    case nil: state = "free"
    }
    return "\(date.formatted(style)), \(state)\(repeating ? ", weekly" : "")"
  }

  /// Shows the change at once, then lets the server have the last word.
  private func setDay(_ ymd: String, blocked: Bool) {
    taps += 1
    withAnimation(.smooth(duration: 0.2)) {
      data = ApiAvailability(
        entries: Availability.applyingTap(data.entries, on: ymd, block: blocked, calendar: calendar),
        requests: data.requests,
        responses: data.responses
      )
    }
    Task { await write { try await model.api.blockDays(start: ymd, end: ymd, blocked: blocked) } }
  }

  // MARK: Lists

  @ViewBuilder private var weeklySection: some View {
    let rules = Availability.weeklyRules(data.entries)
    Section {
      if rules.isEmpty {
        Text("Nothing repeats yet")
          .foregroundStyle(.secondary)
      }
      ForEach(rules) { rule in
        VStack(alignment: .leading, spacing: 2) {
          Text(Availability.weeklyTitle(rule))
          Text(weeklyDetail(rule))
            .font(TW.subheadline)
            .foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
        .swipeActions(edge: .trailing) {
          // Offered in the read-only preview too: the row owns the swipe either
          // way, and there the refused write says why and the row comes back.
          Button("Remove", role: .destructive) { delete(rule) }
            .tint(.red)
        }
        .ownsSideSwipe(.trailing)
      }
    } header: {
      Text("Every week")
    } footer: {
      EmptyView()
    }
  }

  private func weeklyDetail(_ rule: ApiUnavailability) -> String {
    var parts = [Availability.windowLabel(rule)]
    if let start = rule.startDate { parts.append("from \(dayText(start))") }
    if let end = rule.endDate { parts.append("until \(dayText(end))") }
    let skipped = (rule.exceptDates ?? []).filter { $0 >= today }.count
    if skipped > 0 { parts.append(skipped == 1 ? "1 day freed" : "\(skipped) days freed") }
    return parts.joined(separator: " · ")
  }

  @ViewBuilder private var timedSection: some View {
    let blocks = Availability.timedBlocks(data.entries, now: Date(), calendar: calendar)
    if !blocks.isEmpty {
      Section("Part of a day") {
        ForEach(blocks) { block in
          VStack(alignment: .leading, spacing: 2) {
            Text(timedTitle(block))
            Text(block.fromGoogle == true ? "\(Availability.windowLabel(block)) · from Google Calendar" : Availability.windowLabel(block))
              .font(TW.subheadline)
              .foregroundStyle(.secondary)
          }
          .accessibilityElement(children: .combine)
          .swipeActions(edge: .trailing) {
            // Offered in the read-only preview too: the row owns the swipe either
            // way, and there the refused write says why and the row comes back.
            Button("Remove", role: .destructive) { delete(block) }
              .tint(.red)
          }
          .ownsSideSwipe(.trailing)
        }
      }
    }
  }

  private func timedTitle(_ block: ApiUnavailability) -> String {
    guard let start = block.startDate else { return "" }
    if let end = block.endDate, SetCalendar.ymd(end, calendar: calendar) != SetCalendar.ymd(start, calendar: calendar) {
      return "\(dayText(start)) – \(dayText(end))"
    }
    return dayText(start)
  }

  /// "Tue, Nov 10", on the app's clock.
  private func dayText(_ date: Date) -> String {
    var style = Date.FormatStyle.dateTime.weekday(.abbreviated).month(.abbreviated).day()
    style.timeZone = calendar.timeZone
    return date.formatted(style)
  }

  private func delete(_ entry: ApiUnavailability) {
    withAnimation(.smooth) {
      data = ApiAvailability(entries: data.entries.filter { $0.id != entry.id }, requests: data.requests, responses: data.responses)
    }
    Task { await write { try await model.api.deleteAvailability(entry.id) } }
  }

  // MARK: Loading and saving

  private func load() async {
    do {
      let fresh = try await model.api.availability()
      // A write still on its way would be undone by this answer.
      guard inFlight == 0 else { return }
      // An answer that matches what's on screen (a pull to refresh, usually)
      // would only redraw the whole page for nothing (2026-12-25).
      if fresh != data { withAnimation(.smooth(duration: 0.2)) { data = fresh } }
      if phase != .loaded { withAnimation(.easeInOut(duration: 0.35)) { phase = .loaded } }
    } catch {
      if let message = model.handle(error), phase != .loaded { phase = .failed(message) }
    }
  }

  /// One write, then a reload once the last write in flight has answered.
  /// Returns whether it saved.
  @discardableResult
  private func write(_ action: () async throws -> Void) async -> Bool {
    inFlight += 1
    var saved = true
    do {
      try await action()
    } catch {
      saved = false
      actionError = model.handle(error)
    }
    inFlight -= 1
    if inFlight == 0 { await load() }
    return saved
  }

  private func toggle(_ request: ApiAvailabilityRequest, note: String?) async {
    busyRequest = request.id
    await write { try await model.api.toggleAvailabilityComplete(requestId: request.id, note: note) }
    busyRequest = nil
  }
}

// MARK: Assistant

extension AvailabilityView {
  /// What Availability tells the assistant: week or month, which days, and
  /// the requests asking for an answer. Moves: the view and the date.
  private func assistantSay() -> AssistantScreen {
    AssistantScreen(
      ready: { phase == .loaded },
      about: {
        let shown = mode == .week
          ? "the week of \(AssistantWords.day(weekStart))"
          : AssistantWords.month(month)
        let ymd = { (d: Date) in SetCalendar.ymd(d, calendar: calendar) }
        return [
          "The person's own availability, as a \(mode.rawValue.lowercased()), showing \(shown). Views: Week, Month.",
        ] + Availability.activeRequests(data.requests).prefix(5).map { request in
          let done = data.responses.contains { $0.requestId == request.id && $0.completedAt != nil }
          return "Request: \(request.name ?? "Availability"), \(ymd(request.startDate)) to \(ymd(request.endDate))\(done ? ", submitted" : ", not submitted yet")."
        }
      },
      moves: [
        "view": { action in
          guard case .view(let words) = action,
                let key = AssistantChoice.find(words, in: AvailabilityMode.allCases.map { ($0.rawValue, $0.rawValue) }),
                let picked = AvailabilityMode(rawValue: key) else {
            throw AssistantMoveError(message: "Pick one of: Week, Month.")
          }
          withAnimation(.smooth(duration: 0.25)) { mode = picked }
          return picked.rawValue
        },
        "date": { action in
          guard case .date(let ymd) = action, let day = SetCalendar.date(ymd: ymd, calendar: calendar) else {
            throw AssistantMoveError(message: "That isn't a date.")
          }
          withAnimation(.smooth(duration: 0.25)) {
            month = SetCalendar.monthStart(day, calendar: calendar)
            weekStart = WeekView.weekStart(day, calendar: calendar)
          }
          return mode == .week ? "Showing the week of \(AssistantWords.day(weekStart))" : "Showing \(AssistantWords.month(day))"
        },
      ],
      refresh: { await load() }
    )
  }
}

struct AvailabilityLegend: View {
  var body: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 14) { scale; weekly }
      VStack(alignment: .leading, spacing: 6) { scale; weekly }
    }
    .font(TW.caption)
    .foregroundStyle(.secondary)
    .padding(.horizontal, 4)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Key: pale is free, deeper orange is more of the day busy, red is busy all day, the repeat mark is weekly")
  }

  /// Free → three oranges → red, as one scale.
  private var scale: some View {
    HStack(spacing: 6) {
      Text("Free")
      HStack(spacing: 3) {
        swatch(HeatTile.fill(.free))
        ForEach(1...MonthHeat.steps, id: \.self) { swatch(HeatTile.fill(.partial(step: $0))) }
        swatch(HeatTile.fill(.full))
      }
      Text("All day")
    }
  }

  private var weekly: some View {
    HStack(spacing: 4) {
      Image(systemName: "repeat").font(TW.caption2.weight(.bold))
      Text("Weekly")
    }
  }

  private func swatch(_ color: Color) -> some View {
    RoundedRectangle(cornerRadius: 4, style: .continuous).fill(color).frame(width: 14, height: 14)
  }
}

/// One day on the month heatmap: a rounded tile filled by how busy the day
/// is, its number on top, a small repeat mark in the corner for a weekly
/// block. Fixed height, so the card never changes size between months.
struct HeatTile: View {
  let day: Int
  let heat: MonthHeat
  var repeating = false
  var isToday = false
  var past = false

  static let height: CGFloat = 44

  /// The tile colours. Red is the red the circles used; the oranges are the
  /// same orange at rising strength, step 1 still plainly not free.
  static func fill(_ heat: MonthHeat) -> Color {
    switch heat {
    case .free: return Color.secondary.opacity(0.12)
    case .partial(let step): return Color.orange.opacity([0.32, 0.6, 0.95][min(max(step, 1), 3) - 1])
    case .full: return Color.red
    }
  }

  /// The number's colour: white on red, near-black on the deepest orange in
  /// both modes (white on orange fails contrast), the page's text otherwise.
  /// Past days lose their fill strength, so their numbers drop to secondary,
  /// never white on a pale tile.
  private var numberColor: Color {
    if past { return .secondary }
    switch heat {
    case .full: return .white
    case .partial(let step) where step >= 3: return Color.black.opacity(0.85)
    default: return .primary
    }
  }

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: 11, style: .continuous)
    Text("\(day)")
      .font(TW.body.weight(isToday ? .bold : .regular))
      .monospacedDigit()
      .foregroundStyle(numberColor)
      .dynamicTypeSize(...DynamicTypeSize.xxLarge)
      .lineLimit(1)
      .minimumScaleFactor(0.6)
      .frame(maxWidth: .infinity)
      .frame(height: Self.height)
      .background(shape.fill(Self.fill(heat)).opacity(past ? 0.35 : 1))
      .overlay {
        if isToday { shape.strokeBorder(Color.twAccent, lineWidth: 2) }
      }
      .overlay(alignment: .topTrailing) {
        if repeating {
          Image(systemName: "repeat")
            .font(.system(size: 8, weight: .bold))
            .foregroundStyle(numberColor.opacity(0.8))
            .padding(4)
            .accessibilityHidden(true)
        }
      }
      .contentShape(shape)
  }
}

/// The last look before submitting: a one-line count, the note for the
/// admin, then the unavailabilities themselves, folded into back-to-back runs
/// ("Thu, Nov 12 – Sat, Nov 14 · All day") and grouped by month, so a long
/// window still reads in a glance.
struct SubmitAvailabilitySheet: View {
  let request: ApiAvailabilityRequest
  let blocked: [(ymd: String, date: Date, level: Availability.Level)]
  let submit: (String) async -> Void

  @Environment(\.dismiss) private var dismiss
  @State private var note: String
  @State private var sending = false

  init(
    request: ApiAvailabilityRequest,
    blocked: [(ymd: String, date: Date, level: Availability.Level)],
    note: String,
    submit: @escaping (String) async -> Void
  ) {
    self.request = request
    self.blocked = blocked
    self.submit = submit
    _note = State(initialValue: note)
  }

  private var calendar: Calendar { AppConfig.appCalendar }

  /// The runs, grouped under the month each one starts in.
  private var months: [(title: String, runs: [Availability.BlockedRun])] {
    var out: [(title: String, runs: [Availability.BlockedRun])] = []
    var style = Date.FormatStyle.dateTime.month(.wide).year()
    style.timeZone = calendar.timeZone
    for run in Availability.runs(blocked, calendar: calendar) {
      let title = run.first.formatted(style)
      if out.last?.title == title { out[out.count - 1].runs.append(run) } else { out.append((title, [run])) }
    }
    return out
  }

  private var summary: String {
    let full = blocked.filter { $0.level == .full }.count
    let part = blocked.count - full
    var parts: [String] = []
    if full > 0 { parts.append("\(full) all day") }
    if part > 0 { parts.append("\(part) part of the day") }
    return "\(blocked.count) \(blocked.count == 1 ? "day" : "days") · " + parts.joined(separator: ", ")
  }

  var body: some View {
    NavigationStack {
      Form { Group {
        Section {
          if blocked.isEmpty {
            Label("You're free every day in this window", systemImage: "checkmark.circle")
          } else {
            Label(summary, systemImage: "calendar.badge.exclamationmark")
          }
          TextField("Note for your admin (optional)", text: $note, axis: .vertical)
            .lineLimit(2...6)
        } header: {
          Text("\(dayText(request.startDate)) – \(dayText(request.endDate))")
        } footer: {
          if note.count > 400 {
            Text("\(note.count)/500").foregroundStyle(note.count > 500 ? .red : .secondary)
          }
        }

        ForEach(months, id: \.title) { month in
          Section(month.title) {
            ForEach(month.runs, id: \.first) { run in
              HStack {
                VStack(alignment: .leading, spacing: 2) {
                  Text(run.days == 1 ? dayText(run.first) : "\(dayText(run.first)) – \(dayText(run.last))")
                  if run.days > 1 {
                    Text("\(run.days) days").font(TW.footnote).foregroundStyle(.secondary)
                  }
                }
                Spacer()
                Text(run.level == .full ? "All day" : "Part of the day")
                  .font(TW.subheadline)
                  .foregroundStyle(run.level == .full ? .red : .orange)
              }
              .accessibilityElement(children: .combine)
            }
          }
        }

        if !blocked.isEmpty {
          Section {} footer: {
            EmptyView()
          }
        }
      }
.listRowBackground(Color.twCard)
}.twList()
      .navigationTitle("Availabilities")
      .navigationBarTitleDisplayMode(.inline)
      .sheetChrome(closeDisabled: sending, close: { dismiss() }, action: "Submit", busy: sending, actionDisabled: note.count > 500) {
        sending = true
        Task {
          // Always sent, even blank: a blank box clears an old note.
          await submit(note.trimmingCharacters(in: .whitespacesAndNewlines))
          dismiss()
        }
      }
      .interactiveDismissDisabled(sending)
    }
  }

  private func dayText(_ date: Date) -> String {
    var style = Date.FormatStyle.dateTime.weekday(.abbreviated).month(.abbreviated).day()
    style.timeZone = AppConfig.appTimeZone
    return date.formatted(style)
  }
}

/// One day, opened from the calendar: whether it's free, each block on it
/// (with where it came from), and the actions — block all day, free it, or
/// block part of it.
struct DayDrawer: View {
  let date: Date
  let blocks: [ApiUnavailability]
  let canBlockAllDay: Bool
  let readOnly: Bool
  let onBlockAllDay: () -> Void
  let onFree: () -> Void
  /// Saves a part-day block; says whether it worked.
  let onAddTime: (Int, Int) async -> Bool

  @Environment(\.dismiss) private var dismiss
  @State private var addingTime = false
  @State private var from = AddBlockSheet.time(hour: 9)
  @State private var to = AddBlockSheet.time(hour: 12)
  @State private var saving = false

  private var allDay: Bool { blocks.contains(where: \.isAllDay) }

  private var status: (text: String, icon: String, color: Color) {
    if blocks.isEmpty { return ("Free all day", "checkmark.circle.fill", .green) }
    if allDay { return ("Unavailable all day", "nosign", .red) }
    let windows = blocks.map { Availability.windowLabel($0) }.joined(separator: ", ")
    return ("Unavailable \(windows)", "clock.badge.exclamationmark", .orange)
  }

  private func source(_ block: ApiUnavailability) -> String {
    if block.type == .recurring { return Availability.weeklyTitle(block) }
    if block.fromGoogle == true { return "From Google Calendar" }
    return "Added by you"
  }

  private func minutes(_ date: Date) -> Int {
    let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
    return (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
  }

  var body: some View {
    NavigationStack {
      List { Group {
        Section {
          // Blocked all day: say who added it on the headline row itself,
          // rather than an "All day" row repeating the headline.
          if let whole = blocks.first(where: \.isAllDay) {
            LabeledContent {
              Text(source(whole))
            } label: {
              Label(status.text, systemImage: status.icon)
                .foregroundStyle(status.color)
                .font(TW.headline)
            }
          } else {
            Label(status.text, systemImage: status.icon)
              .foregroundStyle(status.color)
              .font(TW.headline)
          }
          ForEach(blocks.filter { !$0.isAllDay }) { block in
            LabeledContent {
              Text(source(block))
            } label: {
              Text(Availability.windowLabel(block))
            }
          }
        }

        if !readOnly {
          Section {
            if canBlockAllDay {
              Button {
                onBlockAllDay()
                dismiss()
              } label: {
                Label("Block all day", systemImage: "nosign")
              }
            }
            if !blocks.isEmpty {
              // The accent, not red: red means "unavailable" on this page.
              Button {
                onFree()
                dismiss()
              } label: {
                Label("Free this day", systemImage: "checkmark.circle")
              }
            }
            if !allDay {
              Button {
                withAnimation(.smooth) { addingTime.toggle() }
              } label: {
                Label("Block part of the day", systemImage: "clock")
              }
              if addingTime {
                HStack {
                  DatePicker("From", selection: $from, displayedComponents: .hourAndMinute).labelsHidden()
                  Text("–").foregroundStyle(.secondary)
                  DatePicker("To", selection: $to, displayedComponents: .hourAndMinute).labelsHidden()
                  Spacer()
                  Button {
                    saving = true
                    Task {
                      let saved = await onAddTime(minutes(from), minutes(to))
                      saving = false
                      if saved { dismiss() }
                    }
                  } label: {
                    if saving { ProgressView() } else { Text("Add") }
                  }
                  .buttonStyle(FilledButtonStyle())
                  .controlSize(.small)
                  .disabled(saving || minutes(from) >= minutes(to))
                }
                .transition(.opacity)
              }
            }
          } footer: {
            if blocks.contains(where: { $0.type == .recurring }) && !blocks.isEmpty {
              Text("Your weekly block keeps repeating.")
            }
          }
        }
      }
.listRowBackground(Color.twCard)
}
      .listStyle(.insetGrouped)
      .twList()
      .navigationTitle(title)
      .navigationBarTitleDisplayMode(.inline)
      .sheetChrome(close: { dismiss() })
    }
    .presentationDetents([.medium, .large])
    .presentationDragIndicator(.visible)
  }

  private var title: String {
    var style = Date.FormatStyle.dateTime.weekday(.wide).month(.abbreviated).day()
    style.timeZone = AppConfig.appTimeZone
    return date.formatted(style)
  }
}

/// A new block: one that repeats every week, or a run of dates (one day is
/// a run of one).
struct AddBlockSheet: View {
  /// Runs the save and says whether it worked; the sheet stays up if not.
  let save: (@escaping () async throws -> Void) async -> Bool

  init(kind: Kind = .weekly, save: @escaping (@escaping () async throws -> Void) async -> Bool) {
    self.save = save
    _kind = State(initialValue: kind)
  }

  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss

  enum Kind: String, CaseIterable, Identifiable {
    case weekly = "Every week"
    case dates = "Dates"
    var id: String { rawValue }
  }

  @State private var kind: Kind
  @State private var days: Set<Int> = []
  @State private var allDay = true
  @State private var from = AddBlockSheet.time(hour: 9)
  @State private var to = AddBlockSheet.time(hour: 17)
  @State private var ends = false
  @State private var until = Date().addingTimeInterval(28 * 86_400)
  @State private var day = Date()
  @State private var lastDay = Date()
  @State private var sending = false

  static func time(hour: Int) -> Date {
    Calendar.current.date(bySettingHour: hour, minute: 0, second: 0, of: Date()) ?? Date()
  }

  /// The pickers show the phone's clock, so that's the clock to read them on.
  private func minutes(_ date: Date) -> Int {
    let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
    return (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
  }

  private var startMinute: Int { allDay ? 0 : minutes(from) }
  private var endMinute: Int { allDay ? Availability.fullDay : minutes(to) }

  private var problem: String? {
    switch kind {
    case .weekly: Availability.weeklyProblem(days: days, startMinute: startMinute, endMinute: endMinute)
    case .dates: Availability.rangeProblem(from: day, through: lastDay, startMinute: startMinute, endMinute: endMinute, calendar: .current)
    }
  }

  var body: some View {
    NavigationStack {
      Form { Group {
        Section {
          PillSegments(Kind.allCases, selection: $kind.animation(.smooth)) { $0.rawValue }
          .listRowBackground(Color.clear)
          .listRowInsets(EdgeInsets())
        }

        Section {
          if kind == .weekly {
            // Seven days in one row, instead of a list row per day.
            WeekdayPicker(selection: $days)
              .padding(.vertical, 4)
          } else {
            DatePicker("From", selection: $day, in: Date()..., displayedComponents: .date)
            DatePicker("Through", selection: $lastDay, in: day..., displayedComponents: .date)
          }
        } header: {
          Text(kind == .weekly ? "Days" : "Dates")
        } footer: {
          if kind == .dates {
            EmptyView()
          }
        }
        .onChange(of: day) { _, first in
          // Moving the first day past the last drags the last along.
          if lastDay < first { lastDay = first }
        }

        Section {
          Toggle("All day", isOn: $allDay.animation(.smooth))
          if !allDay {
            // One row: "9:00 AM – 5:00 PM".
            HStack {
              Text("Time")
              Spacer()
              DatePicker("From", selection: $from, displayedComponents: .hourAndMinute)
                .labelsHidden()
              Text("–").foregroundStyle(.secondary)
              DatePicker("To", selection: $to, displayedComponents: .hourAndMinute)
                .labelsHidden()
            }
            .transition(.opacity.combined(with: .move(edge: .top)))
          }
        } footer: {
          if let problem, !(kind == .weekly && days.isEmpty) {
            Text(problem).foregroundStyle(.red)
          }
        }

        if kind == .weekly {
          Section {
            Toggle("Ends on a date", isOn: $ends.animation(.smooth))
            if ends {
              DatePicker("Last day", selection: $until, in: Date()..., displayedComponents: .date)
            }
          } footer: {
            Text(ends ? "Repeats every week through that day." : "Repeats every week until you delete it.")
          }
        }
      }
.listRowBackground(Color.twCard)
}.twList()
      .navigationTitle("Add a block")
      .navigationBarTitleDisplayMode(.inline)
      .sheetChrome(closeDisabled: sending, close: { dismiss() }, action: "Add", busy: sending, actionDisabled: problem != nil) { add() }
      .interactiveDismissDisabled(sending)
    }
    .presentationDetents([.medium, .large])
    .presentationDragIndicator(.visible)
  }

  private func add() {
    sending = true
    let api = model.api
    let start = startMinute
    let end = endMinute
    // A day picked on the phone is the day the person saw, so it's spelled on
    // the phone's calendar.
    let dayYmd = SetCalendar.ymd(day, calendar: .current)
    let lastYmd = SetCalendar.ymd(lastDay, calendar: .current)
    let rangeYmds = Availability.ymds(from: day, through: lastDay, calendar: .current, limit: Availability.maxRangeDays)
    let untilYmd = ends ? SetCalendar.ymd(until, calendar: .current) : nil
    let blocks = days.sorted().map {
      WeeklyBlockInput(dayOfWeek: $0, startMinute: start, endMinute: end, endDate: untilYmd)
    }
    let kind = self.kind
    let allDay = self.allDay
    Task {
      let saved = await save {
        switch kind {
        case .weekly:
          try await api.addWeekly(blocks)
        case .dates:
          if allDay {
            try await api.blockDays(start: dayYmd, end: lastYmd, blocked: true)
          } else {
            // Part of each day: one block per day, like the web's form.
            for ymd in rangeYmds {
              try await api.addTimed(date: ymd, startMinute: start, endMinute: end)
            }
          }
        }
      }
      sending = false
      if saved { dismiss() }
    }
  }
}

#Preview("Availability") {
  AvailabilityView()
    .environment(AppModel.fullPreview())
}

#Preview("Availability · dark, largest text") {
  AvailabilityView()
    .environment(AppModel.fullPreview())
    .preferredColorScheme(.dark)
    .dynamicTypeSize(.accessibility5)
}

#Preview("Availability · nothing blocked") {
  AvailabilityView()
    .environment(AppModel.fullPreview(availability: #"{"entries":[],"requests":[],"responses":[]}"#))
}

#Preview("Availability · offline") {
  AvailabilityView()
    .environment(AppModel.fullPreview(failWith: URLError(.notConnectedToInternet)))
}

#Preview("Add a block") {
  AddBlockSheet { _ in true }
    .environment(AppModel.fullPreview())
}
