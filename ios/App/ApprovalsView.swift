import SwiftUI
import TapWorshipKit

/// Covers and swaps waiting on an admin: the web's Approvals tab. The seats
/// already show the new person (the web works the same way); approving makes
/// it final, rejecting puts the seat back.
///
/// One card per handoff that says it all, with its two answers on it (Dylan
/// 2026-12-22: "more aesthetic to see and work with"). Reject asks first: it
/// moves someone off a set. No swipe actions: a sideways swipe here switches
/// sections, as everywhere else.
struct ApprovalsView: View {
  @Environment(AppModel.self) private var model

  @State private var items: [ApiApproval] = []
  @State private var phase: Phase = .loading
  /// The org the content on screen belongs to (OrgSwitchCover).
  @State private var loadedFor: String?
  @State private var busy: Set<String> = []
  @State private var confirmReject: ApiApproval?
  @State private var actionError: String?
  @State private var decided = 0

  enum Phase: Equatable { case loading, loaded, failed(String) }

  var body: some View {
    @Bindable var model = model
    NavigationStack(path: $model.approvalsPath) {
      content
        .adminHeaderInset()
        .animation(.smooth(duration: 0.3), value: phase)
        .navigationTitle("Approvals")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .navigationBar)
        .refreshable { await load() }
        .assistantScreen(.approvals) { assistantSay() }
        .orgSwitchCover(for: model.adminOrgID, showing: loadedFor, failure: { if case .failed(let m) = phase { m } else { nil } }()) { await load() }
        .task(id: model.adminOrgID) { await HiccupLog.watch("Approvals") { await load() } }
        .confirmationDialog(
          "Reject this handoff?",
          isPresented: Binding(get: { confirmReject != nil }, set: { if !$0 { confirmReject = nil } }),
          titleVisibility: .visible,
          presenting: confirmReject
        ) { approval in
          Button("Reject", role: .destructive) { Task { await decide(approval, .reject) } }
          Button("Close", role: .cancel) {}
        } message: { approval in
          Text(rejectMessage(approval))
        }
        .alert("Couldn't save that", isPresented: Binding(
          get: { actionError != nil },
          set: { if !$0 { actionError = nil } }
        ), actions: {
          Button("OK") { actionError = nil }
        }, message: { Text(actionError ?? "") })
        .sensoryFeedback(.success, trigger: decided)
    }
  }

  @ViewBuilder private var content: some View {
    switch phase {
    case .loading where items.isEmpty:
      List {
        ForEach(AdminPreviewData.approvals) { approval in
          Section { ApprovalCard(approval: approval, busy: false, readOnly: true, approve: {}, reject: {}) }
            .listRowBackground(Color.twCard)
        }
      }
      .listStyle(.insetGrouped)
      .listSectionSpacing(12)
      .twList()
      .skeleton("Loading approvals")
    case .failed(let message) where items.isEmpty:
      BrandedEmpty(title: "Couldn't load approvals", systemImage: "wifi.exclamationmark", message: message) {
        Button("Try Again") { Task { await load() } }
          .buttonStyle(.borderedProminent)
      }
    default:
      if items.isEmpty {
        BrandedEmpty(title: "Nothing to approve", systemImage: "checkmark.seal", message: "When someone covers a set or two people trade, it waits here for you.")
      } else {
        List {
          ForEach(items) { approval in
            Section {
              ApprovalCard(
                approval: approval,
                busy: busy.contains(approval.id),
                readOnly: model.readOnly,
                approve: { Task { await decide(approval, .approve) } },
                reject: { confirmReject = approval }
              )
            }
            .listRowBackground(Color.twCard)
          }
        }
        .listSectionSpacing(12)
        .listStyle(.insetGrouped)
        .twList()
      }
    }
  }

  private func rejectMessage(_ approval: ApiApproval) -> String {
    switch approval {
    case .cover(_, _, _, let taker, let owner, _):
      "\(taker.name) comes off the set and the seat goes back to \(owner?.name ?? "its owner")."
    case .swap(_, _, _, let requester, let recipient, _, _):
      "\(requester.name) and \(recipient.name) go back to their own sets."
    }
  }

  private func load() async {
    guard let orgId = await model.currentAdminOrgID() else {
      phase = .failed("Couldn't find the orgs you look after.")
      return
    }
    do {
      let fresh = try await model.api.approvals(orgId: orgId)
      // Switched again meanwhile: this answer is for the old org.
      guard !Task.isCancelled, OrgSwitch.accepts(answerFor: orgId, chosen: model.adminOrgID) else { return }
      loadedFor = orgId
      withAnimation(.smooth) { items = fresh.sorted { $0.firstDate < $1.firstDate } }
      model.pendingApprovals = fresh.count
      withAnimation(.easeInOut(duration: 0.35)) { phase = .loaded }
    } catch {
      if let message = model.handle(error) { phase = .failed(message) }
    }
  }

  /// The row leaves as soon as the server says yes, with the list's own
  /// removal animation; a reload afterwards catches anything else that moved.
  private func decide(_ approval: ApiApproval, _ decision: ApprovalDecision) async {
    guard let orgId = model.adminOrgID else { return }
    busy.insert(approval.id)
    defer { busy.remove(approval.id) }
    do {
      try await model.api.decide(approval, decision, orgId: orgId)
      withAnimation(.smooth) {
        items.removeAll { $0.id == approval.id }
      }
      model.pendingApprovals = items.count
      decided += 1
    } catch {
      actionError = model.handle(error)
    }
    await load()
  }
}

