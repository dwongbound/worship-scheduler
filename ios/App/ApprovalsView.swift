import SwiftUI
import TapWorshipKit

/// Covers and swaps waiting on an admin: the web's Approvals tab. The seats
/// already show the new person (the web works the same way); approving makes
/// it final, rejecting puts the seat back.
///
/// Approve is one swipe because it's the common answer and it's what the
/// seat already shows. Reject asks first: it moves someone off a set.
struct ApprovalsView: View {
  @Environment(AppModel.self) private var model

  @State private var items: [ApiApproval] = []
  @State private var phase: Phase = .loading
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
        .navigationDestination(for: String.self) { id in
          ApprovalDetailView(
            approval: items.first { $0.id == id },
            busy: busy.contains(id),
            decide: decide,
            askReject: { confirmReject = $0 }
          )
          .pausesTabSwipe()
        }
        .refreshable { await load() }
        .task(id: model.adminOrgID) { await load() }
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
      List { Group { ForEach(AdminPreviewData.approvals) { ApprovalRow(approval: $0) } }
.listRowBackground(Color.twCard)
}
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
        List { Group {
          Section {
            ForEach(items) { approval in
              NavigationLink(value: approval.id) {
                ApprovalRow(approval: approval, busy: busy.contains(approval.id))
              }
              .swipeActions(edge: .leading) {
                if !model.readOnly {
                  Button("Approve") { Task { await decide(approval, .approve) } }
                    .tint(.green)
                }
              }
              .swipeActions(edge: .trailing) {
                if !model.readOnly {
                  Button("Reject") { confirmReject = approval }
                    .tint(.red)
                }
              }
              .ownsSideSwipe(!model.readOnly)
              .disabled(busy.contains(approval.id))
            }
          } footer: {
            EmptyView()
          }
        }
.listRowBackground(Color.twCard)
}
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
        // Decided from its own screen: back to the list.
        model.approvalsPath.removeAll { $0 == approval.id }
      }
      model.pendingApprovals = items.count
      decided += 1
    } catch {
      actionError = model.handle(error)
    }
    await load()
  }
}

struct ApprovalRow: View {
  let approval: ApiApproval
  var busy = false

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 12) {
      Image(systemName: approval.kind == "swap" ? "arrow.left.arrow.right" : "person.badge.shield.checkmark")
        .foregroundStyle(.tint)
        .frame(width: 24)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 4) {
        Text(approval.summary)
          .font(TW.headline)
        Text(approval.firstDate, format: .dateTime.weekday(.abbreviated).month().day().hour().minute())
          .font(TW.subheadline)
          .foregroundStyle(.secondary)
        if let reason = approval.reason, !reason.isEmpty {
          Text("“\(reason)”")
            .font(TW.footnote)
            .foregroundStyle(.secondary)
            .lineLimit(2)
        }
      }
      Spacer(minLength: 0)
      if busy { ProgressView() }
    }
    .padding(.vertical, 4)
    .accessibilityElement(children: .combine)
  }
}

