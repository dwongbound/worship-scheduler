import SwiftUI
import TapWorshipKit

// The AI assistant on the phone: a sparkle at the bottom left (across from the
// page's +) that fades in only on pages that have it (AssistantPlacement), and
// a chat that LIES ON TOP of the page. It never moves, resizes or pushes what's
// under it: no sheet (a sheet shrinks the page behind it), and while it has
// the keyboard the pages ignore the keyboard (MainTabView). Words stream in as
// they're written, moves drive the screen at once, and changes wait on Apply.

/// The sparkle disc: the +'s size and weight, so the two read as a pair.
struct SparkleDisc: View {
  var body: some View {
    Image(systemName: "sparkles")
      .font(.system(size: 20, weight: .semibold))
      .foregroundStyle(.white)
      .frame(width: PlusDisc.size, height: PlusDisc.size)
      .background(Circle().fill(LinearGradient(
        colors: [Color(red: 0.55, green: 0.36, blue: 0.96), Color(red: 0.31, green: 0.27, blue: 0.9)],
        startPoint: .topLeading, endPoint: .bottomTrailing)))
      .shadow(color: .black.opacity(0.18), radius: 6, y: 2)
      .contentShape(Circle())
  }
}

extension AppModel {
  /// The assistant page on screen, or nil for no button.
  var assistantPage: AssistantPage? {
    AssistantPlacement.page(
      tab: currentTab.assistantTab,
      adminSection: adminSection.rawValue,
      pushedSet: assistant.pushedSet.contains(currentTab.assistantTab),
      // Team's member page and search only count while Admin is on screen.
      pushedOther: currentTab == .admin && ((adminSection == .team && teamPushed) || adminPushed),
      searching: currentTab == .admin && adminSection == .team && teamSearchOpen,
      popup: backdropFocused,
      readOnly: readOnly,
      ready: assistant.ready
    )
  }
}

/// The button, placed by the app over every page. It fades in when an
/// assistant page is on screen and out when it isn't, or while the chat is open.
struct AssistantButton: View {
  @Environment(AppModel.self) private var model
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    let shown = model.assistantPage != nil && !model.assistant.open
    ZStack {
      if shown {
        Button { model.assistant.open = true } label: { SparkleDisc() }
          .buttonStyle(.plain)
          .accessibilityLabel("Ask the assistant")
          .transition(.opacity)
      }
    }
    .animation(reduceMotion ? nil : .easeInOut(duration: 0.25), value: shown)
  }
}

// ── The chat ──────────────────────────────────────────────────────────────

/// The chat card, floating over the page above the tab bar. Drag its handle
/// down to put it away.
struct AssistantPanel: View {
  @Environment(AppModel.self) private var model
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  /// How tall the floating tab bar is, to sit clear of it.
  let barHeight: CGFloat
  @FocusState private var typing: Bool
  @State private var drag: CGFloat = 0

  private var chat: AssistantModel { model.assistant }

  var body: some View {
    GeometryReader { geo in
      // One height whatever it holds: a card that grew with every line would
      // be the page jumping under it all over again.
      let height = min(geo.size.height * (typing ? 0.9 : 0.62), 560)
      VStack(spacing: 0) {
        header
        Divider()
        transcript
        Divider()
        inputBar
      }
      .frame(height: height)
      .background(Color.twPage, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(Color.twBorder))
      .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
      .shadow(color: .black.opacity(0.22), radius: 24, y: 8)
      .offset(y: max(0, drag))
      .padding(.horizontal, 10)
      // Above the tab bar, or just above the keyboard while typing.
      .padding(.bottom, typing ? 8 : barHeight + 6)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
    }
  }

  // MARK: Header