// MARK: Assistant

extension ApprovalsView {
  /// What Approvals tells the assistant: what's waiting, in the web's words.
  private func assistantSay() -> AssistantScreen {
    AssistantScreen(
      ready: { phase != .loading },
      about: {
        ["\(items.count) covers and swaps are waiting for an answer."]
          + items.prefix(8).map { "Waiting: \($0.summary), \(AssistantWords.day($0.firstDate))." }
      },
      refresh: { await load() }
    )
  }
}

/// One handoff as a card: for each set, its date tile, name, time and role,
/// then who hands the seat to whom; their reason; then Reject | Approve.
/// A swap shows both sets, one pair of answers at the bottom.
struct ApprovalCard: View {
  @Environment(AppModel.self) private var model
  let approval: ApiApproval
  let busy: Bool
  let readOnly: Bool
  let approve: () -> Void
  let reject: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      switch approval {
      case .cover(_, let role, let reason, let taker, let owner, let set):
        setHeader(set, role: role, tag: "Cover")
        strip(from: owner?.name ?? "Unknown", to: taker.name)
        quote(reason)
      case .swap(_, let role, let reason, let requester, let recipient, let receive, let giveUp):
        setHeader(giveUp, role: role, tag: "Swap")
        strip(from: requester.name, to: recipient.name)
        setHeader(receive, role: role, tag: nil)
          .padding(.top, 4)
        strip(from: recipient.name, to: requester.name)
        quote(reason)
      }
      if !readOnly { answers }
    }
    .padding(.vertical, 6)
  }

  /// Tile · "Sunday Service" / "Sun, 8:15 AM · Bass" · a Cover/Swap tag.
  private func setHeader(_ set: ApprovalSetRef, role: String, tag: String?) -> some View {
    HStack(alignment: .center, spacing: 12) {
      DateTile(date: set.startsAt)
      VStack(alignment: .leading, spacing: 2) {
        Text(set.label ?? "Set").font(TW.headline).lineLimit(2)
        Text("\(Self.time(set.startsAt)) · \(RoleLabels.label(for: role))")
          .font(TW.subheadline)
          .foregroundStyle(.secondary)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      if let tag {
        Text(tag)
          .font(TW.caption.weight(.semibold))
          .padding(.horizontal, 8)
          .padding(.vertical, 3)
          .foregroundStyle(Color.twAdmin)
          .background(Color.twAdmin.opacity(0.16), in: Capsule())
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel([tag, set.label ?? "Set", set.startsAt.formatted(Self.style(date: true)), RoleLabels.label(for: role)].compactMap { $0 }.joined(separator: ", "))
  }

  /// "Sun, 8:15 AM" in the app's zone, on the phone's own 12/24-hour clock.
  static func time(_ date: Date) -> String { date.formatted(style(date: false)) }
  private static func style(date: Bool) -> Date.FormatStyle {
    var style: Date.FormatStyle = date
      ? .dateTime.weekday(.wide).month(.wide).day().hour().minute()
      : .dateTime.weekday(.abbreviated).hour().minute()
    style.timeZone = AppConfig.appTimeZone
    return style
  }

  /// The person leaving (grey) → the person playing (accent), in an inset
  /// strip; stacked when the names don't fit on one line.
  private func strip(from: String, to: String) -> some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 8) { person(from, leaving: true); arrow; person(to, leaving: false); Spacer(minLength: 0) }
      VStack(alignment: .leading, spacing: 6) {
        person(from, leaving: true)
        HStack(spacing: 8) { arrow; person(to, leaving: false) }
      }
    }
    .padding(10)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Color.twFill, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("\(from) to \(to)")
  }

  private var arrow: some View {
    Image(systemName: "arrow.right").font(TW.subheadline.weight(.semibold)).foregroundStyle(.secondary)
  }

  private func person(_ name: String, leaving: Bool) -> some View {
    HStack(spacing: 6) {
      Text(TeamList.initials(name))
        .font(TW.caption.weight(.semibold))
        .foregroundStyle(leaving ? Color.secondary : Color.twAccent)
        .frame(width: 30, height: 30)
        .background(Circle().fill(leaving ? Color.secondary.opacity(0.15) : Color.twAccentSoft))
      Text(name)
        .font(TW.body.weight(leaving ? .regular : .medium))
        .foregroundStyle(leaving ? Color.secondary : Color.primary)
        .lineLimit(1)
    }
  }

  @ViewBuilder private func quote(_ reason: String?) -> some View {
    if let reason, !reason.isEmpty {
      Text("“\(reason)”")
        .font(TW.subheadline.italic())
        .foregroundStyle(.primary)
        .padding(.leading, 10)
        .overlay(alignment: .leading) { Capsule().fill(Color.twBorder).frame(width: 3) }
    }
  }

  /// Reject | Approve. A swipe between sections that ends on one of these
  /// never presses it (justSwiped).
  private var answers: some View {
    HStack(spacing: 12) {
      Button("Reject") {
        guard !model.justSwiped else { return }
        reject()
      }
      .buttonStyle(ActionButtonStyle(kind: .dangerOutline))
      Button {
        guard !model.justSwiped else { return }
        approve()
      } label: {
        ZStack {
          Text("Approve").opacity(busy ? 0 : 1)
          if busy { ProgressView().tint(.white).accessibilityLabel("Saving") }
        }
      }
      .buttonStyle(ActionButtonStyle(kind: .primary))
    }
    .controlSize(.regular)
    .disabled(busy)
    .padding(.top, 4)
  }
}

