import SwiftUI
import TapWorshipKit

/// Someone asking for cover in a role I play: who, when, their note, and the
/// two answers.
struct OpenCoverRow: View {
  let cover: ApiOpenCover
  let busy: Bool
  let take: () -> Void
  let decline: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      // Date tile, set, then who and which role as chips: the same picture
      // a swap gets, instead of a sentence to read (Dylan 2026-12-11).
      HStack(alignment: .top, spacing: 12) {
        DateTile(date: cover.set.startsAt)
        VStack(alignment: .leading, spacing: 4) {
          Text(cover.set.label ?? "Set")
            .font(TW.headline)
          Text([cover.set.startsAt.formatted(date: .omitted, time: .shortened), cover.set.org?.name].compactMap { $0 }.joined(separator: " · "))
            .font(TW.subheadline)
            .foregroundStyle(.secondary)
          FlowLayout(spacing: 6) {
            TeamPill(text: "For \(cover.user.name)")
            RoleChip(text: RoleLabels.label(for: cover.role))
          }
          if let reason = cover.reason, !reason.isEmpty {
            Text("“\(reason)”")
              .font(TW.footnote)
              .foregroundStyle(.secondary)
          }
        }
      }
      .accessibilityElement(children: .combine)
      .accessibilityLabel("\(cover.user.name) needs cover on \(RoleLabels.label(for: cover.role)), \(cover.set.label ?? "Set"), \(cover.set.startsAt.formatted(.dateTime.weekday(.wide).month().day().hour().minute()))")

      AnswerButtons(yes: "Take it", no: "Not me", busy: busy, onYes: take, onNo: decline)
    }
    .padding(.vertical, 4)
  }
}

/// A trade someone has asked me for: what I'd give up, what I'd take.
struct SwapProposalRow: View {
  let proposal: ApiSwapProposal
  let busy: Bool
  let answer: (SwapAnswer) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      VStack(alignment: .leading, spacing: 4) {
        Text("\(proposal.requestedBy.name) wants to swap \(RoleLabels.label(for: proposal.role))")
          .font(TW.headline)
        SwapTradeCard(
          giveUp: .init(date: proposal.giveUp.startsAt, label: proposal.giveUp.label),
          take: .init(date: proposal.receive.startsAt, label: proposal.receive.label),
          role: RoleLabels.label(for: proposal.role),
          with: proposal.requestedBy.name,
          // The headline above already names them and the role.
          showsWith: false
        )
        .padding(.vertical, 2)
        if let reason = proposal.reason, !reason.isEmpty {
          Text("“\(reason)”")
            .font(TW.footnote)
            .foregroundStyle(.secondary)
        }
      }
      .font(TW.subheadline)
      .accessibilityElement(children: .combine)

      AnswerButtons(yes: "Accept", no: "Decline", busy: busy, onYes: { answer(.accept) }, onNo: { answer(.reject) })
    }
    .padding(.vertical, 4)
  }
}

/// A yes and a no, side by side where they fit and stacked where they don't
/// (the largest text sizes). 44pt tall either way.
struct AnswerButtons: View {
  let yes: String
  let no: String
  let busy: Bool
  let onYes: () -> Void
  let onNo: () -> Void

  var body: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 8) { buttons }
      VStack(spacing: 8) { buttons }
    }
  }

  @ViewBuilder private var buttons: some View {
    Button(action: onNo) {
      Text(no).frame(maxWidth: .infinity, minHeight: 30)
    }
    .buttonStyle(.bordered)
    Button(action: onYes) {
      ZStack {
        Text(yes).bold().opacity(busy ? 0 : 1)
        if busy { ProgressView().accessibilityLabel("Saving") }
      }
      .frame(maxWidth: .infinity, minHeight: 30)
    }
    .buttonStyle(FilledButtonStyle())
  }
}

/// Trade one of my seats for someone else's: pick their set, add a note,
/// send. They answer on their own My Schedule, and an admin approves after that.
struct SwapPickerSheet: View {
  let seat: ApiMyAssignment
  /// Runs once a request has been sent, so the list behind reloads.
  let sent: () async -> Void

  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss

  @State private var candidates: [ApiSwapCandidate] = []
  @State private var hasMore = false
  @State private var phase: Phase = .loading
  @State private var loadingMore = false

  enum Phase: Equatable { case loading, loaded, failed(String) }

  var body: some View {
    NavigationStack {
      content
        .animation(Motion.phase, value: phase)
        .navigationTitle("Swap \(RoleLabels.label(for: seat.role))")
        .navigationBarTitleDisplayMode(.inline)
        .sheetChrome(close: { dismiss() })
        .navigationDestination(for: ApiSwapCandidate.self) { candidate in
          SwapConfirmView(seat: seat, candidate: candidate) {
            await sent()
            dismiss()
          }
        }
        .task { if phase == .loading { await load(reset: true) } }
    }
  }

