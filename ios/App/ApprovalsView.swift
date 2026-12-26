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
    NavigationStack {
      content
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
      withAnimation(.smooth) { items.removeAll { $0.id == approval.id } }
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

/// One handoff in full, with the two answers as real buttons for anyone who
/// doesn't swipe.
struct ApprovalDetailView: View {
  @Environment(AppModel.self) private var model
  let approval: ApiApproval?
  let busy: Bool
  let decide: (ApiApproval, ApprovalDecision) async -> Void
  let askReject: (ApiApproval) -> Void

  var body: some View {
    if let approval {
      List { Group {
        Section {
          Text(approval.summary).font(TW.headline)
          LabeledContent("Role", value: RoleLabels.label(for: approval.role))
          if let reason = approval.reason, !reason.isEmpty {
            LabeledContent("Reason") { Text(reason) }
          }
        }
        switch approval {
        case .cover(_, _, _, let taker, let owner, let set):
          Section("Set") { SetRefRow(set: set) }
          Section {
            LabeledContent("Was", value: owner?.name ?? "Unknown")
            LabeledContent("Now", value: taker.name)
          } footer: {
            Text("The seat already shows \(taker.name). Approving makes it final.")
          }
        case .swap(_, _, _, let requester, let recipient, let receive, let giveUp):
          Section("\(recipient.name) takes") { SetRefRow(set: receive) }
          Section("\(requester.name) takes") { SetRefRow(set: giveUp) }
        }
        if model.readOnly {
          Section {
          } footer: {
            Text("Read-only preview: approve or reject on tapworship.com.")
          }
        } else {
        Section {
          // Side by side, one standard-height button each, rather than two
          // full-width slabs stacked.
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
          .listRowInsets(EdgeInsets())
          .listRowBackground(Color.clear)
        }
        .disabled(busy)
        }
      }
.listRowBackground(Color.twCard)
}
      .listStyle(.insetGrouped)
      .twList()
      .navigationTitle(approval.kind == "swap" ? "Swap" : "Cover")
      .navigationBarTitleDisplayMode(.inline)
    } else {
      // Decided (here or on the web) while this screen was open.
      BrandedEmpty(title: "Already handled", systemImage: "checkmark.circle", message: "This one has been approved or rejected.")
    }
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
  @Environment(\.tabPull) private var pull

  var body: some View {
    VStack(spacing: 0) {
      AdminHeader()
      GeometryReader { proxy in
        let width = proxy.size.width
        HStack(spacing: 0) {
          ApprovalsView().frame(width: width)
          TeamView().frame(width: width)
          ChatsView().frame(width: width)
        }
        .frame(width: width, alignment: .leading)
        .offset(x: -width * CGFloat(AdminSection.allCases.firstIndex(of: model.adminSection) ?? 0) + pull)
      }
      // Hide the other half off to the side, but let the list run under the
      // home indicator like any list (a plain clip stopped it short).
      .mask { Rectangle().ignoresSafeArea(edges: .bottom) }
    }
    .background(Color.twPage)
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

  var body: some View {
    // Scrolling the Team list down tucks the title and switch away, leaving
    // the list's own chip row pinned (Dylan 2026-12-14: less vertical space).
    let tucked = model.adminSection == .team && model.adminHeaderCollapsed
    VStack(alignment: .leading, spacing: 10) {
      if !tucked {
        HStack(alignment: .center, spacing: 8) {
          orgTitle
          Spacer(minLength: 8)
          // Always laid out, only faded: appearing on Team alone, the 44pt
          // button made the row taller there, so the switch below jumped
          // every time a section changed.
          let searchable = model.adminSection == .team && !model.teamSearchOpen
          Group {
            Button {
              withAnimation(.smooth(duration: 0.25)) { model.teamSearchOpen = true }
            } label: {
              Image(systemName: "magnifyingglass")
                .font(TW.headline)
                .frame(width: 44, height: 44)
                .background(Circle().fill(Color(.tertiarySystemFill)))
                .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Search people")
            .opacity(searchable ? 1 : 0)
            .allowsHitTesting(searchable)
            .accessibilityHidden(!searchable)
          }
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
  }

  @ViewBuilder private var orgTitle: some View {
    let name = model.adminOrg?.orgName ?? "Admin"
    let title = Text(name)
      .font(TW.title.weight(.bold))
      .foregroundStyle(.primary)
      .lineLimit(2)
      .minimumScaleFactor(0.7)
      .multilineTextAlignment(.leading)
    if let orgs = model.adminOrgs, orgs.count > 1 {
      Menu {
        Picker("Org", selection: Binding(get: { model.adminOrgID }, set: { model.adminOrgID = $0 })) {
          ForEach(orgs) { Text($0.orgName).tag(Optional($0.orgId)) }
        }
      } label: {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          title
          Image(systemName: "chevron.down")
            .font(TW.headline.weight(.bold))
            .foregroundStyle(Color.accentColor)
        }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
      }
      // The name reads as the page title; only the chevron is teal.
      .tint(Color.primary)
      .accessibilityLabel("Org: \(name)")
      .accessibilityHint("Switches org")
    } else {
      title.accessibilityAddTraits(.isHeader)
    }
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
      }
    }
    .padding(4)
    .frame(minHeight: 44)
    .background(Capsule().fill(Color(.tertiarySystemFill)))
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