struct SetRefRow: View {
  let set: ApprovalSetRef

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(set.startsAt, format: .dateTime.weekday(.wide).month().day())
        .font(TW.body.weight(.medium))
      Text("\(set.startsAt.formatted(date: .omitted, time: .shortened)) · \(set.label ?? "Set")")
        .font(TW.subheadline)
        .foregroundStyle(.secondary)
    }
    .accessibilityElement(children: .combine)
  }
}

/// Approvals and Team as one tab, so the app stays at five. The switch (and
/// the org menu, for someone who looks after several) sits in a fixed header;
/// only the page under it changes. Both halves stay loaded side by side, so a
/// switch slides the list over instead of rebuilding it, and a tab swipe's
/// pull moves the list while the header stays still.
struct AdminView: View {
  @Environment(AppModel.self) private var model
  /// A swipe is pulling these sections (changes only when it starts and
  /// ends). The pull itself is read by `TabPullOffset` alone, so a drag
  /// moves the pages without re-running this body — and with it building
  /// every section — on each frame (Dylan 2026-12-22: "redrawing every pixel").
  @Environment(\.tabPulling) private var pulling
  /// Sections opened so far. One not yet visited isn't built at all (Dylan
  /// 2026-12-21: Admin lagged after loading): opening Approvals used to lay
  /// out Team and Sets too, both long lists. A swipe builds the neighbours
  /// as soon as it starts, so the page being pulled in is never blank.
  @State private var mounted: Set<AdminSection> = []

  @ViewBuilder private func page(_ section: AdminSection) -> some View {
    if mounted.contains(section) || pulling {
      switch section {
      case .approvals: ApprovalsView()
      case .team: TeamView().padding(.top, headerHeight)
      case .chats: ChatsView()
      case .requests: RequestsView()
      }
    } else {
      Color.clear
    }
  }

  /// How tall the header is right now: each section's list starts below it.
  @State private var headerHeight: CGFloat = 0

  var body: some View {
    // The header floats over the pages rather than sitting above them, so
    // opening something full screen hides it without resizing any list
    // (resizing left a gap above the approvals when coming back).
    ZStack(alignment: .top) {
      GeometryReader { proxy in
        let width = proxy.size.width
        HStack(spacing: 0) {
          ForEach(AdminSection.allCases) { section in
            page(section).frame(width: width)
          }
        }
        .frame(width: width, alignment: .leading)
        .offset(x: -width * CGFloat(AdminSection.allCases.firstIndex(of: model.adminSection) ?? 0))
        .modifier(TabPullOffset())
      }
      // Hide the other half off to the side, but let the list run under the
      // home indicator like any list (a plain clip stopped it short).
      .mask { Rectangle().ignoresSafeArea(edges: .bottom) }
      .environment(\.adminTopInset, headerHeight)

      AdminHeader()
        .background(Color.twPage)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { headerHeight = $0 }
        .opacity(model.adminPushed ? 0 : 1)
        .allowsHitTesting(!model.adminPushed)
        .accessibilityHidden(model.adminPushed)
        .animation(.easeOut(duration: 0.2), value: model.adminPushed)
    }
    .background(Color.twPage)
    .onChange(of: model.adminSection, initial: true) { _, section in mounted.insert(section) }
    // A swipe builds both neighbours and keeps them: dropping the one it
    // landed on for a frame, before the section change marked it mounted,
    // flashed it blank at the end of a fast fling.
    .onChange(of: pulling) { _, now in
      guard now, let i = AdminSection.allCases.firstIndex(of: model.adminSection) else { return }
      for j in [i - 1, i + 1] where AdminSection.allCases.indices.contains(j) {
        mounted.insert(AdminSection.allCases[j])
      }
    }
  }
}