  @ViewBuilder private var content: some View {
    switch phase {
    case .loading:
      // The list's own shape while it loads, not a spinner.
      List { Group {
        Section {
          ForEach(0..<4, id: \.self) { _ in
            VStack(alignment: .leading, spacing: 4) {
              Text("Sunday, November 22").font(TW.headline)
              Text("9:00 AM · Sunday Morning").font(TW.subheadline)
              Text("Firstname Lastname").font(TW.footnote)
            }
            .padding(.vertical, 4)
          }
        }
      }
      .listRowBackground(Color.twCard)
      }
      .listStyle(.insetGrouped)
      .twList()
      .skeleton("Finding sets you could trade for")
    case .failed(let message):
      BrandedEmpty(title: "Couldn't load sets to swap with", systemImage: "wifi.exclamationmark", message: message) {
        Button("Try Again") { Task { await load(reset: true) } }
          .buttonStyle(.borderedProminent)
      }
    case .loaded:
      if candidates.isEmpty {
        BrandedEmpty(title: "No one to swap with", systemImage: "arrow.left.arrow.right", message: "Nobody else on your team is playing \(RoleLabels.label(for: seat.role)) on an upcoming set. You can request cover instead.")
      } else {
        List { Group {
          Section {
            ForEach(candidates) { candidate in
              NavigationLink(value: candidate) {
                SwapCandidateRow(candidate: candidate)
              }
            }
            if hasMore {
              HStack {
                Spacer()
                ProgressView()
                Spacer()
              }
              .task { await load(reset: false) }
            }
          } header: {
            Text("Trade your \(seat.set.startsAt.formatted(.dateTime.month().day())) for")
          }
        }
.listRowBackground(Color.twCard)
}
        .listStyle(.insetGrouped)
        .twList()
      }
    }
  }

  private func load(reset: Bool) async {
    if !reset {
      guard !loadingMore else { return }
      loadingMore = true
    }
    defer { loadingMore = false }
    do {
      let page = try await model.api.swapCandidates(for: seat.id, skip: reset ? 0 : candidates.count)
      // The server pages soonest first; warnings are worth reading on each
      // row, but re-sorting across pages would move rows under a thumb.
      candidates = reset ? page.items : candidates + page.items.filter { fresh in !candidates.contains { $0.id == fresh.id } }
      hasMore = page.hasMore && !page.items.isEmpty
      withAnimation(Motion.reveal) { phase = .loaded }
    } catch {
      if let message = model.handle(error) {
        if reset { phase = .failed(message) } else { hasMore = false }
      }
    }
  }
}

struct SwapCandidateRow: View {
  let candidate: ApiSwapCandidate

  var body: some View {
    // Same shape as a My Schedule row: the date tile, the set's name, then the
    // time and who it's with on one quiet line; warnings underneath.
    HStack(alignment: .top, spacing: 12) {
      DateTile(date: candidate.set.startsAt)
      VStack(alignment: .leading, spacing: 4) {
        Text(candidate.set.label ?? "Set")
          .font(TW.headline)
        Text("\(candidate.set.startsAt.formatted(date: .omitted, time: .shortened)) · with \(candidate.counterparty.name)")
          .font(TW.subheadline)
          .foregroundStyle(.secondary)
        ForEach(Swaps.warnings(for: candidate)) { warning in
          SwapWarningLabel(warning: warning)
        }
      }
    }
    .padding(.vertical, 4)
    .accessibilityElement(children: .combine)
  }
}

/// Red for a seat someone already holds, amber for "said they can't", grey
/// for a note. The icon and the words carry it too, never colour alone.
struct SwapWarningLabel: View {
  let warning: Swaps.Warning

  var body: some View {
    Label(warning.text, systemImage: icon)
      .font(TW.footnote)
      .foregroundStyle(color)
  }

  private var icon: String {
    switch warning.severity {
    case .fact: "exclamationmark.triangle.fill"
    case .intention: "calendar.badge.exclamationmark"
    case .note: "info.circle"
    }
  }

  private var color: Color {
    switch warning.severity {
    case .fact: .red
    case .intention: .orange
    case .note: .secondary
    }
  }
}

/// A warning as a soft tinted banner in its severity's colour.
struct SwapWarningBanner: View {
  let warning: Swaps.Warning

  var body: some View {
    SwapWarningLabel(warning: warning)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 14)
      .padding(.vertical, 12)
      .background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      .padding(.bottom, 6)
  }

  private var tint: Color {
    switch warning.severity {
    case .fact: .red
    case .intention: .orange
    case .note: .gray
    }
  }
}

/// A swap as a picture instead of a table: the set I give up on top, the set
/// I take below, each with its date tile, joined by a swap arrow, then who
/// it's with (Dylan 2026-12-11: the label/value rows felt "too tabulated").
struct SwapTradeCard: View {
  struct Side {
    let date: Date
    let label: String?
  }