  private var header: some View {
    HStack(spacing: 10) {
      Image(systemName: "sparkles")
        .font(.system(size: 15, weight: .semibold))
        .foregroundStyle(Color(red: 0.43, green: 0.31, blue: 0.93))
      Text("Assistant").font(TW.headline)
      Spacer()
      if !chat.messages.isEmpty {
        Button("Clear") { chat.clear() }
          .font(TW.subheadline)
          .disabled(chat.applying)
      }
      Button { close() } label: {
        Image(systemName: "xmark")
          .font(.system(size: 14, weight: .semibold))
          .frame(width: 44, height: 44)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .foregroundStyle(.secondary)
      .accessibilityLabel("Close")
    }
    .padding(.leading, 16)
    .padding(.trailing, 4)
    .frame(height: 48)
    // The grip: a drag down puts it away, like a sheet, without being one.
    .overlay(alignment: .top) {
      Capsule().fill(Color.secondary.opacity(0.35)).frame(width: 36, height: 4).padding(.top, 5)
    }
    .contentShape(Rectangle())
    .gesture(
      DragGesture(minimumDistance: 8)
        .onChanged { drag = $0.translation.height }
        .onEnded { value in
          if value.translation.height > 90 || value.predictedEndTranslation.height > 220 { close() }
          withAnimation(.snappy(duration: 0.25)) { drag = 0 }
        }
    )
  }

  private func close() {
    typing = false
    withAnimation(reduceMotion ? nil : .smooth(duration: 0.25)) { chat.open = false }
  }

  // MARK: Transcript

  private var transcript: some View {
    ScrollViewReader { proxy in
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 12) {
          if chat.messages.isEmpty { intro }
          ForEach(chat.messages) { message in
            if message.from == .person { PersonBubble(text: message.text) } else { answer(message) }
          }
          Color.clear.frame(height: 1).id("end")
        }
        .padding(14)
      }
      .scrollDismissesKeyboard(.interactively)
      .defaultScrollAnchor(.bottom)
      // Follows the answer as it streams.
      .onChange(of: chat.tick) { _, _ in proxy.scrollTo("end", anchor: .bottom) }
      .onChange(of: chat.messages.count) { _, _ in
        withAnimation(.smooth(duration: 0.2)) { proxy.scrollTo("end", anchor: .bottom) }
      }
    }
  }

  private var intro: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text("Ask about your sets and availability, or ask for a change. Nothing changes until you tap Apply.")
        .font(TW.subheadline)
        .foregroundStyle(.secondary)
      ForEach(examples, id: \.self) { example in
        Button { chat.send(example) } label: {
          Text(example)
            .font(TW.subheadline)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .padding(.horizontal, 14)
            .background(RoundedRectangle(cornerRadius: 12).fill(Color.twAccentSoft))
        }
        .buttonStyle(.plain)
        .foregroundStyle(Color.twAccent)
      }
    }
  }

  /// Things worth trying here (the web's lib/assistant/examples.ts).
  private var examples: [String] {
    let admin = model.isAdminAnywhere
    switch model.assistantPage {
    case .calendar?: return admin ? ["Which sets still need people?", "Show me next month"] : ["When do I serve next?", "Show me next month"]
    case .mySchedule?: return ["When do I serve next?", "Confirm all my sets", "I can't make my next set"]
    case .availability?: return ["I'm away next weekend", "Block Tuesday evenings"]
    case .team?: return ["Who hasn't served lately?", "Who can play drums?"]
    case .approvals?: return ["What needs my answer?", "Is anyone free for the open covers?"]
    case .requests?: return ["Who hasn't sent availability?", "Ask for next month's availability"]
    case .set?: return ["Who's free for this set?", "Who else is on it?"]
    default: return ["When do I serve next?", "I can't make my next set"]
    }
  }

  @ViewBuilder private func answer(_ m: AssistantMessage) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      if m.parts.isEmpty && m.state == .answering {
        HStack(spacing: 8) {
          ProgressView().controlSize(.small)
          Text(m.status.isEmpty ? "Thinking" : m.status).font(TW.footnote).foregroundStyle(.secondary)
        }
      }
      ForEach(m.parts) { part in
        if part.kind == .text {
          Text(Self.markdown(part.text))
            .font(TW.body)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
          MoveLine(part: part)
        }
      }
      if !m.parts.isEmpty && m.state == .answering && !m.status.isEmpty {
        Text(m.status).font(TW.footnote).foregroundStyle(.secondary)
      }
      ForEach(m.refused, id: \.self) { line in
        Label(line, systemImage: "nosign").font(TW.footnote).foregroundStyle(.secondary)
      }
      if !m.items.isEmpty {
        ChangeCard(
          items: m.items,
          waiting: m.state == .answering,
          applying: chat.applying,
          undo: chat.undoable?.messageId == m.id ? chat.undoable : nil,
          onApply: { ids in Task { await chat.apply(m.id, ids: ids) } },
          onDismiss: { ids in chat.dismiss(m.id, ids: ids) },
          onUndo: { Task { await chat.undo() } }
        )
      }
      if m.state == .failed || m.state == .stopped {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text(m.state == .stopped ? "Stopped." : (m.error ?? "Something went wrong."))
            .font(TW.footnote)
            .foregroundStyle(m.state == .failed ? Color.red : Color.secondary)
          // Only the latest answer can be asked again.
          if m.id == chat.messages.last?.id && !chat.answering {
            Button("Try again") { chat.retry() }.font(TW.footnote.weight(.semibold))
          }
        }
      }
      if m.state == .done && m.id == chat.messages.last?.id && !m.next.isEmpty {
        FlowLayout(spacing: 6) {
          ForEach(m.next, id: \.self) { prompt in
            Button { chat.send(prompt) } label: {
              Text(prompt)
                .font(TW.footnote)
                .padding(.horizontal, 12)
                .frame(minHeight: 32)
                .background(Capsule().strokeBorder(Color.twBorder))
            }
            .buttonStyle(.plain)
            .foregroundStyle(Color.twAccent)
          }
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  /// The answer's **bold** and line breaks; anything else stays as typed.
  static func markdown(_ text: String) -> AttributedString {
    (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
      ?? AttributedString(text)
  }

  // MARK: Input

  private var inputBar: some View {
    @Bindable var chat = chat
    let empty = chat.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    return HStack(alignment: .bottom, spacing: 8) {
      TextField("Ask or change something", text: $chat.draft, axis: .vertical)
        .font(TW.body)
        .lineLimit(1...4)
        .focused($typing)
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(RoundedRectangle(cornerRadius: 20).fill(Color.twCard))
        .submitLabel(.send)
        .onSubmit { chat.send(chat.draft) }
      // Send, and Stop in its place while an answer is coming.
      Button {
        if chat.answering { chat.stop() } else { chat.send(chat.draft) }
      } label: {
        Image(systemName: chat.answering ? "stop.fill" : "arrow.up")
          .font(.system(size: 16, weight: .semibold))
          .foregroundStyle(.white)
          .frame(width: 44, height: 44)
          .background(Circle().fill(Color.twAccent))
      }
      .buttonStyle(.plain)
      .disabled(!chat.answering && (empty || chat.applying))
      .opacity(!chat.answering && (empty || chat.applying) ? 0.4 : 1)
      .accessibilityLabel(chat.answering ? "Stop" : "Send")
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .keepsKeyboard()
  }
}

private struct PersonBubble: View {
  let text: String
  var body: some View {
    Text(text)
      .font(TW.body)
      .foregroundStyle(.white)
      .padding(.horizontal, 14)
      .padding(.vertical, 9)
      .background(RoundedRectangle(cornerRadius: 18).fill(Color.twAccent))
      .frame(maxWidth: 300, alignment: .trailing)
      .frame(maxWidth: .infinity, alignment: .trailing)
  }
}

/// One move of the screen, as the small line that tells of it.
private struct MoveLine: View {
  let part: AssistantPart
  var body: some View {
    HStack(spacing: 6) {
      switch part.moveState {
      case .running?: ProgressView().controlSize(.mini)
      case .failed?: Image(systemName: "exclamationmark.circle").foregroundStyle(.orange)
      case .skipped?: Image(systemName: "minus.circle").foregroundStyle(.secondary)
      default: Image(systemName: "arrow.turn.down.right").foregroundStyle(Color.twAccent)
      }
      Text(part.text).foregroundStyle(.secondary)
    }
    .font(TW.footnote)
  }
}

/// The changes that came with an answer, in the server's words. Nothing on it
/// has happened until Apply. One that can't be taken back, or that messages
/// other people, looks it and has to be ticked by hand.
private struct ChangeCard: View {
  let items: [AssistantItem]
  let waiting: Bool
  let applying: Bool
  let undo: AssistantModel.Undoable?
  let onApply: ([String]) -> Void
  let onDismiss: ([String]) -> Void
  let onUndo: () -> Void

  /// Ticks flipped away from how each one started.
  @State private var flipped: Set<String> = []
  @State private var appliedTick = 0

  private var open: [AssistantItem] { items.filter { $0.state == .open } }
  private var alone: Bool { items.count == 1 }
  private func picked(_ item: AssistantItem) -> Bool { alone || item.suggestion.danger == flipped.contains(item.id) }

  var body: some View {
    let chosen = open.filter(picked)
    let danger = chosen.contains { $0.suggestion.danger }
    VStack(alignment: .leading, spacing: 0) {
      ForEach(items) { item in
        row(item)
          .padding(.horizontal, 12)
          .padding(.vertical, 10)
        if item.id != items.last?.id { Divider().padding(.leading, 12) }
      }
      if !open.isEmpty || undo != nil {
        Divider()
        HStack(spacing: 10) {
          if undo != nil {
            Button("Undo", action: onUndo).buttonStyle(.bordered).disabled(applying)
            if undo?.partial == true {
              Text("Not all of it").font(TW.caption).foregroundStyle(.secondary)
            }
          }
          Spacer()
          if !open.isEmpty {
            Button("Dismiss") { onDismiss(open.map(\.id)) }
              .buttonStyle(.bordered)
              .disabled(applying)
            Button {
              appliedTick += 1
              onApply(chosen.map(\.id))
            } label: {
              if applying && items.contains(where: { $0.state == .applying }) {
                ProgressView().tint(.white)
              } else {
                Text(applyLabel(chosen.count))
              }
            }
            .buttonStyle(.borderedProminent)
            .tint(danger ? .red : Color.twAccent)
            .disabled(waiting || applying || chosen.isEmpty)
          }
        }
        .controlSize(.regular)
        .padding(10)
        .background(Color.twCard.opacity(0.6))
      }
    }
    .background(RoundedRectangle(cornerRadius: 14).fill(Color.twCard))
    .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(danger ? Color.red.opacity(0.45) : Color.twBorder))
    .clipShape(RoundedRectangle(cornerRadius: 14))
    .sensoryFeedback(.impact(weight: .light), trigger: appliedTick)
  }

  /// "Apply", "Apply all" or "Apply 2".
  private func applyLabel(_ count: Int) -> String {
    if items.count == 1 || count == 0 { return "Apply" }
    return count == items.count ? "Apply all" : "Apply \(count)"
  }

  @ViewBuilder private func row(_ item: AssistantItem) -> some View {
    let s = item.suggestion
    HStack(alignment: .firstTextBaseline, spacing: 10) {
      if item.state == .open {
        if !alone {
          Button { if flipped.remove(item.id) == nil { flipped.insert(item.id) } } label: {
            Image(systemName: picked(item) ? "checkmark.square.fill" : "square")
              .font(.system(size: 18))
              .foregroundStyle(picked(item) ? (s.danger ? Color.red : Color.twAccent) : Color.secondary)
          }
          .buttonStyle(.plain)
          .accessibilityLabel(picked(item) ? "Included" : "Left out")
        }
      } else {
        outcomeMark(item.state)
      }
      VStack(alignment: .leading, spacing: 3) {
        Text(s.label)
          .font(TW.subheadline.weight(s.danger && item.state == .open ? .semibold : .regular))
          .foregroundStyle(item.state == .dismissed || item.state == .undone ? Color.secondary
                           : s.danger && item.state == .open ? Color.red : Color.primary)
        if let warning = s.warning, item.state == .open {
          Label(warning, systemImage: "exclamationmark.triangle.fill")
            .font(TW.footnote)
            .foregroundStyle(.orange)
        }
        if let note = item.note {
          Text(note).font(TW.footnote).foregroundStyle(.red)
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
  }

  @ViewBuilder private func outcomeMark(_ state: AssistantItemState) -> some View {
    switch state {
    case .applying: ProgressView().controlSize(.mini).frame(width: 18)
    case .applied: Image(systemName: "checkmark").foregroundStyle(.green).frame(width: 18).accessibilityLabel("Applied")
    case .failed: Image(systemName: "xmark").foregroundStyle(.red).frame(width: 18).accessibilityLabel("Not applied")
    case .undone: Image(systemName: "arrow.uturn.backward").foregroundStyle(.secondary).frame(width: 18).accessibilityLabel("Undone")
    default: Image(systemName: "minus").foregroundStyle(.secondary).frame(width: 18).accessibilityLabel("Dismissed")
    }
  }
}