/// The Admin header, layout A (Dylan 2026-12-12): the org's name as the
/// page title, which is also the org menu when there's more than one, then
/// Approvals | Team across the full width with an amber count.
private struct AdminHeader: View {
  @Environment(AppModel.self) private var model
  @State private var showSettings = false

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
        HStack(alignment: .center, spacing: 8) {
          orgTitle
          Spacer(minLength: 8)
          // The org's own settings (look, Slack messages): org-wide, so
          // they live here beside the org menu, not in Account.
          Button {
            showSettings = true
          } label: {
            Image(systemName: "gearshape")
              .font(TW.footnote.weight(.semibold))
              .frame(width: 34, height: 34)
              // Admin amber, like the Admin tab: these are the org's settings.
              .background(Circle().fill(Color.twAdmin.opacity(0.16)))
              .padding(5).contentShape(Rectangle()).padding(-5)
          }
          .buttonStyle(.plain)
          .foregroundStyle(Color.twAdmin)
          .accessibilityLabel("Org settings")
          AdminOrgMenu()
        }
        .frame(minHeight: 44)
        SectionSwitch()
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 16)
    .padding(.top, 4)
    .padding(.bottom, 8)
    .clipped()
    .sheet(isPresented: $showSettings) { OrgSettingsSheet() }
  }

  /// "Admin" as the page title, the org menu at the top right like every
  /// other tab (Dylan 2026-12-21; it used to be the title itself). With one
  /// org the title names it, since there's no menu to.
  @ViewBuilder private var orgTitle: some View {
    let several = (model.adminOrgs?.count ?? 0) > 1
    Text(several ? "Admin" : (model.adminOrg?.orgName ?? "Admin"))
      .font(TW.title.weight(.bold))
      .foregroundStyle(.primary)
      .lineLimit(1)
      .minimumScaleFactor(0.7)
      .accessibilityAddTraits(.isHeader)
      .frame(minHeight: 44)
  }
}

/// Approvals | Team as a full-width two-way switch. Hand-drawn rather than a
/// segmented Picker, which can't carry the amber count badge.
private struct SectionSwitch: View {
  @Environment(AppModel.self) private var model

  var body: some View {
    @Bindable var model = model
    PillSegments(values: AdminSection.allCases, selection: $model.adminSection) { section, _ in
      HStack(spacing: 6) {
        Text(section.rawValue)
        if section == .approvals && model.pendingApprovals > 0 {
          Text("\(model.pendingApprovals)")
            .font(TW.caption.weight(.bold))
            // Dark on the amber: white on it was hard to read.
            .foregroundStyle(Color(white: 0.1))
            .padding(.horizontal, 6)
            .frame(minWidth: 20, minHeight: 20)
            .background(Capsule().fill(Color.twAdmin))
        }
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(section == .approvals && model.pendingApprovals > 0
        ? "Approvals, \(model.pendingApprovals) waiting" : section.rawValue)
    }
  }
}

#Preview("Admin tab") {
  AdminView()
    .environment(AppModel.adminPreview())
}

#Preview("Approvals") {
  ApprovalsView()
    .environment(AppModel.adminPreview())
}

#Preview("Approvals · empty") {
  ApprovalsView()
    .environment(AppModel.adminPreview(approvals: "[]"))
}

#Preview("Approvals · error, dark") {
  ApprovalsView()
    .environment(AppModel.adminPreview(failWith: APIError.network("The Internet connection appears to be offline.")))
    .preferredColorScheme(.dark)
}

#Preview("Approvals · largest text") {
  ApprovalsView()
    .environment(AppModel.adminPreview())
    .dynamicTypeSize(.accessibility5)
}

/// Moves its content by the tab swipe's pull. The ONLY reader of the
/// per-frame value, so a drag re-runs this and nothing else.
private struct TabPullOffset: ViewModifier {
  @Environment(\.tabPull) private var pull
  func body(content: Content) -> some View { content.offset(x: pull) }
}