  let giveUp: Side
  let take: Side
  /// The role being traded, in words ("Electric Guitar").
  let role: String
  /// The other person's name.
  let with: String
  /// The "With … · role" line, left off where a headline already says it.
  var showsWith = true

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      side(giveUp, caption: "You give", tint: .secondary)
      // The arrow sits on a hairline between the two sets, under the tiles.
      HStack(spacing: 10) {
        // Centred under the date tiles: laid over an invisible tile, so it
        // is their width at every text size (their cap included).
        AccentTile(width: 52, height: 1, relativeTo: .title2) { Color.clear }
          .tileTypeCap()
          .hidden()
          .frame(height: 28)
          .overlay {
            Image(systemName: "arrow.up.arrow.down")
              .font(.footnote.weight(.bold))
              .foregroundStyle(Color.twAccent)
              .frame(width: 28, height: 28)
              .background(Circle().fill(Color.twAccentSoft))
          }
        Rectangle().fill(Color.twBorder).frame(height: 1)
      }
      .padding(.vertical, 6)
      .accessibilityHidden(true)
      side(take, caption: "You get", tint: Color.twAccent)
      if showsWith {
      HStack(spacing: 8) {
        Image(systemName: "person.2.fill")
          .font(.footnote)
          .foregroundStyle(Color.twAccent)
        Text("With \(with)")
          .font(TW.subheadline.weight(.semibold))
        Spacer(minLength: 8)
        RoleChip(text: role)
      }
      .padding(.top, 12)
      }
    }
    .accessibilityElement(children: .combine)
  }

  /// One set in the trade: date tile, a small coloured caption, the set's
  /// name and its time.
  private func side(_ side: Side, caption: String, tint: Color) -> some View {
    HStack(alignment: .center, spacing: 12) {
      DateTile(date: side.date)
      VStack(alignment: .leading, spacing: 2) {
        Text(caption)
          .font(TW.caption2.weight(.bold))
          .textCase(.uppercase)
          .foregroundStyle(tint)
        Text(side.label ?? "Set")
          .font(TW.headline)
          .lineLimit(2)
        Text(side.date.formatted(date: .omitted, time: .shortened))
          .font(TW.subheadline)
          .foregroundStyle(.secondary)
      }
      Spacer(minLength: 0)
    }
  }
}

/// The last look before a swap request goes out.
struct SwapConfirmView: View {
  let seat: ApiMyAssignment
  let candidate: ApiSwapCandidate
  let finished: () async -> Void

  @Environment(AppModel.self) private var model
  @State private var note = ""
  @State private var sending = false
  @State private var problem: String?

  var body: some View {
    Form { Group {
      Section {
        SwapTradeCard(
          giveUp: .init(date: seat.set.startsAt, label: seat.set.label),
          take: .init(date: candidate.set.startsAt, label: candidate.set.label),
          role: RoleLabels.label(for: seat.role),
          with: candidate.counterparty.name
        )
        .padding(.vertical, 6)
      }
      let warnings = Swaps.warnings(for: candidate)
      if !warnings.isEmpty {
        // Each warning is its own tinted banner, not another table row.
        Section("Before you send") {
          ForEach(warnings) { SwapWarningBanner(warning: $0) }
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
        }
      }
      Section {
        TextField("Optional", text: $note, axis: .vertical)
          .lineLimit(2...5)
      } header: {
        Text("Note for \(candidate.counterparty.name)")
      } footer: {
        Text("Needs \(candidate.counterparty.name) and an admin to agree.")
      }
      Section {
        Button {
          send()
        } label: {
          ZStack {
            Text("Send swap request").opacity(sending ? 0 : 1)
            if sending { ProgressView().tint(.white).accessibilityLabel("Sending") }
          }
        }
        .buttonStyle(ActionButtonStyle(kind: .primary))
        .listRowInsets(EdgeInsets())
        .listRowBackground(Color.clear)
        .disabled(sending)
      } footer: {
        if let problem {
          Text(problem).foregroundStyle(.red)
        }
      }
    }
.listRowBackground(Color.twCard)
}.twList()
    .navigationTitle("Send request")
    .navigationBarTitleDisplayMode(.inline)
    .navigationBarBackButtonHidden(sending)
    .interactiveDismissDisabled(sending)
  }

  private func send() {
    sending = true
    problem = nil
    Task {
      do {
        try await model.api.proposeSwap(from: seat.id, to: candidate.toAssignmentId, reason: Swaps.cleanNote(note))
        await finished()
      } catch {
        // Stay here with the reason: "that seat was just taken" is something
        // to read, not a sheet that vanished.
        problem = model.handle(error)
        sending = false
      }
    }
  }
}

#Preview("Swap picker") {
  SwapPickerSheet(seat: PreviewData.assignments[1]) {}
    .environment(AppModel.fullPreview())
}

#Preview("Swap picker · dark, largest text") {
  SwapPickerSheet(seat: PreviewData.assignments[1]) {}
    .environment(AppModel.fullPreview())
    .preferredColorScheme(.dark)
    .dynamicTypeSize(.accessibility5)
}

#Preview("Swap picker · nobody") {
  SwapPickerSheet(seat: PreviewData.assignments[1]) {}
    .environment(AppModel.fullPreview(candidates: #"{"items":[],"hasMore":false}"#))
}

#Preview("Swap picker · offline") {
  SwapPickerSheet(seat: PreviewData.assignments[1]) {}
    .environment(AppModel.fullPreview(failWith: URLError(.notConnectedToInternet)))
}