/// One handoff in full (Dylan 2026-12-21: "better UI"): one card that says
/// it once — the set, who hands the seat to whom, the role, their reason —
/// and the two answers pinned at the bottom, above the tab bar.
struct ApprovalDetailView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.tabBarHeight) private var barHeight
  let approval: ApiApproval?
  let busy: Bool
  let decide: (ApiApproval, ApprovalDecision) async -> Void
  let askReject: (ApiApproval) -> Void

  var body: some View {
    if let approval {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          hero(approval)
          if model.readOnly {
            Text("Read-only preview: approve or reject on tapworship.com.")
              .font(TW.footnote)
              .foregroundStyle(.secondary)
              .padding(.horizontal, 4)
          }
        }
        .padding(16)
      }
      .background(Color.twPage)
      .safeAreaInset(edge: .bottom, spacing: 0) {
        if !model.readOnly { answers(approval) }
      }
      .navigationTitle(approval.kind == "swap" ? "Swap request" : "Cover request")
      .navigationBarTitleDisplayMode(.inline)
    } else {
      // Decided (here or on the web) while this screen was open.
      BrandedEmpty(title: "Already handled", systemImage: "checkmark.circle", message: "This one has been approved or rejected.")
    }
  }

  @ViewBuilder private func hero(_ approval: ApiApproval) -> some View {
    VStack(alignment: .leading, spacing: 14) {
      switch approval {
      case .cover(_, let role, let reason, let taker, let owner, let set):
        setLine(set)
        handoff(from: owner?.name ?? "Unknown", to: taker.name)
        TeamPill(text: RoleLabels.label(for: role))
        quote(reason)
        Text("The seat already shows \(taker.name). Approving makes it final.")
          .font(TW.footnote)
          .foregroundStyle(.secondary)
      case .swap(_, let role, let reason, let requester, let recipient, let receive, let giveUp):
        TeamPill(text: RoleLabels.label(for: role))
        VStack(alignment: .leading, spacing: 6) {
          setLine(giveUp)
          handoff(from: requester.name, to: recipient.name)
        }
        Divider()
        VStack(alignment: .leading, spacing: 6) {
          setLine(receive)
          handoff(from: recipient.name, to: requester.name)
        }
        quote(reason)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(16)
    .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Color.twCard))
  }

  /// "Sunday Service · Sun, Dec 27, 8:15 AM".
  private func setLine(_ set: ApprovalSetRef) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(set.label ?? "Set").font(TW.headline)
      Text(set.startsAt, format: .dateTime.weekday(.abbreviated).month(.abbreviated).day().hour().minute())
        .font(TW.subheadline)
        .foregroundStyle(.secondary)
    }
    .accessibilityElement(children: .combine)
  }

  /// "SP Sung Park → JA Joon Ahn".
  private func handoff(from: String, to: String) -> some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 8) { person(from); arrow; person(to) }
      VStack(alignment: .leading, spacing: 6) { person(from); HStack(spacing: 8) { arrow; person(to) } }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("\(from) to \(to)")
  }

  private var arrow: some View {
    Image(systemName: "arrow.right").font(TW.subheadline.weight(.semibold)).foregroundStyle(.secondary)
  }

  private func person(_ name: String) -> some View {
    HStack(spacing: 6) {
      Text(TeamList.initials(name))
        .font(TW.caption.weight(.semibold))
        .foregroundStyle(Color.twAccent)
        .frame(width: 30, height: 30)
        .background(Circle().fill(Color.twAccentSoft))
      Text(name).font(TW.body.weight(.medium)).lineLimit(1)
    }
  }

  @ViewBuilder private func quote(_ reason: String?) -> some View {
    if let reason, !reason.isEmpty {
      Text("“\(reason)”")
        .font(TW.body.italic())
        .foregroundStyle(.primary)
        .padding(.leading, 10)
        .overlay(alignment: .leading) { Capsule().fill(Color.twBorder).frame(width: 3) }
    }
  }

  /// Reject | Approve, pinned above the tab bar.
  private func answers(_ approval: ApiApproval) -> some View {
    HStack(spacing: 12) {
      Button("Reject", role: .destructive) { askReject(approval) }
        .buttonStyle(ActionButtonStyle(kind: .outline))
      Button {
        Task { await decide(approval, .approve) }
      } label: {
        ZStack {
          Text("Approve").opacity(busy ? 0 : 1)
          if busy { ProgressView().tint(.white).accessibilityLabel("Saving") }
        }
      }
      .buttonStyle(ActionButtonStyle(kind: .primary))
    }
    .disabled(busy)
    .padding(.horizontal, 16)
    .padding(.top, 10)
    .padding(.bottom, 10 + barHeight)
    .background(.bar)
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
      // Team's list sits below the header as a plain frame, not an inset:
      // its header tucks as the list scrolls, and an inset that changed
      // with it moved the list, which re-tucked the header, in a loop.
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
    // A tucked header belongs to the Team list; any section change brings it
    // back at once, so it isn't still growing while the pages slide.
    .onChange(of: model.adminSection) {
      var plain = Transaction()
      plain.disablesAnimations = true
      withTransaction(plain) { model.adminHeaderCollapsed = false }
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
    // Scrolling the Team list down tucks the title and switch away, leaving
    // the list's own chip row pinned (Dylan 2026-12-14: less vertical space).
    let tucked = model.adminSection == .team && model.adminHeaderCollapsed
    VStack(alignment: .leading, spacing: 10) {
      if !tucked {
        HStack(alignment: .center, spacing: 8) {
          orgTitle
          Spacer(minLength: 8)
          // Search sits LEFT of the org menu (Dylan 2026-12-22), so the menu
          // stays pinned at the right on every section. Always laid out,
          // only faded off Team, so nothing shifts when the section changes.
          let searchable = model.adminSection == .team && !model.teamSearchOpen
          Button {
            withAnimation(.smooth(duration: 0.25)) { model.teamSearchOpen = true }
          } label: {
            Image(systemName: "magnifyingglass")
              .font(TW.footnote.weight(.semibold))
              .frame(width: 34, height: 34)
              .background(Circle().fill(Color.twFill))
              // A 44pt touch area around the 34pt circle, without the extra
              // width pushing the row about.
              .padding(5).contentShape(Rectangle()).padding(-5)
          }
          .buttonStyle(.plain)
          .foregroundStyle(Color.primary)
          .accessibilityLabel("Search people")
          .opacity(searchable ? 1 : 0)
          .allowsHitTesting(searchable)
          .accessibilityHidden(!searchable)
          // The org's own settings (look, Slack messages): org-wide, so
          // they live here beside the org menu, not in Account.
          Button {
            showSettings = true
          } label: {
            Image(systemName: "gearshape")
              .font(TW.footnote.weight(.semibold))
              .frame(width: 34, height: 34)
              .background(Circle().fill(Color.twFill))
              .padding(5).contentShape(Rectangle()).padding(-5)
          }
          .buttonStyle(.plain)
          .foregroundStyle(Color.primary)
          .accessibilityLabel("Org settings")
          AdminOrgMenu()
        }
        .frame(minHeight: 44)
        SectionSwitch()
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 16)
    .padding(.top, tucked ? 0 : 4)
    .padding(.bottom, tucked ? 0 : 8)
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
  @Namespace private var pill

  var body: some View {
    HStack(spacing: 0) {
      ForEach(AdminSection.allCases) { section in
        let on = model.adminSection == section
        Button {
          withAnimation(.smooth(duration: 0.3)) { model.adminSection = section }
        } label: {
          HStack(spacing: 6) {
            Text(section.rawValue)
              .font(TW.subheadline.weight(on ? .semibold : .regular))
            if section == .approvals && model.pendingApprovals > 0 {
              Text("\(model.pendingApprovals)")
                .font(TW.caption.weight(.bold))
                .foregroundStyle(.white)
                .padding(.horizontal, 6)
                .frame(minWidth: 20, minHeight: 20)
                .background(Capsule().fill(Color.twAdmin))
            }
          }
          .foregroundStyle(.primary)
          .frame(maxWidth: .infinity, minHeight: 36)
          .background {
            if on {
              Capsule().fill(Color.twCard)
                .shadow(color: .black.opacity(0.08), radius: 2, y: 1)
                .matchedGeometryEffect(id: "pill", in: pill)
            }
          }
          .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(section == .approvals && model.pendingApprovals > 0
          ? "Approvals, \(model.pendingApprovals) waiting" : section.rawValue)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityShowsLargeContentViewer { Text(section.rawValue) }
      }
    }
    // Four sections side by side: capped like the tab bar so the switch
    // can't outgrow the screen at the largest text sizes.
    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    .padding(4)
    .frame(minHeight: 44)
    .background(Capsule().fill(Color.twFill))
    .sensoryFeedback(.selection, trigger: model.adminSection)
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
